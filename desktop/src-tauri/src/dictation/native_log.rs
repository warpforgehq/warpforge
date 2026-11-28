use std::ffi::{c_char, c_uint, c_void, CStr};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Once;

const LEVEL_WARN: c_uint = 3;
const LEVEL_ERROR: c_uint = 4;
const LEVEL_CONT: c_uint = 5;

static LAST_KEPT: AtomicBool = AtomicBool::new(false);

/// Route whisper.cpp and ggml logs through `forward`: warnings and errors reach
/// stderr with a `whisper:` prefix, debug and info lines are dropped.
pub fn install() {
    static ONCE: Once = Once::new();
    // SAFETY: `forward` never unwinds and ignores `user_data`.
    ONCE.call_once(|| unsafe {
        whisper_rs::set_log_callback(Some(forward), std::ptr::null_mut())
    });
}

fn keep(level: c_uint, last_kept: bool) -> bool {
    match level {
        LEVEL_WARN | LEVEL_ERROR => true,
        LEVEL_CONT => last_kept,
        _ => false,
    }
}

unsafe extern "C" fn forward(level: c_uint, text: *const c_char, _user_data: *mut c_void) {
    let kept = keep(level, LAST_KEPT.load(Ordering::Relaxed));
    if level != LEVEL_CONT {
        LAST_KEPT.store(kept, Ordering::Relaxed);
    }
    if !kept || text.is_null() {
        return;
    }
    let text = unsafe { CStr::from_ptr(text) }.to_string_lossy();
    let mut stderr = std::io::stderr().lock();
    let _ = if level == LEVEL_CONT {
        write!(stderr, "{text}")
    } else {
        write!(stderr, "whisper: {text}")
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_debug_and_info_keeps_warn_and_error() {
        assert!(!keep(1, true));
        assert!(!keep(2, true));
        assert!(keep(LEVEL_WARN, false));
        assert!(keep(LEVEL_ERROR, false));
    }

    #[test]
    fn continuation_follows_previous_line() {
        assert!(keep(LEVEL_CONT, true));
        assert!(!keep(LEVEL_CONT, false));
    }
}
