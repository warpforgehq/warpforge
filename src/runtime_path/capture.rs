use std::ffi::{OsStr, OsString};
use std::io::{self, Read};
use std::os::fd::AsRawFd;
use std::os::unix::{ffi::OsStringExt, process::CommandExt};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use super::{entries, is_system_dir, merge};

const BEGIN: &[u8] = b"\x1eWARPFORGE_PATH_BEGIN\x1f";
const END: &[u8] = b"\x1eWARPFORGE_PATH_END\x1f";
const SCRIPT: &str =
    "printf '\\036WARPFORGE_PATH_BEGIN\\037%s\\036WARPFORGE_PATH_END\\037' \"$PATH\"";
const LIMIT: Duration = Duration::from_secs(10);
const MAX_OUTPUT: usize = 256 * 1024;

pub(super) fn login_path(inherited: &OsStr) -> Result<OsString, String> {
    capture_login_path(|mode| capture(inherited, mode))
}

/// Runs both shells concurrently so startup waits only for the slower one.
fn capture_login_path(
    capture: impl Fn(&str) -> Result<OsString, String> + Sync,
) -> Result<OsString, String> {
    let attempt = |mode| {
        let once = || capture(mode).and_then(usable);
        once().or_else(|_| once())
    };
    // Interactive rc files often initialize version managers that a
    // non-interactive login shell skips, so interactive entries go first.
    let (interactive, login) = std::thread::scope(|scope| {
        let interactive = scope.spawn(|| attempt("-ilc"));
        let login = attempt("-lc");
        let interactive = interactive
            .join()
            .unwrap_or_else(|_| Err("interactive capture panicked".into()));
        (interactive, login)
    });
    match (interactive, login) {
        (Ok(interactive), Ok(login)) => Ok(merge(&interactive, &login)),
        (Ok(path), Err(_)) | (Err(_), Ok(path)) => Ok(path),
        (Err(interactive), Err(login)) => Err(format!(
            "could not capture login-shell PATH: {interactive}; {login}"
        )),
    }
}

fn usable(path: OsString) -> Result<OsString, String> {
    if entries(&path).any(|dir| !is_system_dir(&dir) && dir.is_dir()) {
        Ok(path)
    } else {
        Err("login shell returned only system or unavailable PATH directories".into())
    }
}

fn capture(inherited: &OsStr, mode: &str) -> Result<OsString, String> {
    let shell = std::env::var_os("SHELL")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/bin/sh".into());
    capture_from(&shell, inherited, mode, LIMIT)
        .map_err(|error| format!("login shell {shell:?} ({mode}) {error}"))
}

fn capture_from(
    shell: &OsStr,
    inherited: &OsStr,
    mode: &str,
    timeout: Duration,
) -> Result<OsString, String> {
    // Capture from the launcher's environment, even after the daemon has
    // installed its fallback PATH. Otherwise that fallback can look recovered.
    let mut command = Command::new(shell);
    if inherited.is_empty() {
        command.env_remove("PATH");
    } else {
        command.env("PATH", inherited);
    }
    let mut child = command
        .args([mode, SCRIPT])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|error| format!("could not start: {error}"))?;
    let mut stdout = child.stdout.take().expect("piped stdout");
    let fd = stdout.as_raw_fd();
    // SAFETY: fd is the live read end of this capture's private pipe.
    let nonblocking = unsafe { libc::fcntl(fd, libc::F_SETFL, libc::O_NONBLOCK) };
    let result = if nonblocking == -1 {
        Err(format!(
            "could not configure stdout: {}",
            io::Error::last_os_error()
        ))
    } else {
        read_path(&mut stdout, &mut child, timeout)
    };
    if result.is_err() && matches!(child.try_wait(), Ok(None)) {
        // Kill startup hooks still in the shell's process group.
        crate::signal::signal_group(child.id(), libc::SIGKILL);
        let _ = child.wait();
    }
    result
}

fn read_path(
    stdout: &mut impl Read,
    child: &mut std::process::Child,
    timeout: Duration,
) -> Result<OsString, String> {
    let deadline = Instant::now() + timeout;
    let mut output = Vec::new();
    let mut buf = [0; 4096];
    let mut eof = false;
    loop {
        if Instant::now() >= deadline {
            return Err(format!("timed out after {} seconds", timeout.as_secs_f32()));
        }
        if !eof {
            match stdout.read(&mut buf) {
                Ok(0) => eof = true,
                Ok(len) => {
                    output.extend_from_slice(&buf[..len]);
                    if output.len() > MAX_OUTPUT {
                        return Err("produced excessive startup output".into());
                    }
                    continue;
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(error) => return Err(format!("could not read stdout: {error}")),
            }
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("could not wait: {error}"))?
        {
            if !status.success() {
                return Err(format!("exited with {status}"));
            }
            // A hook can leave a background process holding stdout open.
            if let Some(path) = framed_path(&output) {
                return Ok(OsString::from_vec(path.to_vec()));
            }
            if eof {
                return Err("returned no PATH marker or an empty PATH".into());
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn framed_path(output: &[u8]) -> Option<&[u8]> {
    let start = output
        .windows(BEGIN.len())
        .rposition(|bytes| bytes == BEGIN)?
        + BEGIN.len();
    let end = output[start..]
        .windows(END.len())
        .position(|bytes| bytes == END)?;
    (end > 0).then(|| &output[start..start + end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;

    /// Linux refuses to exec a file that is still open for writing (ETXTBSY),
    /// so the handle is closed and only the path is kept.
    fn shell(script: &str) -> tempfile::TempPath {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        writeln!(file, "#!/bin/sh\n{script}").unwrap();
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o700))
            .unwrap();
        file.into_temp_path()
    }

    #[test]
    fn merges_interactive_entries_before_login_entries() {
        let temp = tempfile::tempdir().unwrap();
        let brew = temp.path().join("homebrew/sbin");
        let nvm = temp.path().join(".nvm/versions/node/v20.19.5/bin");
        for dir in [&brew, &nvm] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let file = shell(&format!(
            "if [ \"$1\" = -ilc ]; then PATH={}:{}:/usr/bin; else PATH={}:/usr/bin; fi; eval \"$2\"",
            nvm.display(),
            brew.display(),
            brew.display()
        ));
        let result = capture_login_path(|mode| {
            capture_from(
                file.as_os_str(),
                OsStr::new("/usr/bin:/bin"),
                mode,
                Duration::from_secs(5),
            )
        })
        .unwrap();
        assert_eq!(
            entries(&result).collect::<Vec<_>>(),
            [nvm, brew, "/usr/bin".into()]
        );
    }

    #[test]
    fn either_shell_alone_is_enough_and_each_retries_once() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().as_os_str();
        for failing in ["-ilc", "-lc"] {
            let modes = std::sync::Mutex::new(Vec::new());
            let result = capture_login_path(|mode| {
                modes.lock().unwrap().push(mode.to_string());
                if mode == failing {
                    Err("timed out".into())
                } else {
                    Ok(path.to_os_string())
                }
            });
            assert_eq!(result.unwrap(), path);
            let modes = modes.into_inner().unwrap();
            assert_eq!(modes.iter().filter(|m| *m == failing).count(), 2);
            assert_eq!(modes.len(), 3);
        }
    }

    #[test]
    fn fails_only_when_both_shells_fail() {
        let error = capture_login_path(|mode| match mode {
            "-ilc" => Err("timed out".into()),
            _ => Ok("/usr/bin:/bin".into()),
        })
        .unwrap_err();
        assert!(error.contains("timed out"), "{error}");
        assert!(error.contains("only system"), "{error}");
    }

    #[test]
    fn takes_framed_path_through_startup_noise_and_open_stdout() {
        let file = shell("echo startup; (sleep 2) & PATH=/example/bin; eval \"$2\"");
        assert_eq!(
            capture_from(
                file.as_os_str(),
                OsStr::new("/usr/bin:/bin"),
                "-lc",
                Duration::from_secs(1)
            )
            .unwrap(),
            "/example/bin"
        );
    }

    #[test]
    fn the_shell_receives_the_original_inherited_path() {
        let file = shell("eval \"$2\"");
        let inherited = OsStr::new("/original/bin:/usr/bin:/bin");
        assert_eq!(
            capture_from(file.as_os_str(), inherited, "-ilc", Duration::from_secs(1)).unwrap(),
            inherited
        );
    }

    #[test]
    fn times_out_and_cleans_up_a_slow_shell() {
        let file = shell("sleep 10");
        let start = Instant::now();
        let error = capture_from(
            file.as_os_str(),
            OsStr::new("/usr/bin:/bin"),
            "-ilc",
            Duration::from_millis(50),
        )
        .unwrap_err();
        assert!(error.contains("timed out"), "{error}");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn rejects_empty_or_incomplete_frames() {
        assert_eq!(framed_path(b"noise"), None);
        assert_eq!(framed_path(BEGIN), None);
        assert_eq!(framed_path(&[BEGIN, END].concat()), None);
    }
}
