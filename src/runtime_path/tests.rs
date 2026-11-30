#[cfg(unix)]
mod recovery {
    use std::ffi::OsStr;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::process::Command;
    use std::time::Duration;

    use tokio::sync::mpsc;

    use super::super::*;
    use crate::daemon::{acp, agents};

    const MODE: &str = "WARPFORGE_PATH_TEST_MODE";
    const TOOL: &str = "warpforge-path-test-tool";

    fn executable(path: &Path, text: &str) {
        std::fs::write(path, text).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    fn run_case(mode: &str) {
        let home = tempfile::tempdir().unwrap();
        let shell = home.path().join("test-shell");
        let bin = home.path().join("custom-bin");
        std::fs::create_dir_all(&bin).unwrap();
        executable(&bin.join(TOOL), "#!/bin/sh\nexit 0\n");
        executable(
            &shell,
            r#"#!/bin/sh
echo "$1" >> "$HOME/attempts"
if [ "$1" = "-lc" ] && [ -f "$HOME/login-ready" ]; then
    PATH="$HOME/custom-bin:/usr/bin:/bin"
    eval "$2"
else
    exit 2
fi
"#,
        );
        if mode == "healthy" {
            std::fs::write(home.path().join("login-ready"), "").unwrap();
        }

        let output = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "runtime_path::tests::recovery::child",
                "--nocapture",
            ])
            .env(MODE, mode)
            .env("HOME", home.path())
            .env("SHELL", shell)
            .env("PATH", "/usr/bin:/bin")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn service_exit_refreshes_path_and_agent_detection() {
        run_case("service");
    }

    #[test]
    fn agent_exit_refreshes_path_and_agent_detection() {
        run_case("agent");
    }

    #[test]
    fn refresh_keeps_a_healthy_noninteractive_login_path() {
        run_case("healthy");
    }

    fn attempts(home: &Path) -> Vec<String> {
        let text = std::fs::read_to_string(home.join("attempts")).unwrap();
        let mut lines: Vec<_> = text.lines().map(str::to_string).collect();
        lines.sort();
        lines
    }

    #[tokio::test]
    async fn child() {
        let Ok(mode) = std::env::var(MODE) else {
            return;
        };
        let home = dirs::home_dir().unwrap();
        let inherited = OsStr::new("/usr/bin:/bin");
        INHERITED.set(inherited.to_os_string()).unwrap();
        PATH.send_replace(initial_path(inherited, true));
        let mut path = subscribe();
        if mode == "healthy" {
            assert!(path.borrow().degraded.is_none());
            let initial = current();
            refresh().await.unwrap();
            assert!(path.borrow().degraded.is_none());
            assert_eq!(current(), initial);
            assert_eq!(
                attempts(&home),
                ["-ilc", "-ilc", "-ilc", "-ilc", "-lc", "-lc"]
            );
            return;
        }
        assert!(path.borrow().degraded.is_some());
        assert_eq!(attempts(&home), ["-ilc", "-ilc", "-lc", "-lc"]);

        std::fs::write(home.join("login-ready"), "").unwrap();
        let cwd = home.to_str().unwrap();
        if mode == "service" {
            let (tx, _rx) = mpsc::unbounded_channel();
            let mut services = crate::service::ServiceManager::new(tx);
            services
                .start(
                    "test",
                    cwd,
                    (4000, 4099),
                    crate::ports::PortPin::Auto,
                    "missing",
                    TOOL,
                    0,
                    None,
                    &crate::service::Readiness::default(),
                    None,
                )
                .await
                .unwrap();
        } else {
            let (updates, _rx) = mpsc::unbounded_channel();
            let agent = acp::spawn_acp_session(
                "test".into(),
                TOOL.into(),
                cwd.into(),
                Default::default(),
                None,
                Vec::new(),
                updates,
                None,
                None,
                Default::default(),
                Default::default(),
                None,
            )
            .unwrap();
            agent
                .wait_for_exit_within(Duration::from_secs(3))
                .await
                .unwrap();
        }

        tokio::time::timeout(Duration::from_secs(3), path.changed())
            .await
            .unwrap()
            .unwrap();
        assert!(path.borrow().degraded.is_none());
        assert!(agents::which(TOOL).await.is_some());
        let _ = refresh().await;
        assert_eq!(
            attempts(&home),
            ["-ilc", "-ilc", "-ilc", "-ilc", "-lc", "-lc", "-lc"]
        );
    }
}
