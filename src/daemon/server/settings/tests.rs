use serde_json::json;

use super::*;

#[tokio::test]
async fn migration_fills_missing_fields_once_and_keeps_only_portable_values() {
    let dir = tempfile::tempdir().unwrap();
    let settings = Arc::new(Settings::new(dir.path().to_owned()));
    settings
        .patch(json!({ "ui": { "theme": "existing" } }), false)
        .await
        .unwrap();
    let seeded = settings
        .patch(
            json!({
                "ui": {
                    "theme": "cached",
                    "fontSize": 17,
                    "lastTaskId": "local",
                    "notifications": { "attentionToast": false, "token": "removed" }
                },
                "voice": { "device": "local microphone", "keepRecording": true },
                "panels": { "panelSizes": { "files": 300, "runtime": "invalid" } },
                "pins": [
                    { "kind": "task", "id": "local" },
                    { "kind": "space", "id": "local space" },
                    { "kind": "smith", "id": "local smith" },
                    { "kind": "channel", "id": "repo::ch::ch_local", "name": "dev" },
                    { "kind": "project", "id": "repo", "secret": "removed" },
                    { "kind": "channel", "id": "repo::team", "name": "general" }
                ],
                "tabs": ["local"]
            }),
            true,
        )
        .await
        .unwrap();
    assert_eq!(
        seeded,
        json!({
            "ui": { "theme": "existing", "fontSize": 17, "notifications": { "attentionToast": false } },
            "voice": { "keepRecording": true },
            "panels": { "panelSizes": { "files": 300 } },
            "pins": [
                { "kind": "task", "id": "local" },
                { "kind": "space", "id": "local space" },
                { "kind": "smith", "id": "local smith" },
                { "kind": "channel", "id": "repo::ch::ch_local", "name": "dev" },
                { "kind": "project", "id": "repo" },
                { "kind": "channel", "id": "repo::team", "name": "general" }
            ]
        })
    );
    let on_disk: Value = serde_json::from_slice(&fs::read(&settings.path).unwrap()).unwrap();
    assert_eq!(on_disk["desktop"]["pins"], seeded["pins"]);
    let reopened = Arc::new(Settings::new(dir.path().to_owned()));
    assert_eq!(
        reopened
            .patch(json!({ "ui": { "monoFontSize": 18 } }), true)
            .await
            .unwrap(),
        seeded
    );
    assert_eq!(
        reopened
            .patch(
                json!({ "pins": [{ "kind": "tab", "id": "unknown" }] }),
                false
            )
            .await
            .unwrap(),
        seeded
    );
    assert_eq!(
        reopened.patch(json!({ "pins": [] }), false).await.unwrap()["pins"],
        json!([])
    );
}

#[test]
fn pins_keep_every_rail_kind_in_order_and_drop_invalid_entries() {
    let desktop: Desktop = serde_json::from_value(json!({
        "pins": [
            { "kind": "smith", "id": "s1", "name": "removed" },
            { "kind": "task", "id": "t1" },
            { "kind": "channel", "id": "repo::ch::c1", "name": "dev", "extra": 1 },
            { "kind": "space", "id": "sp1" },
            { "kind": "project", "id": "repo" },
            { "kind": "task", "id": "" },
            { "kind": "space", "id": 7 },
            { "kind": "channel", "id": "repo::team" },
            { "kind": "tab", "id": "t2" },
            "task"
        ]
    }))
    .unwrap();
    assert_eq!(
        serde_json::to_value(desktop.sanitized()).unwrap(),
        json!({
            "pins": [
                { "kind": "smith", "id": "s1" },
                { "kind": "task", "id": "t1" },
                { "kind": "channel", "id": "repo::ch::c1", "name": "dev" },
                { "kind": "space", "id": "sp1" },
                { "kind": "project", "id": "repo" }
            ]
        })
    );
}

#[test]
fn accepted_keys_match_the_desktop_allowlist() {
    let source = fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/desktop/src/store/preferences/fields.ts"
    ))
    .unwrap();
    for (section, name, keys) in [
        ("ui", "UI_PREFERENCE_KEYS", schema::UI_KEYS),
        ("voice", "VOICE_PREFERENCE_KEYS", schema::VOICE_KEYS),
        ("panels", "PANEL_PREFERENCE_KEYS", schema::PANEL_KEYS),
    ] {
        let start = source
            .find(&format!("export const {name} = ["))
            .unwrap_or_else(|| panic!("{name} not found in fields.ts"));
        let list = &source[start..];
        let list = &list[list.find('[').unwrap() + 1..list.find(']').unwrap()];
        let mut desktop: Vec<&str> = list.split('"').skip(1).step_by(2).collect();
        let mut daemon = keys.to_vec();
        desktop.sort_unstable();
        daemon.sort_unstable();
        assert_eq!(
            desktop, daemon,
            "{name} differs from the daemon's {section} keys"
        );

        // Every listed key must also pass the value checks for some value shape.
        for key in keys {
            let accepted = [
                json!("x"),
                json!(1),
                json!(true),
                json!({}),
                json!([]),
                json!(null),
            ]
            .into_iter()
            .any(|value| {
                let desktop: Desktop =
                    serde_json::from_value(json!({ section: { *key: value } })).unwrap();
                serde_json::to_value(desktop.sanitized()).unwrap()[section]
                    .get(*key)
                    .is_some()
            });
            assert!(
                accepted,
                "the daemon rejects every value for {section}.{key}"
            );
        }
    }
}

#[tokio::test]
async fn concurrent_patches_publish_changes_and_retain_unrelated_fields() {
    let dir = tempfile::tempdir().unwrap();
    let settings = Arc::new(Settings::new(dir.path().to_owned()));
    let (out, mut events) = mpsc::channel(2);
    let _subscription = settings.subscribe(out);
    let (theme, font) = tokio::join!(
        settings.patch(json!({ "ui": { "theme": "dark" } }), false),
        settings.patch(json!({ "ui": { "fontSize": 20 } }), false),
    );
    theme.unwrap();
    font.unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(events.recv().await.unwrap().to_text().unwrap()).unwrap(),
        json!({ "event": "settings.changed", "data": {} })
    );
    assert_eq!(
        settings.get().await.unwrap(),
        json!({ "ui": { "theme": "dark", "fontSize": 20 } })
    );
}

#[tokio::test]
async fn hand_edits_are_read_and_invalid_json_is_preserved_on_patch() {
    let dir = tempfile::tempdir().unwrap();
    let settings = Arc::new(Settings::new(dir.path().to_owned()));
    fs::write(&settings.path, r#"{"desktop":{"ui":{"theme":"edited"}}}"#).unwrap();
    assert_eq!(
        settings.get().await.unwrap(),
        json!({ "ui": { "theme": "edited" } })
    );

    fs::write(&settings.path, "{").unwrap();
    assert!(settings
        .patch(json!({ "ui": { "theme": "new" } }), false)
        .await
        .is_err());
    assert_eq!(fs::read_to_string(&settings.path).unwrap(), "{");
}

#[tokio::test]
async fn settings_rpc_subscribes_without_a_state_snapshot() {
    use futures::SinkExt;
    use tokio::net::TcpListener;

    use super::super::{run_controlled, DaemonHandle, ServerLifecycle};

    let dir = tempfile::tempdir().unwrap();
    let settings = Arc::new(Settings::new(dir.path().to_owned()));
    let lifecycle = Arc::new(ServerLifecycle {
        settings: settings.clone(),
        ..ServerLifecycle::new(wire::DaemonOwner::External)
    });
    let (cmd_tx, _cmd_rx) = mpsc::channel(1);
    let handle = DaemonHandle {
        cmd_tx,
        event_tx: tokio::sync::broadcast::channel(1).0,
        pulls: Default::default(),
        explorer: Default::default(),
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(run_controlled(listener, handle, String::new(), lifecycle));
    let (mut watcher, _) = tokio_tungstenite::connect_async(format!("ws://{addr}"))
        .await
        .unwrap();
    let (mut writer, _) = tokio_tungstenite::connect_async(format!("ws://{addr}"))
        .await
        .unwrap();

    let subscribe = json!({ "id": 1, "method": "settings.subscribe", "params": {} });
    watcher
        .send(Message::Text(subscribe.to_string()))
        .await
        .unwrap();
    assert_eq!(
        next_frame(&mut watcher).await,
        json!({ "id": 1, "result": null })
    );

    let desktop = json!({ "ui": { "theme": "dark" } });
    let patch = json!({ "id": 2, "method": "settings.patch", "params": { "desktop": desktop } });
    writer.send(Message::Text(patch.to_string())).await.unwrap();
    assert_eq!(
        next_frame(&mut writer).await,
        json!({ "id": 2, "result": desktop })
    );
    assert_eq!(
        next_frame(&mut watcher).await,
        json!({ "event": "settings.changed", "data": {} })
    );

    fs::write(&settings.path, r#"{"desktop":{"ui":{"theme":"edited"}}}"#).unwrap();
    assert_eq!(
        next_frame(&mut watcher).await,
        json!({ "event": "settings.changed", "data": {} })
    );
    let read = json!({ "id": 3, "method": "settings.get", "params": {} });
    watcher.send(Message::Text(read.to_string())).await.unwrap();
    assert_eq!(
        next_frame(&mut watcher).await,
        json!({ "id": 3, "result": { "ui": { "theme": "edited" } } })
    );
    server.abort();
}

async fn next_frame(
    socket: &mut (impl futures::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
              + Unpin),
) -> Value {
    use futures::StreamExt;

    let frame = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .expect("waited for settings WebSocket frame")
        .expect("settings socket open")
        .expect("valid settings WebSocket frame");
    serde_json::from_str(frame.to_text().unwrap()).unwrap()
}
