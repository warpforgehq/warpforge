use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use whisper_rs::{WhisperContext, WhisperContextParameters};

/// A loaded model is dropped after this long without use.
pub const IDLE_UNLOAD: Duration = Duration::from_secs(5 * 60);

const DEFAULT_GPU: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));

struct Loaded {
    id: String,
    context: Arc<WhisperContext>,
    gpu: bool,
    last_used: Instant,
}

/// Keeps at most one whisper model in memory and unloads it when idle.
#[derive(Default)]
pub struct ModelCache {
    loaded: Mutex<Option<Loaded>>,
    reaper: OnceLock<()>,
}

#[derive(Debug)]
pub enum RecognitionError {
    Backend(String),
    Other(String),
}

impl RecognitionError {
    fn into_message(self) -> String {
        match self {
            Self::Backend(message) | Self::Other(message) => message,
        }
    }
}

fn preferred_gpu(default_gpu: bool, id: &str, cached: Option<(&str, bool)>) -> bool {
    cached
        .filter(|(cached_id, _)| *cached_id == id)
        .map_or(default_gpu, |(_, gpu)| gpu)
}

impl ModelCache {
    pub fn is_cpu(&self) -> bool {
        self.loaded
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map_or(!DEFAULT_GPU, |current| !current.gpu)
    }

    pub fn run<T>(
        self: &Arc<Self>,
        id: &str,
        path: &Path,
        cancel: &AtomicBool,
        transcribe: impl Fn(&WhisperContext) -> Result<T, RecognitionError>,
    ) -> Result<T, String> {
        let gpu = {
            let loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
            preferred_gpu(
                DEFAULT_GPU,
                id,
                loaded
                    .as_ref()
                    .map(|current| (current.id.as_str(), current.gpu)),
            )
        };
        let result = with_cpu_fallback(gpu, cancel, |gpu| {
            let context = self.get(id, path, gpu)?;
            transcribe(&context)
        });
        self.touch();
        result.map_err(RecognitionError::into_message)
    }

    fn get(
        self: &Arc<Self>,
        id: &str,
        path: &Path,
        gpu: bool,
    ) -> Result<Arc<WhisperContext>, RecognitionError> {
        self.start_reaper();
        let mut loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(current) = loaded
            .as_mut()
            .filter(|current| current.id == id && current.gpu == gpu)
        {
            current.last_used = Instant::now();
            return Ok(current.context.clone());
        }
        *loaded = None;
        let path = path
            .to_str()
            .filter(|path| !path.contains('\0'))
            .ok_or_else(|| RecognitionError::Other("The speech model path is invalid.".into()))?;
        super::native_log::install();
        let mut params = WhisperContextParameters::default();
        params.use_gpu(gpu);
        let context = WhisperContext::new_with_params(path, params).map_err(|e| {
            RecognitionError::Backend(format!("Could not load the speech model: {e:?}"))
        })?;
        let context = Arc::new(context);
        *loaded = Some(Loaded {
            id: id.to_string(),
            context: context.clone(),
            gpu,
            last_used: Instant::now(),
        });
        Ok(context)
    }

    /// Mark the loaded model as just used, so the idle timer restarts.
    fn touch(&self) {
        if let Some(current) = self
            .loaded
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_mut()
        {
            current.last_used = Instant::now();
        }
    }

    /// Drop the loaded model if it is `id`.
    /// @param id catalog id of the model being removed
    pub fn unload(&self, id: &str) {
        let mut loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
        if loaded.as_ref().is_some_and(|current| current.id == id) {
            *loaded = None;
        }
    }

    fn start_reaper(self: &Arc<Self>) {
        let cache = Arc::downgrade(self);
        self.reaper.get_or_init(move || {
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(30));
                let Some(cache) = cache.upgrade() else { return };
                let mut loaded = cache.loaded.lock().unwrap_or_else(|e| e.into_inner());
                if loaded.as_ref().is_some_and(|current| {
                    Arc::strong_count(&current.context) == 1
                        && current.last_used.elapsed() >= IDLE_UNLOAD
                }) {
                    *loaded = None;
                }
            });
        });
    }
}

fn with_cpu_fallback<T>(
    gpu: bool,
    cancel: &AtomicBool,
    mut run: impl FnMut(bool) -> Result<T, RecognitionError>,
) -> Result<T, RecognitionError> {
    match run(gpu) {
        Err(RecognitionError::Backend(message)) if gpu && !cancel.load(Ordering::Relaxed) => {
            eprintln!("warpforge: retrying dictation on CPU after a backend error: {message}");
            run(false)
        }
        result => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_gpu_error_once_on_cpu() {
        let mut attempts = Vec::new();
        let cancelled = AtomicBool::new(false);
        let result = with_cpu_fallback(true, &cancelled, |gpu| {
            attempts.push(gpu);
            if gpu {
                Err(RecognitionError::Backend("Metal failed".into()))
            } else {
                Ok("transcript")
            }
        });
        assert_eq!(result.unwrap(), "transcript");
        assert_eq!(attempts, [true, false]);
    }

    #[test]
    fn cpu_fallback_only_applies_to_the_current_model_load() {
        assert!(!preferred_gpu(true, "a", Some(("a", false))));
        assert!(preferred_gpu(true, "b", Some(("a", false))));
        assert!(preferred_gpu(true, "a", None));
        assert!(!preferred_gpu(false, "a", None));
    }

    #[test]
    fn a_non_backend_error_does_not_retry_on_cpu() {
        let cancelled = AtomicBool::new(false);
        let result = with_cpu_fallback::<()>(true, &cancelled, |gpu| {
            assert!(gpu);
            Err(RecognitionError::Other("bad input".into()))
        });
        assert!(matches!(result, Err(RecognitionError::Other(_))));
    }

    #[test]
    fn never_retries_cpu_errors_or_cancelled_gpu_work() {
        for (gpu, cancelled) in [(false, false), (true, true)] {
            let mut attempts = 0;
            let result = with_cpu_fallback::<()>(gpu, &AtomicBool::new(cancelled), |_| {
                attempts += 1;
                Err(RecognitionError::Backend("failed".into()))
            });
            assert!(result.is_err());
            assert_eq!(attempts, 1);
        }
    }
}
