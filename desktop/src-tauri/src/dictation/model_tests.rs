use std::path::{Path, PathBuf};
use std::sync::Arc;

use transcribe_cpp::CancelToken;

use super::catalog::{self, Role};
use super::model::ModelCache;
use super::pipeline::{self, Recognition};
use super::{audio, vad};

struct Fixtures(PathBuf);

impl Drop for Fixtures {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn models_dir() -> PathBuf {
    std::env::var_os("WARPFORGE_TEST_MODELS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| catalog::models_dir().unwrap())
}

fn say(fixtures: &Fixtures, voice: &str, phrase: &str) -> Vec<f32> {
    let path = fixtures.0.join(format!("{voice}.wav"));
    let status = std::process::Command::new("say")
        .args([
            "-v",
            voice,
            "--file-format=WAVE",
            "--data-format=LEI16@16000",
            "-o",
        ])
        .arg(&path)
        .arg(phrase)
        .status()
        .expect("macOS say is required");
    assert!(status.success(), "enable the {voice} system voice");
    read_wav(&path)
}

fn read_wav(path: &Path) -> Vec<f32> {
    let mut reader = hound::WavReader::open(path).unwrap();
    let spec = reader.spec();
    let samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().map(Result::unwrap).collect(),
        hound::SampleFormat::Int => {
            let scale = (1i64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|s| s.unwrap() as f32 / scale)
                .collect()
        }
    };
    audio::to_whisper_input(&samples, spec.channels, spec.sample_rate)
}

fn recognize(samples: &[f32]) -> String {
    let options = Recognition {
        model: std::env::var("WARPFORGE_TEST_MODEL").unwrap_or_else(|_| "parakeet-ultra".into()),
        language: "auto".into(),
        languages: ["uk", "ru", "en"].map(String::from).to_vec(),
        custom_words: String::new(),
        project_words: String::new(),
        hints: Vec::new(),
        keep_recording: false,
    };
    let models = Arc::new(ModelCache::default());
    pipeline::recognize(&models, &models_dir(), samples, &options, &CancelToken::new())
        .unwrap()
        .text
}

fn check(samples: &[f32], expected: &str) {
    let text = recognize(samples);
    assert!(!text.is_empty());
    for word in expected.split_whitespace() {
        assert!(
            text.to_lowercase().contains(&word.to_lowercase()),
            "missing {word:?} in {text:?}"
        );
    }
}

fn vad_ranges(samples: &[f32]) -> Vec<std::ops::Range<usize>> {
    let dir = models_dir();
    let entry = catalog::helper(Role::Vad).unwrap();
    let path = catalog::installed_helper(&dir, Role::Vad).expect("download the speech model first");
    let model = Arc::new(ModelCache::default()).helper(&entry.id, &path).unwrap();
    vad::speech_ranges(&model, samples).unwrap()
}

#[test]
#[ignore]
fn transcribes_english() {
    let audio = say(
        &Fixtures(super::test_dir()),
        "Samantha",
        "Open the settings page and commit the changes.",
    );
    check(&audio, "settings commit");
}

#[test]
#[ignore]
fn transcribes_ukrainian() {
    let audio = say(
        &Fixtures(super::test_dir()),
        "Lesya",
        "Відкрий налаштування і перевір зміни в проєкті.",
    );
    check(&audio, "налаштування зміни");
}

#[test]
#[ignore]
fn transcribes_russian() {
    let audio = say(
        &Fixtures(super::test_dir()),
        "Milena",
        "Открой настройки и проверь изменения в проекте.",
    );
    check(&audio, "настройки изменения");
}

#[test]
#[ignore]
fn silence_is_no_speech() {
    assert_eq!(recognize(&vec![0.0005; audio::WHISPER_RATE as usize * 3]), "");
}

#[test]
#[ignore]
fn keeps_the_last_ukrainian_word_without_trailing_silence() {
    let mut audio = say(
        &Fixtures(super::test_dir()),
        "Lesya",
        "Перевір, як це працює фактично.",
    );
    let last_audible = audio
        .iter()
        .rposition(|sample| sample.abs() >= 0.0001)
        .expect("the fixture must contain speech");
    audio.truncate(last_audible + 1);
    let span = vad::span(&vad_ranges(&audio), audio.len()).unwrap();
    assert_eq!(span.end, audio.len(), "VAD clipped the final word");
    check(&audio, "фактично");
}

/// Set `WARPFORGE_TEST_EXPECT` to space-separated words to check.
#[test]
#[ignore]
fn transcribes_the_last_kept_recording() {
    let path = std::env::var_os("WARPFORGE_TEST_WAV")
        .map(PathBuf::from)
        .unwrap_or_else(|| super::diagnostics::recording_path().unwrap());
    if !path.is_file() {
        eprintln!("skipped: no recording at {}", path.display());
        return;
    }
    let audio = read_wav(&path);
    let expected = std::env::var("WARPFORGE_TEST_EXPECT").unwrap_or_default();
    if expected.is_empty() {
        eprintln!("transcript: {}", recognize(&audio));
    } else {
        check(&audio, &expected);
    }
}
