use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use transcribe_cpp::{Backend, CancelToken, Error, Model, ModelOptions};

/// A loaded model is dropped after this long without use.
pub const IDLE_UNLOAD: Duration = Duration::from_secs(5 * 60);

const DEFAULT_GPU: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));

struct Loaded {
    id: String,
    model: Arc<Model>,
    gpu: bool,
    last_used: Instant,
}

/// Keeps at most one speech model in memory, plus the CPU helper models
/// (voice activity, language ID), and unloads them when idle.
#[derive(Default)]
pub struct ModelCache {
    loaded: Mutex<Option<Loaded>>,
    helpers: Mutex<HashMap<String, (Arc<Model>, Instant)>>,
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

    /// Classify a library error; only device failures are worth a CPU retry.
    /// @param context what was being done, for the message
    /// @param error the library error
    /// @returns `Backend` for device, memory and unmapped native failures
    pub fn from_engine(context: &str, error: &Error) -> Self {
        let message = format!("{context}: {error}");
        match error {
            Error::Backend(_) | Error::OutOfMemory(_) | Error::Other(_) => Self::Backend(message),
            _ => Self::Other(message),
        }
    }
}

fn preferred_gpu(default_gpu: bool, id: &str, cached: Option<(&str, bool)>) -> bool {
    cached
        .filter(|(cached_id, _)| *cached_id == id)
        .map_or(default_gpu, |(_, gpu)| gpu)
}

fn load(path: &Path, backend: Backend) -> Result<Model, RecognitionError> {
    static INIT: OnceLock<Result<(), String>> = OnceLock::new();
    INIT.get_or_init(|| {
        super::native_log::install();
        transcribe_cpp::init_backends_default().map_err(|e| e.to_string())
    })
    .clone()
    .map_err(|e| RecognitionError::Other(format!("Could not start the speech engine: {e}")))?;
    let options = ModelOptions {
        backend,
        ..Default::default()
    };
    Model::load_with(path, &options)
        .map_err(|e| RecognitionError::from_engine("Could not load the speech model", &e))
}

impl ModelCache {
    pub fn is_cpu(&self) -> bool {
        self.loaded
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map_or(!DEFAULT_GPU, |current| !current.gpu)
    }

    /// Run `transcribe` with the speech model, retrying once on CPU when the
    /// GPU backend fails.
    /// @param id catalog id of the model
    /// @param path model file
    /// @param cancel the dictation's cancel token; a cancelled run is not retried
    /// @param transcribe the work; receives the model and whether it runs on GPU
    /// @returns the work's result, or a user-facing message
    pub fn run<T>(
        self: &Arc<Self>,
        id: &str,
        path: &Path,
        cancel: &CancelToken,
        transcribe: impl Fn(&Model) -> Result<T, RecognitionError>,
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
            let model = self.get(id, path, gpu)?;
            transcribe(&model)
        });
        self.touch();
        result.map_err(RecognitionError::into_message)
    }

    fn get(
        self: &Arc<Self>,
        id: &str,
        path: &Path,
        gpu: bool,
    ) -> Result<Arc<Model>, RecognitionError> {
        self.start_reaper();
        let mut loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(current) = loaded
            .as_mut()
            .filter(|current| current.id == id && current.gpu == gpu)
        {
            current.last_used = Instant::now();
            return Ok(current.model.clone());
        }
        *loaded = None;
        let backend = if gpu { Backend::Metal } else { Backend::Cpu };
        let model = Arc::new(load(path, backend)?);
        *loaded = Some(Loaded {
            id: id.to_string(),
            model: model.clone(),
            gpu,
            last_used: Instant::now(),
        });
        Ok(model)
    }

    /// A helper model (voice activity, language ID), loaded on CPU.
    /// @param id catalog id of the helper
    /// @param path model file
    /// @returns the shared model handle
    pub fn helper(self: &Arc<Self>, id: &str, path: &Path) -> Result<Arc<Model>, String> {
        self.start_reaper();
        let mut helpers = self.helpers.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((model, last_used)) = helpers.get_mut(id) {
            *last_used = Instant::now();
            return Ok(model.clone());
        }
        let model = Arc::new(load(path, Backend::Cpu).map_err(RecognitionError::into_message)?);
        helpers.insert(id.to_string(), (model.clone(), Instant::now()));
        Ok(model)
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
        self.helpers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
    }

    fn start_reaper(self: &Arc<Self>) {
        let cache = Arc::downgrade(self);
        self.reaper.get_or_init(move || {
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(30));
                let Some(cache) = cache.upgrade() else { return };
                cache.reap();
            });
        });
    }

    fn reap(&self) {
        let idle = |model: &Arc<Model>, last_used: Instant| {
            Arc::strong_count(model) == 1 && last_used.elapsed() >= IDLE_UNLOAD
        };
        let mut loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
        if loaded
            .as_ref()
            .is_some_and(|current| idle(&current.model, current.last_used))
        {
            *loaded = None;
        }
        drop(loaded);
        self.helpers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|_, (model, last_used)| !idle(model, *last_used));
    }
}

fn with_cpu_fallback<T>(
    gpu: bool,
    cancel: &CancelToken,
    mut run: impl FnMut(bool) -> Result<T, RecognitionError>,
) -> Result<T, RecognitionError> {
    match run(gpu) {
        Err(RecognitionError::Backend(message)) if gpu && !cancel.is_cancelled() => {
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
        let result = with_cpu_fallback(true, &CancelToken::new(), |gpu| {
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
        let result = with_cpu_fallback::<()>(true, &CancelToken::new(), |gpu| {
            assert!(gpu);
            Err(RecognitionError::Other("bad input".into()))
        });
        assert!(matches!(result, Err(RecognitionError::Other(_))));
    }

    #[test]
    fn never_retries_cpu_errors_or_cancelled_gpu_work() {
        for (gpu, cancelled) in [(false, false), (true, true)] {
            let token = CancelToken::new();
            if cancelled {
                token.cancel();
            }
            let mut attempts = 0;
            let result = with_cpu_fallback::<()>(gpu, &token, |_| {
                attempts += 1;
                Err(RecognitionError::Backend("failed".into()))
            });
            assert!(result.is_err());
            assert_eq!(attempts, 1);
        }
    }

    #[test]
    fn device_and_memory_errors_are_backend_errors() {
        let backend = Error::Backend("metal".into());
        let unsupported = Error::Unsupported("language".into());
        assert!(matches!(
            RecognitionError::from_engine("run", &backend),
            RecognitionError::Backend(_)
        ));
        assert!(matches!(
            RecognitionError::from_engine("run", &unsupported),
            RecognitionError::Other(_)
        ));
    }
}
