use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use whisper_rs::{WhisperContext, WhisperContextParameters};

use super::{audio, diagnostics::Diagnostics, transcribe, vad};

struct Fixtures(PathBuf);

impl Drop for Fixtures {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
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

fn check(samples: &[f32], expected: &str) {
    let model = std::env::var("WARPFORGE_TEST_WHISPER_MODEL")
        .expect("set WARPFORGE_TEST_WHISPER_MODEL to a multilingual ggml model path");
    let context =
        WhisperContext::new_with_params(&model, WhisperContextParameters::default()).unwrap();
    let text = transcribe::transcribe(
        &context,
        samples,
        &vad::speech_ranges(samples),
        "auto",
        &[],
        "",
        &mut Diagnostics::new(&AtomicBool::new(false), false),
    )
    .unwrap();
    assert!(!text.is_empty());
    for word in expected.split_whitespace() {
        assert!(
            text.to_lowercase().contains(&word.to_lowercase()),
            "missing {word:?} in {text:?}"
        );
    }
}

#[test]
#[ignore]
fn transcribes_wav_fixture() {
    if let Ok(path) = std::env::var("WARPFORGE_TEST_WAV") {
        check(
            &read_wav(Path::new(&path)),
            &std::env::var("WARPFORGE_TEST_EXPECT").unwrap_or_default(),
        );
    } else {
        let audio = say(
            &Fixtures(super::test_dir()),
            "Samantha",
            "Open the settings page and commit the changes.",
        );
        check(&audio, "settings commit");
    }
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
fn transcribes_ukrainian_then_english() {
    let fixtures = Fixtures(super::test_dir());
    let mut audio = say(&fixtures, "Lesya", "Відкрий налаштування.");
    audio.resize(audio.len() + audio::WHISPER_RATE as usize * 3 / 4, 0.0);
    audio.extend(say(&fixtures, "Samantha", "Then commit the changes."));
    assert!(vad::speech_ranges(&audio).len() >= 2);
    check(&audio, "налаштування commit changes");
}

#[test]
#[ignore]
fn transcribes_the_last_ukrainian_word_without_trailing_silence() {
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
    assert!(audio.last().unwrap().abs() >= 0.0001);
    let ranges = vad::speech_ranges(&audio);
    assert_eq!(
        ranges.last().unwrap().end,
        audio.len(),
        "VAD clipped the final word"
    );
    check(&audio, "фактично");
}
