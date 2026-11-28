//! A desktop-owned daemon shares its launching app's lifetime.

use std::future::pending;
use std::time::Duration;

pub(crate) fn current_parent() -> u32 {
    // SAFETY: getppid has no preconditions.
    unsafe { libc::getppid() as u32 }
}

pub(super) async fn exited(parent: Option<u32>) {
    let Some(parent) = parent else {
        return pending().await;
    };
    if current_parent() != parent || parent <= 1 {
        return;
    }

    #[cfg(target_os = "macos")]
    {
        let (send, recv) = tokio::sync::oneshot::channel();
        // A dedicated thread keeps this wait outside Tokio's blocking pool,
        // which would otherwise delay normal shutdown until the app exited.
        if std::thread::Builder::new()
            .name("desktop-parent-watch".into())
            .spawn(move || {
                let result = wait_for_exit(parent, || current_parent() == parent, None);
                let _ = send.send(result);
            })
            .is_ok()
        {
            match recv.await {
                Ok(Ok(())) => return,
                Ok(Err(error)) => eprintln!("desktop parent watch: {error}"),
                Err(error) => eprintln!("desktop parent watch: {error}"),
            }
        }
    }

    while current_parent() == parent {
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

#[cfg(target_os = "macos")]
fn wait_for_exit(
    pid: u32,
    still_parent: impl FnOnce() -> bool,
    timeout: Option<&libc::timespec>,
) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::ptr::null;

    // SAFETY: kqueue returns a new descriptor, owned here until the wait ends.
    let fd = unsafe { libc::kqueue() };
    if fd == -1 {
        return Err(Error::last_os_error());
    }
    let queue = unsafe { OwnedFd::from_raw_fd(fd) };
    // SAFETY: the descriptor is live.
    if unsafe { libc::fcntl(queue.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
        return Err(Error::last_os_error());
    }
    let registration = libc::kevent {
        ident: pid as libc::uintptr_t,
        filter: libc::EVFILT_PROC,
        flags: libc::EV_ADD | libc::EV_ONESHOT,
        fflags: libc::NOTE_EXIT,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    // SAFETY: the change list contains one initialized kevent.
    let registered = unsafe {
        libc::kevent(
            queue.as_raw_fd(),
            &registration,
            1,
            std::ptr::null_mut(),
            0,
            null(),
        )
    };
    // Recheck after registration to cover exit before kqueue attached.
    if !still_parent() {
        return Ok(());
    }
    if registered == -1 {
        return Err(Error::last_os_error());
    }
    let mut event = std::mem::MaybeUninit::uninit();
    loop {
        // SAFETY: the event list points to space for one kevent.
        let count = unsafe {
            libc::kevent(
                queue.as_raw_fd(),
                null(),
                0,
                event.as_mut_ptr(),
                1,
                timeout.map_or(null(), std::ptr::from_ref),
            )
        };
        match count {
            1 => return Ok(()),
            0 => return Err(ErrorKind::TimedOut.into()),
            _ => {
                let error = Error::last_os_error();
                if error.kind() != ErrorKind::Interrupted {
                    return Err(error);
                }
            }
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn kqueue_wakes_when_the_watched_process_exits() {
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("20")
            .spawn()
            .unwrap();
        let pid = child.id();
        let result = wait_for_exit(
            pid,
            || {
                child.kill().unwrap();
                true
            },
            Some(&libc::timespec {
                tv_sec: 2,
                tv_nsec: 0,
            }),
        );
        child.wait().unwrap();
        result.unwrap();
    }

    #[tokio::test]
    async fn already_reparented_daemon_shuts_down_without_registering_a_watch() {
        exited(Some(1)).await;
    }
}
