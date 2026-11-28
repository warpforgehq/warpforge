use std::ffi::{OsStr, OsString};
#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::{LazyLock, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::{watch, Mutex};

#[cfg(unix)]
mod capture;
#[cfg(unix)]
mod fallback;

#[cfg(unix)]
const SYSTEM_DIRS: &[&str] = &["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const REFRESH_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct RuntimePath {
    pub(crate) value: Option<OsString>,
    pub(crate) degraded: Option<String>,
}

static INHERITED: OnceLock<OsString> = OnceLock::new();
static PATH: LazyLock<watch::Sender<RuntimePath>> =
    LazyLock::new(|| watch::Sender::new(RuntimePath::default()));
static LAST_REFRESH: Mutex<Option<Instant>> = Mutex::const_new(None);

/// Called before starting the multithreaded runtime.
pub(crate) fn initialize(capture_login: bool) {
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let _ = INHERITED.set(inherited.clone());
    let initialized = initial_path(&inherited, capture_login);
    if let Some(path) = &initialized.value {
        std::env::set_var("PATH", path);
    }
    PATH.send_replace(initialized);
}

#[cfg(unix)]
fn initial_path(inherited: &OsStr, capture_login: bool) -> RuntimePath {
    let fallback = fallback::path(inherited);
    if !capture_login {
        return resolved(fallback, None);
    }
    match capture::login_path(inherited, &fallback) {
        Ok(path) => resolved(merge(&path, &fallback), None),
        Err(reason) => resolved(fallback, Some(reason)),
    }
}

#[cfg(not(unix))]
fn initial_path(inherited: &OsStr, _capture_login: bool) -> RuntimePath {
    resolved(inherited.to_os_string(), None)
}

fn resolved(path: OsString, degraded: Option<String>) -> RuntimePath {
    let path = joined(entries(&path).chain([crate::daemon::agents::managed_bin()]));
    RuntimePath {
        value: Some(path),
        degraded,
    }
}

pub(crate) fn subscribe() -> watch::Receiver<RuntimePath> {
    PATH.subscribe()
}

pub(crate) fn degraded_reason() -> Option<String> {
    PATH.borrow().degraded.clone()
}

pub(crate) fn log_degraded() {
    if let Some(reason) = degraded_reason() {
        eprintln!("PATH degraded: {reason}");
    }
}

pub(crate) fn current() -> Option<OsString> {
    PATH.borrow()
        .value
        .clone()
        .or_else(|| std::env::var_os("PATH"))
}

pub(crate) fn apply(command: &mut tokio::process::Command) {
    if let Some(path) = current() {
        command.env("PATH", path);
    }
}

pub(crate) fn command_missing(code: Option<i32>, output: &str) -> bool {
    code == Some(127)
        || output.lines().any(|line| {
            let line = line.trim_end();
            line.ends_with(": command not found") || line.ends_with(": not found")
        })
}

/// Join an in-progress refresh, or do one capture if the cooldown has elapsed.
pub(crate) fn refresh() -> tokio::task::JoinHandle<()> {
    tokio::spawn(async {
        let Some(inherited) = INHERITED.get().filter(|_| cfg!(unix)) else {
            return;
        };
        let mut last = LAST_REFRESH.lock().await;
        if !allow_refresh(&mut last, Instant::now()) {
            return;
        }
        if let Ok(next) = tokio::task::spawn_blocking(move || recapture(inherited)).await {
            PATH.send_if_modified(|current| {
                if *current == next {
                    return false;
                }
                *current = next;
                true
            });
            log_degraded();
        }
        *last = Some(Instant::now());
    })
}

#[cfg(unix)]
fn recapture(inherited: &OsStr) -> RuntimePath {
    let fallback = fallback::path(inherited);
    match capture::login_path(inherited, &fallback) {
        Ok(path) => {
            eprintln!("refreshed login-shell PATH after a missing command");
            resolved(merge(&path, &fallback), None)
        }
        Err(reason) => {
            let current = current().unwrap_or_default();
            resolved(merge(&current, &fallback), Some(reason))
        }
    }
}

#[cfg(not(unix))]
fn recapture(inherited: &OsStr) -> RuntimePath {
    initial_path(inherited, false)
}

fn allow_refresh(last: &mut Option<Instant>, now: Instant) -> bool {
    if last.is_some_and(|previous| now.duration_since(previous) < REFRESH_INTERVAL) {
        return false;
    }
    *last = Some(now);
    true
}

fn entries(path: &OsStr) -> impl Iterator<Item = PathBuf> + '_ {
    std::env::split_paths(path).filter(|p| !p.as_os_str().is_empty())
}

fn joined(paths: impl IntoIterator<Item = PathBuf>) -> OsString {
    let mut unique = Vec::new();
    for dir in paths {
        if !unique.contains(&dir) && std::env::join_paths([&dir]).is_ok() {
            unique.push(dir);
        }
    }
    std::env::join_paths(unique).expect("valid PATH entries")
}

#[cfg(unix)]
fn merge(preferred: &OsStr, fallback: &OsStr) -> OsString {
    joined(entries(preferred).chain(entries(fallback)))
}

#[cfg(unix)]
fn is_system_dir(dir: &Path) -> bool {
    SYSTEM_DIRS.iter().any(|system| dir == Path::new(system))
        || dir.starts_with("/var/run/com.apple.security.cryptexd")
        || dir.starts_with("/System")
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn refresh_allows_one_attempt_per_interval() {
        let mut last = None;
        let start = Instant::now();
        assert!(allow_refresh(&mut last, start));
        assert!(!allow_refresh(&mut last, start + REFRESH_INTERVAL / 2));
        assert!(allow_refresh(&mut last, start + REFRESH_INTERVAL));
    }

    #[test]
    fn recognizes_missing_command_status_and_shell_diagnostics() {
        assert!(command_missing(Some(127), ""));
        assert!(command_missing(Some(1), "sh: pnpm: command not found\n"));
        assert!(!command_missing(Some(126), "permission denied"));
        assert!(!command_missing(Some(1), "compile failed"));
    }
}

#[cfg(test)]
mod tests;
