use std::ffi::{c_char, c_void, CStr};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Once;

use transcribe_cpp::sys::{transcribe_log_level as Level, transcribe_log_set};

static LAST_KEPT: AtomicBool = AtomicBool::new(false);

/// Route transcribe.cpp and ggml logs through `forward`: warnings and errors
/// reach stderr with a `transcribe:` prefix, debug and info lines are dropped.
/// The crate's own `init_logging` would hand warnings to `env_logger`, which
/// drops them at its default level.
pub fn install() {
    static ONCE: Once = Once::new();
    // SAFETY: `forward` never unwinds and ignores `user_data`.
    ONCE.call_once(|| unsafe { transcribe_log_set(Some(forward), std::ptr::null_mut()) });
}

fn keep(level: Level, last_kept: bool) -> bool {
    match level {
        Level::TRANSCRIBE_LOG_LEVEL_WARN | Level::TRANSCRIBE_LOG_LEVEL_ERROR => true,
        Level::TRANSCRIBE_LOG_LEVEL_CONT => last_kept,
        _ => false,
    }
}

unsafe extern "C" fn forward(level: Level, text: *const c_char, _user_data: *mut c_void) {
    let continuation = level == Level::TRANSCRIBE_LOG_LEVEL_CONT;
    let kept = keep(level, LAST_KEPT.load(Ordering::Relaxed));
    if !continuation {
        LAST_KEPT.store(kept, Ordering::Relaxed);
    }
    if !kept || text.is_null() {
        return;
    }
    let text = unsafe { CStr::from_ptr(text) }.to_string_lossy();
    let mut stderr = std::io::stderr().lock();
    let _ = if continuation {
        write!(stderr, "{text}")
    } else {
        write!(stderr, "transcribe: {text}")
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_debug_and_info_keeps_warn_and_error() {
        assert!(!keep(Level::TRANSCRIBE_LOG_LEVEL_DEBUG, true));
        assert!(!keep(Level::TRANSCRIBE_LOG_LEVEL_INFO, true));
        assert!(keep(Level::TRANSCRIBE_LOG_LEVEL_WARN, false));
        assert!(keep(Level::TRANSCRIBE_LOG_LEVEL_ERROR, false));
    }

    #[test]
    fn continuation_follows_previous_line() {
        assert!(keep(Level::TRANSCRIBE_LOG_LEVEL_CONT, true));
        assert!(!keep(Level::TRANSCRIBE_LOG_LEVEL_CONT, false));
    }
}
