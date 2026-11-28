use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

use super::audio::{Resampler, WHISPER_RATE};

/// Longest recording; capture stops on its own here.
pub const MAX_RECORDING: Duration = Duration::from_secs(5 * 60);
const LEVEL_INTERVAL: Duration = Duration::from_millis(50);

const SAMPLE_CAP: usize = MAX_RECORDING.as_secs() as usize * WHISPER_RATE as usize;

// The callback writes each slot once and publishes completed frames through len.
struct CaptureBuffer {
    samples: Box<[AtomicU32]>,
    len: AtomicUsize,
}

impl CaptureBuffer {
    fn new() -> Self {
        Self {
            samples: (0..SAMPLE_CAP).map(|_| AtomicU32::new(0)).collect(),
            len: AtomicUsize::new(0),
        }
    }

    fn finish(&self) -> Vec<f32> {
        self.samples[..self.len.load(Ordering::Acquire)]
            .iter()
            .map(|sample| f32::from_bits(sample.load(Ordering::Relaxed)))
            .collect()
    }
}

/// What the capture thread reports while it runs.
pub enum Event {
    /// Peak level of the last interval (0..=1) and time since start.
    Level { level: f32, elapsed: Duration },
    /// [`MAX_RECORDING`] was reached and the microphone was released.
    LimitReached,
}

/// A running capture. The cpal stream is not `Send` on macOS, so it lives on
/// its own thread and this handle only talks to that thread.
pub struct Recording {
    stop: mpsc::Sender<()>,
    thread: JoinHandle<Vec<f32>>,
}

impl Recording {
    /// Stop capturing and hand back everything recorded.
    /// @returns the captured audio
    pub fn finish(self) -> Result<Vec<f32>, String> {
        let _ = self.stop.send(());
        self.thread
            .join()
            .map_err(|_| "The recording thread crashed.".to_string())
    }
}

/// Names of the available input devices.
/// @returns device names, default device first
pub fn input_devices() -> Vec<String> {
    let host = cpal::default_host();
    let default = host.default_input_device().and_then(|d| d.name().ok());
    let mut names: Vec<String> = host
        .input_devices()
        .map(|devices| devices.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default();
    if let Some(default) = default {
        names.retain(|name| name != &default);
        names.insert(0, default);
    }
    names
}

fn pick_device(name: Option<&str>) -> Result<cpal::Device, String> {
    let host = cpal::default_host();
    if let Some(name) = name {
        let found = host
            .input_devices()
            .ok()
            .and_then(|mut devices| devices.find(|d| d.name().ok().as_deref() == Some(name)));
        if let Some(device) = found {
            return Ok(device);
        }
    }
    host.default_input_device()
        .ok_or_else(|| "No microphone found.".to_string())
}

/// Open the microphone and start recording on a dedicated thread.
/// @param device input device name; `None` or an unknown name uses the default
/// @param on_event receives level updates and the limit notice
/// @returns a handle to stop the recording, once the stream is running
pub fn start(
    device: Option<String>,
    on_event: impl Fn(Event) + Send + 'static,
) -> Result<Recording, String> {
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let thread = std::thread::Builder::new()
        .name("dictation-capture".into())
        .spawn(move || {
            let buffer = Arc::new(CaptureBuffer::new());
            let peak = Arc::new(AtomicU32::new(0));
            let opened = open_stream(device.as_deref(), buffer.clone(), peak.clone());
            let stream = match opened {
                Ok(opened) => opened,
                Err(error) => {
                    let _ = ready_tx.send(Err(error));
                    return Vec::new();
                }
            };
            let _ = ready_tx.send(Ok(()));
            let started = Instant::now();
            let mut stream = Some(stream);
            loop {
                match stop_rx.recv_timeout(LEVEL_INTERVAL) {
                    Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
                    Err(RecvTimeoutError::Timeout) => {}
                }
                if stream.is_none() {
                    continue;
                }
                let level = f32::from_bits(peak.swap(0, Ordering::Relaxed));
                let elapsed = started.elapsed();
                on_event(Event::Level { level, elapsed });
                if elapsed >= MAX_RECORDING {
                    stream = None;
                    on_event(Event::LimitReached);
                }
            }
            drop(stream);
            buffer.finish()
        })
        .map_err(|e| format!("Could not start recording: {e}"))?;
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(Recording {
            stop: stop_tx,
            thread,
        }),
        Ok(Err(error)) => {
            let _ = thread.join();
            Err(error)
        }
        Err(_) => Err("The recording thread exited unexpectedly.".into()),
    }
}

fn open_stream(
    device: Option<&str>,
    buffer: Arc<CaptureBuffer>,
    peak: Arc<AtomicU32>,
) -> Result<cpal::Stream, String> {
    let device = pick_device(device)?;
    let supported = device
        .default_input_config()
        .map_err(|e| format!("The microphone is not available: {e}"))?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let stream = match format {
        SampleFormat::F32 => build::<f32>(&device, &config, buffer, peak),
        SampleFormat::I16 => build::<i16>(&device, &config, buffer, peak),
        SampleFormat::U16 => build::<u16>(&device, &config, buffer, peak),
        SampleFormat::I32 => build::<i32>(&device, &config, buffer, peak),
        SampleFormat::I8 => build::<i8>(&device, &config, buffer, peak),
        SampleFormat::U8 => build::<u8>(&device, &config, buffer, peak),
        other => return Err(format!("Unsupported microphone sample format {other:?}.")),
    }?;
    stream
        .play()
        .map_err(|e| format!("Could not start the microphone: {e}"))?;
    Ok(stream)
}

fn build<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    buffer: Arc<CaptureBuffer>,
    peak: Arc<AtomicU32>,
) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels);
    let mut resampler = Resampler::new(config.sample_rate.0);
    let mut len = 0;
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                let mut loudest = 0.0f32;
                for frame in data.chunks_exact(channels) {
                    if len >= SAMPLE_CAP {
                        break;
                    }
                    let mut mono = 0.0;
                    for &sample in frame {
                        let value = sample.to_sample::<f32>();
                        loudest = loudest.max(value.abs());
                        mono += value;
                    }
                    resampler.push(mono / channels as f32, |sample| {
                        if let Some(slot) = buffer.samples.get(len) {
                            slot.store(sample.to_bits(), Ordering::Relaxed);
                            len += 1;
                        }
                    });
                }
                buffer.len.store(len, Ordering::Release);
                peak.fetch_max(loudest.to_bits(), Ordering::Relaxed);
            },
            |error| eprintln!("warpforge: microphone stream error: {error}"),
            None,
        )
        .map_err(|e| format!("Could not open the microphone: {e}"))
}
