//! Which tools and guidance a session starts with: a lead may delegate, in
//! the project folder or its own worktree, a plain task works alone, and a
//! task from the old Orchestrator mode keeps its tools.

use crate::daemon::diff::testsupport::{git, init_repo};

use super::*;

const MODE_FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/mock-acp-mode.mjs"
);

async fn first_reply(daemon: &DaemonHandle, tags: &[&str], worktree: bool) -> String {
    let mut events = daemon.subscribe();
    let task_id = daemon
        .create_task(
            "demo",
            "fix the typo",
            &format!("node {MODE_FIXTURE}"),
            tags.iter().map(|t| t.to_string()).collect(),
            false,
            worktree,
            None,
            vec![],
            None,
            std::collections::HashMap::new(),
            None,
        )
        .await;
    timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(Event::SessionUpdate {
                task_id: id,
                update: warpforge_protocol::SessionUpdate::AgentText { text },
            }) = events.recv().await
            {
                if id == task_id && text.starts_with("mode:") {
                    break text;
                }
            }
        }
    })
    .await
    .expect("the session answers its first prompt")
}

#[tokio::test]
async fn a_lead_delegates_from_the_project_folder_and_from_a_worktree() {
    let dir = tempfile::tempdir().unwrap();
    init_repo(dir.path()).await;
    std::fs::write(dir.path().join("README.md"), "init\n").unwrap();
    git(dir.path(), &["add", "."]).await;
    git(dir.path(), &["commit", "-q", "-m", "init"]).await;
    let daemon = Daemon::spawn(
        vec![ProjectEntry {
            name: "demo".into(),
            path: dir.path().to_string_lossy().into(),
            added_at: "0".into(),
            port_range: None,
            port_range_override: None,
        }],
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );

    let cases: [(&[&str], bool, &str); 4] = [
        (&["lead"], false, "mode:orchestrator lead:true"),
        (&["lead"], true, "mode:orchestrator lead:true"),
        (&["orchestrator-chat"], false, "mode:orchestrator lead:true"),
        (&[], true, "mode:single lead:false"),
    ];
    for (tags, worktree, expected) in cases {
        assert_eq!(
            first_reply(&daemon, tags, worktree).await,
            expected,
            "{tags:?} worktree={worktree}"
        );
    }
    daemon.shutdown().await;
}
