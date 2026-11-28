use std::ops::Range;
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use transcribe_cpp::CancelToken;

use super::catalog::{self, Role};
use super::diagnostics::Diagnostics;
use super::model::ModelCache;
use super::transcribe::{self, language};
use super::vocabulary::Vocabulary;
use super::{audio::WHISPER_RATE, chunking, vad};

const NO_AUDIO: &str = "The microphone sent no sound. Allow Warpforge in System Settings → \
                        Privacy & Security → Microphone, then try again.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recognition {
    pub model: String,
    pub language: String,
    pub languages: Vec<String>,
    pub custom_words: String,
    pub project_words: String,
    pub hints: Vec<String>,
    #[serde(default)]
    pub keep_recording: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Transcript {
    pub text: String,
    pub warning: Option<String>,
}

/// Turn a finished recording into text: voice activity, chunking, language
/// ID, then the speech model.
/// @param models the model cache
/// @param dir models directory
/// @param input 16 kHz mono recording
/// @param options the dictation settings
/// @param cancel the dictation's cancel token
/// @returns the transcript, empty when no speech was heard or it was cancelled
pub fn recognize(
    models: &Arc<ModelCache>,
    dir: &Path,
    input: &[f32],
    options: &Recognition,
    cancel: &CancelToken,
) -> Result<Transcript, String> {
    if input.is_empty() || cancel.is_cancelled() {
        return Ok(Transcript::default());
    }
    if input.iter().all(|s| *s == 0.0) {
        return Err(NO_AUDIO.into());
    }
    let entry = catalog::find(&options.model)
        .filter(|entry| entry.role == Role::Asr)
        .ok_or_else(|| format!("Unknown speech model {}.", options.model))?;
    if !catalog::is_installed(dir, entry) {
        return Err(format!("The {} model is not downloaded.", entry.name));
    }
    let ranges = speech_ranges(models, dir, input)?;
    let Some(span) = vad::span(&ranges, input.len()) else {
        eprintln!("warpforge: dictation heard no speech");
        return Ok(Transcript::default());
    };
    let chunks = chunking::chunks(&ranges, span.clone());
    eprintln!(
        "warpforge: dictation model={} duration_ms={} speech_ranges={} chunks={} tail_trimmed_samples={}",
        entry.id,
        input.len() * 1000 / WHISPER_RATE as usize,
        ranges.len(),
        chunks.len(),
        input.len() - span.end
    );
    let language = spoken_language(models, dir, input, &ranges, options);
    let vocabulary = Vocabulary::new(&options.custom_words, &options.project_words, &options.hints);
    let path = dir.join(&entry.file().filename);
    models.run(&entry.id, &path, cancel, |model| {
        let mut diagnostics = Diagnostics::new(cancel, options.keep_recording);
        let result = transcribe::transcribe(
            model,
            input,
            &chunks,
            language.as_deref(),
            &vocabulary,
            &mut diagnostics,
        );
        diagnostics.finish();
        result.map(|text| Transcript {
            text: vocabulary.replace(&text),
            warning: match (&vocabulary.warning, &diagnostics.warning) {
                (Some(first), Some(second)) => Some(format!("{first} {second}")),
                (first, second) => first.as_ref().or(second.as_ref()).cloned(),
            },
        })
    })
}

/// Without the voice activity model the whole recording counts as speech.
fn speech_ranges(
    models: &Arc<ModelCache>,
    dir: &Path,
    input: &[f32],
) -> Result<Vec<Range<usize>>, String> {
    let (Some(entry), Some(path)) = (
        catalog::helper(Role::Vad),
        catalog::installed_helper(dir, Role::Vad),
    ) else {
        eprintln!("warpforge: dictation vad=missing, decoding the whole recording");
        let whole = 0..input.len();
        return Ok(vec![whole]);
    };
    vad::speech_ranges(&*models.helper(&entry.id, &path)?, input)
}

fn spoken_language(
    models: &Arc<ModelCache>,
    dir: &Path,
    input: &[f32],
    ranges: &[Range<usize>],
    options: &Recognition,
) -> Option<String> {
    let languages = match language::Request::new(&options.language, &options.languages) {
        language::Request::Fixed(code) => return Some(code),
        language::Request::Detect(languages) => languages,
    };
    let (Some(entry), Some(path)) = (
        catalog::helper(Role::Langid),
        catalog::installed_helper(dir, Role::Langid),
    ) else {
        eprintln!("warpforge: dictation langid=missing, model detects the language");
        return None;
    };
    let head = vad::speech_head(input, ranges, language::PROBE_SAMPLES);
    let detected = models
        .helper(&entry.id, &path)
        .and_then(|model| language::detect(&model, &head, &languages));
    match detected {
        Ok(Some(detection)) => {
            eprintln!(
                "warpforge: dictation langid={} p={:.3} allowed_mass={:.3} langid_ms={}",
                detection.code,
                detection.probability,
                detection.allowed_mass,
                detection.elapsed_ms
            );
            Some(detection.code)
        }
        Ok(None) => {
            eprintln!("warpforge: dictation langid=skipped, too little speech");
            None
        }
        Err(error) => {
            eprintln!("warpforge: dictation langid failed: {error}");
            None
        }
    }
}
