use super::Hold;

#[cfg(all(target_os = "macos", not(test)))]
struct Caffeinate(std::process::Child);

#[cfg(all(target_os = "macos", not(test)))]
impl Drop for Caffeinate {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// `-i` blocks idle sleep only; `-w` ends the hold if the daemon dies first.
#[cfg(all(target_os = "macos", not(test)))]
pub(super) fn spawn() -> Option<Hold> {
    let pid = std::process::id().to_string();
    match std::process::Command::new("/usr/bin/caffeinate")
        .args(["-i", "-w", &pid])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        Ok(child) => Some(Box::new(Caffeinate(child))),
        Err(error) => {
            eprintln!("keep awake: could not start caffeinate: {error}");
            None
        }
    }
}

#[cfg(any(not(target_os = "macos"), test))]
pub(super) fn spawn() -> Option<Hold> {
    None
}
