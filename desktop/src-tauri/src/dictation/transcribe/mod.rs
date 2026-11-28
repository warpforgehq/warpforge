pub mod language;

use std::ops::Range;
use std::time::Instant;

use transcribe_cpp::{Error, Model, RunOptions};

use super::{
    audio::WHISPER_RATE,
    diagnostics::Diagnostics,
    model::RecognitionError,
    transcript,
    vocabulary::{Delivery, Vocabulary},
};

const MIN_CHUNK_SAMPLES: usize = WHISPER_RATE as usize * 11 / 10;

fn engine_error(context: &'static str) -> impl Fn(Error) -> RecognitionError {
    move |error| RecognitionError::from_engine(context, &error)
}

/// Transcribe `chunks` of `samples` with one run per chunk.
/// @param model the speech model
/// @param samples the whole recording
/// @param chunks consecutive ranges to decode
/// @param language chosen or detected language; `None` lets the model detect
/// @param vocabulary terms and aliases
/// @param diagnostics cancel token, saved audio and timing log
/// @returns the joined transcript; empty when cancelled
pub fn transcribe(
    model: &Model,
    samples: &[f32],
    chunks: &[Range<usize>],
    language: Option<&str>,
    vocabulary: &Vocabulary,
    diagnostics: &mut Diagnostics<'_>,
) -> Result<String, RecognitionError> {
    let cancel = diagnostics.cancel;
    let mut text = String::new();
    if chunks.is_empty() || cancel.is_cancelled() {
        return Ok(text);
    }
    let capabilities = model
        .capabilities()
        .map_err(engine_error("Could not read the speech model"))?;
    let delivery = Delivery::for_model(model);
    let mut options = RunOptions {
        language: language::for_model(language, &capabilities.languages),
        ..RunOptions::default()
    };
    vocabulary.apply(delivery, &mut options);
    let mut session = model
        .session()
        .map_err(engine_error("Could not start transcription"))?;
    session.set_cancel_token(cancel);
    diagnostics.engine(&model.backend(), options.language.as_deref(), delivery);
    for chunk in chunks {
        if cancel.is_cancelled() {
            return Ok(String::new());
        }
        let mut audio = samples[chunk.clone()].to_vec();
        if audio.len() < MIN_CHUNK_SAMPLES {
            audio.resize(MIN_CHUNK_SAMPLES, 0.0);
        }
        diagnostics.audio(&audio);
        let started = Instant::now();
        let result = session.run(&audio, &options);
        diagnostics.decoded(started, audio.len());
        let decoded = match result {
            Ok(transcript) => transcript.text,
            Err(Error::Aborted { .. }) => return Ok(String::new()),
            Err(
                Error::OutputTruncated { partial, .. } | Error::OutputRepetition { partial, .. },
            ) => {
                eprintln!("warpforge: dictation chunk stopped early; keeping its partial text");
                partial.map(|t| t.text).unwrap_or_default()
            }
            Err(error) => return Err(RecognitionError::from_engine("Transcription failed", &error)),
        };
        if vocabulary.echoed(delivery, &decoded) {
            eprintln!("warpforge: dictation chunk read back the vocabulary; dropped");
            continue;
        }
        if let Some(segment) = transcript::speech_text(&decoded) {
            transcript::append(&mut text, &segment);
        }
    }
    if cancel.is_cancelled() {
        return Ok(String::new());
    }
    Ok(text)
}
