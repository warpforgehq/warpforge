use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use transcribe_cpp::CancelToken;

use super::audio::WHISPER_RATE;
use super::vocabulary::Delivery;

pub fn recording_path() -> Result<PathBuf, String> {
    dirs::home_dir()
        .map(|home| home.join(".warpforge/dictation/last.wav"))
        .ok_or_else(|| "Could not find the home directory.".into())
}

pub struct Diagnostics<'a> {
    pub cancel: &'a CancelToken,
    pub warning: Option<String>,
    writer: Option<hound::WavWriter<BufWriter<File>>>,
    decoded: Duration,
}

impl<'a> Diagnostics<'a> {
    pub fn new(cancel: &'a CancelToken, keep_recording: bool) -> Self {
        let mut diagnostics = Self {
            cancel,
            warning: None,
            writer: None,
            decoded: Duration::ZERO,
        };
        if keep_recording {
            match recording_path().and_then(|path| create_writer(&path)) {
                Ok(writer) => diagnostics.writer = Some(writer),
                Err(error) => diagnostics.failed(error),
            }
        }
        diagnostics
    }

    pub fn audio(&mut self, samples: &[f32]) {
        if let Some(writer) = self.writer.as_mut() {
            let result = samples
                .iter()
                .try_for_each(|&sample| writer.write_sample(sample));
            if let Err(error) = result {
                self.writer = None;
                self.failed(error.to_string());
            }
        }
    }

    pub fn engine(&self, backend: &str, language: Option<&str>, vocabulary: Delivery) {
        eprintln!(
            "warpforge: dictation backend={backend} language={} vocabulary={vocabulary:?}",
            language.unwrap_or("auto")
        );
    }

    pub fn decoded(&mut self, started: Instant, samples: usize) {
        let elapsed = started.elapsed();
        self.decoded += elapsed;
        eprintln!(
            "warpforge: dictation decode samples={samples} decode_ms={}",
            elapsed.as_millis()
        );
    }

    pub fn finish(&mut self) {
        if let Some(writer) = self.writer.take() {
            if let Err(error) = writer.finalize() {
                self.failed(error.to_string());
            }
        }
    }

    fn failed(&mut self, error: String) {
        eprintln!("warpforge: could not save dictation recording: {error}");
        self.warning = Some("Could not keep the recording. Check available disk space.".into());
    }
}

impl Drop for Diagnostics<'_> {
    fn drop(&mut self) {
        self.finish();
        eprintln!(
            "warpforge: dictation total_decode_ms={}",
            self.decoded.as_millis()
        );
    }
}

fn create_writer(path: &Path) -> Result<hound::WavWriter<BufWriter<File>>, String> {
    std::fs::create_dir_all(path.parent().ok_or("Invalid recording path.")?)
        .map_err(|error| error.to_string())?;
    hound::WavWriter::create(
        path,
        hound::WavSpec {
            channels: 1,
            sample_rate: WHISPER_RATE,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        },
    )
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_the_exact_decode_samples_and_overwrites_the_previous_recording() {
        let dir = crate::dictation::test_dir();
        let path = dir.join("last.wav");
        let cancel = CancelToken::new();
        let mut diagnostics = Diagnostics::new(&cancel, false);
        assert!(diagnostics.writer.is_none());
        diagnostics.writer = Some(create_writer(&path).unwrap());
        diagnostics.audio(&[0.125, -0.25, 0.0]);
        diagnostics.audio(&[0.5, 0.0]);
        diagnostics.finish();
        let mut reader = hound::WavReader::open(&path).unwrap();
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.spec().sample_rate, 16_000);
        assert_eq!(
            reader
                .samples::<f32>()
                .collect::<Result<Vec<_>, _>>()
                .unwrap(),
            [0.125, -0.25, 0.0, 0.5, 0.0]
        );
        drop(reader);
        diagnostics.writer = Some(create_writer(&path).unwrap());
        diagnostics.audio(&[0.75]);
        diagnostics.finish();
        let mut reader = hound::WavReader::open(&path).unwrap();
        assert_eq!(reader.samples::<f32>().next().unwrap().unwrap(), 0.75);
        assert_eq!(reader.duration(), 1);
        drop(reader);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
