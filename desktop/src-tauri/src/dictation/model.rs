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
    cpu: AtomicBool,
}

impl ModelCache {
    pub fn is_cpu(&self) -> bool {
        !DEFAULT_GPU || self.cpu.load(Ordering::Relaxed)
    }

    pub fn run<T>(
        self: &Arc<Self>,
        id: &str,
        path: &Path,
        cancel: &AtomicBool,
        transcribe: impl Fn(&WhisperContext) -> Result<T, String>,
    ) -> Result<T, String> {
        let result = with_cpu_fallback(!self.is_cpu(), cancel, |gpu| {
            if !gpu {
                self.cpu.store(true, Ordering::Relaxed);
            }
            let context = self.get(id, path, gpu)?;
            transcribe(&context)
        });
        self.touch();
        result
    }

    fn get(
        self: &Arc<Self>,
        id: &str,
        path: &Path,
        gpu: bool,
    ) -> Result<Arc<WhisperContext>, String> {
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
            .ok_or_else(|| "The model path is not valid UTF-8.".to_string())?;
        let mut params = WhisperContextParameters::default();
        params.use_gpu(gpu);
        let context = WhisperContext::new_with_params(path, params)
            .map_err(|e| format!("Could not load the speech model: {e:?}"))?;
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
                if loaded
                    .as_ref()
                    .is_some_and(|current| current.last_used.elapsed() >= IDLE_UNLOAD)
                {
                    *loaded = None;
                }
            });
        });
    }
}

fn with_cpu_fallback<T>(
    gpu: bool,
    cancel: &AtomicBool,
    mut run: impl FnMut(bool) -> Result<T, String>,
) -> Result<T, String> {
    match run(gpu) {
        Err(_) if gpu && !cancel.load(Ordering::Relaxed) => run(false),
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
                Err("Metal failed".into())
            } else {
                Ok("transcript")
            }
        });
        assert_eq!(result.unwrap(), "transcript");
        assert_eq!(attempts, [true, false]);
    }

    #[test]
    fn never_retries_cpu_errors_or_cancelled_gpu_work() {
        for (gpu, cancelled) in [(false, false), (true, true)] {
            let mut attempts = 0;
            let result = with_cpu_fallback::<()>(gpu, &AtomicBool::new(cancelled), |_| {
                attempts += 1;
                Err("failed".into())
            });
            assert!(result.is_err());
            assert_eq!(attempts, 1);
        }
    }
}
