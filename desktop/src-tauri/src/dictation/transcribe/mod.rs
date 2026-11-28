use std::ops::Range;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperError, WhisperState, WhisperToken,
};

use super::{
    audio::WHISPER_RATE, diagnostics::Diagnostics, model::RecognitionError, transcript, vad,
};

const MIN_SWITCH_SAMPLES: usize = WHISPER_RATE as usize * 3 / 2;
const SWITCH_MARGIN: f32 = 0.2;
const DEFAULT_LANGUAGES: &[&str] = &["uk", "ru", "en"];
const CYRILLIC_PROBE_SAMPLES: usize = WHISPER_RATE as usize * 5;

pub fn transcribe(
    context: &WhisperContext,
    samples: &[f32],
    ranges: &[Range<usize>],
    language: &str,
    languages: &[String],
    prompt: &str,
    diagnostics: &mut Diagnostics<'_>,
) -> Result<String, RecognitionError> {
    let cancel = diagnostics.cancel;
    let mut text = String::new();
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get().min(8));
    if ranges.is_empty() || cancel.load(Ordering::Relaxed) {
        return Ok(text);
    }
    let mut state = context
        .create_state()
        .map_err(|e| RecognitionError::Backend(format!("Could not start transcription: {e:?}")))?;
    let language = if language_id(language).is_some() {
        language
    } else {
        "auto"
    };
    let prompt = prompt.replace('\0', "");
    // Every Whisper token consumes at least one byte. This buffer avoids the
    // short-buffer error in the 0.14 tokenizer binding before capping the prompt.
    let tokens = optional_prompt(context.tokenize(&prompt, prompt.len()));
    let prompt = prompt_tail(&tokens, context.n_text_ctx() as usize);
    let windows = vad::windows(ranges);
    let languages = if language == "auto" {
        lock_cyrillic(&mut state, samples, &windows, languages, threads)?
    } else {
        languages.to_vec()
    };
    let languages = languages.as_slice();
    let mut previous = None;
    for window in windows {
        eprintln!(
            "warpforge: dictation window samples={}..{}",
            window.range.start, window.range.end
        );
        if cancel.load(Ordering::Relaxed) {
            return Ok(String::new());
        }
        let mut segments = vec![(window.range.clone(), language)];
        if language == "auto" {
            let pause = window.pause.filter(|gap| {
                gap.start - window.range.start >= MIN_SWITCH_SAMPLES
                    && window.range.end - gap.end >= MIN_SWITCH_SAMPLES
            });
            let initial_end = pause.as_ref().map_or(window.range.end, |gap| gap.start);
            let initial = detect_language(
                &mut state,
                &samples[window.range.start..initial_end],
                languages,
                threads,
                previous,
            )?;
            segments[0].1 = initial;
            previous = Some(initial);
            if let Some(gap) = pause.filter(|_| !cancel.load(Ordering::Relaxed)) {
                let next = detect_language(
                    &mut state,
                    &samples[gap.end..window.range.end],
                    languages,
                    threads,
                    previous,
                )?;
                if next != initial {
                    segments[0].0.end = gap.start;
                    segments.push((gap.end..window.range.end, next));
                    previous = Some(next);
                }
            }
        }
        for (range, language) in segments {
            if cancel.load(Ordering::Relaxed) {
                return Ok(String::new());
            }
            let decoded = decode_segment(
                state,
                &samples[range],
                language,
                prompt,
                threads,
                diagnostics,
                &mut text,
            );
            if cancel.load(Ordering::Relaxed) {
                return Ok(String::new());
            }
            state = decoded?;
        }
    }
    if cancel.load(Ordering::Relaxed) {
        return Ok(String::new());
    }
    Ok(text)
}

fn optional_prompt(result: Result<Vec<WhisperToken>, WhisperError>) -> Vec<WhisperToken> {
    result.unwrap_or_else(|error| {
        eprintln!(
            "warpforge: dictation prompt tokenization failed, continuing without a prompt: {error}"
        );
        Vec::new()
    })
}

fn prompt_tail(tokens: &[WhisperToken], text_context: usize) -> &[WhisperToken] {
    let budget = (text_context / 2).saturating_sub(1);
    &tokens[tokens.len().saturating_sub(budget)..]
}

fn decode_segment(
    mut state: WhisperState,
    audio: &[f32],
    language: &str,
    prompt: &[WhisperToken],
    threads: usize,
    diagnostics: &mut Diagnostics<'_>,
    text: &mut String,
) -> Result<WhisperState, RecognitionError> {
    let cancel = diagnostics.cancel;
    let mut padded = Vec::new();
    let min_len = WHISPER_RATE as usize * 11 / 10;
    let audio = if audio.len() < min_len {
        padded.extend_from_slice(audio);
        padded.resize(min_len, 0.0);
        &padded
    } else {
        audio
    };
    let mut params = FullParams::new(SamplingStrategy::BeamSearch {
        beam_size: 5,
        patience: -1.0,
    });
    params.set_language(Some(language));
    params.set_translate(false);
    params.set_n_threads(threads as i32);
    params.set_no_context(true);
    params.set_suppress_blank(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    if !prompt.is_empty() {
        params.set_tokens(prompt);
    }
    diagnostics.audio(audio);
    let started = Instant::now();
    let decoded = decode(&mut state, params, audio, cancel);
    diagnostics.decoded(started, audio.len(), language);
    if let Err(error) = decoded {
        if matches!(error, WhisperError::GenericError(-7)) {
            // whisper.cpp frees the state itself on decoder cache allocation failure.
            std::mem::forget(state);
        }
        return Err(backend_error(
            error,
            matches!(
                error,
                WhisperError::GenericError(-9..=-6)
                    | WhisperError::FailedToEncode
                    | WhisperError::FailedToDecode
            ),
        ));
    }
    if cancel.load(Ordering::Relaxed) {
        return Ok(state);
    }
    let count = state.full_n_segments().map_err(decode_error)?;
    for i in 0..count {
        let raw = state.full_get_segment_text_lossy(i).map_err(decode_error)?;
        if let Some(segment) = transcript::speech_text(&raw) {
            transcript::append(text, &segment);
        }
    }
    Ok(state)
}

fn detect_language(
    state: &mut WhisperState,
    audio: &[f32],
    languages: &[String],
    threads: usize,
    previous: Option<&'static str>,
) -> Result<&'static str, RecognitionError> {
    if let Some(previous) = previous.filter(|_| audio.len() < MIN_SWITCH_SAMPLES) {
        eprintln!("warpforge: dictation language={previous} probability=reused_short_window");
        return Ok(previous);
    }
    let probabilities = language_probabilities(state, audio, threads)?;
    let selected = select_language(
        languages.iter().map(String::as_str),
        &probabilities,
        previous,
        audio.len(),
    );
    let probability = language_id(selected).map_or(0.0, |id| probabilities[id as usize]);
    eprintln!(
        "warpforge: dictation language={selected} probability={probability:.4} probe_samples={}",
        audio.len()
    );
    Ok(selected)
}

fn language_probabilities(
    state: &mut WhisperState,
    audio: &[f32],
    threads: usize,
) -> Result<Vec<f32>, RecognitionError> {
    state.pcm_to_mel(audio, threads).map_err(decode_error)?;
    let (_, probabilities) = state.lang_detect(0, threads).map_err(|error| {
        backend_error(error, matches!(error, WhisperError::GenericError(-7 | -6)))
    })?;
    Ok(probabilities)
}

/// Whisper confuses Ukrainian and Russian, so one dictation settles on one of them
/// and per-window switching only moves between that language and the others.
fn lock_cyrillic(
    state: &mut WhisperState,
    samples: &[f32],
    windows: &[vad::Window],
    languages: &[String],
    threads: usize,
) -> Result<Vec<String>, RecognitionError> {
    let probe = cyrillic_probe(windows.iter().map(|window| window.range.len()));
    let (Some(probe), true) = (probe, both_cyrillic(languages)) else {
        return Ok(languages.to_vec());
    };
    let probabilities =
        language_probabilities(state, &samples[windows[probe].range.clone()], threads)?;
    let Some(chosen) = cyrillic_choice(languages, &probabilities) else {
        return Ok(languages.to_vec());
    };
    eprintln!("warpforge: dictation cyrillic language={chosen} probe_window={probe}");
    Ok(without_other_cyrillic(languages, chosen))
}

fn cyrillic_probe(lengths: impl Iterator<Item = usize>) -> Option<usize> {
    let mut longest: Option<(usize, usize)> = None;
    for (index, length) in lengths.enumerate() {
        if length >= CYRILLIC_PROBE_SAMPLES {
            return Some(index);
        }
        if longest.is_none_or(|(_, best)| length > best) {
            longest = Some((index, length));
        }
    }
    longest.map(|(index, _)| index)
}

fn is_cyrillic(code: &str) -> bool {
    matches!(whisper_rs::get_lang_str(language_id(code).unwrap_or(-1)), Some("uk" | "ru"))
}

fn both_cyrillic(languages: &[String]) -> bool {
    ["uk", "ru"]
        .iter()
        .all(|code| languages.iter().any(|l| language_id(l) == language_id(code)))
}

fn cyrillic_choice(languages: &[String], probabilities: &[f32]) -> Option<&'static str> {
    if !both_cyrillic(languages) {
        return None;
    }
    let cyrillic = languages.iter().map(String::as_str).filter(|l| is_cyrillic(l));
    best_language(cyrillic, probabilities).map(|(code, _)| code)
}

fn without_other_cyrillic(languages: &[String], chosen: &str) -> Vec<String> {
    let chosen = language_id(chosen);
    languages
        .iter()
        .filter(|l| !is_cyrillic(l) || language_id(l) == chosen)
        .cloned()
        .collect()
}

fn select_language<'a>(
    languages: impl Iterator<Item = &'a str>,
    probabilities: &[f32],
    previous: Option<&'static str>,
    samples: usize,
) -> &'static str {
    let (best, score) = best_language(languages, probabilities)
        .or_else(|| best_language(DEFAULT_LANGUAGES.iter().copied(), probabilities))
        .unwrap_or(("en", 0.0));
    if let Some(previous) = previous {
        let prior = language_id(previous)
            .and_then(|id| probabilities.get(id as usize))
            .copied()
            .unwrap_or_default();
        if samples < MIN_SWITCH_SAMPLES || score - prior < SWITCH_MARGIN {
            return previous;
        }
    }
    best
}

fn language_id(code: &str) -> Option<i32> {
    if matches!(code, "auto" | "") || code.contains('\0') {
        return None;
    }
    whisper_rs::get_lang_id(code)
}

fn best_language<'a>(
    languages: impl Iterator<Item = &'a str>,
    probabilities: &[f32],
) -> Option<(&'static str, f32)> {
    languages
        .filter_map(language_id)
        .filter_map(|id| {
            Some((
                whisper_rs::get_lang_str(id)?,
                *probabilities.get(id as usize)?,
            ))
        })
        .filter(|(_, probability)| probability.is_finite())
        .min_by(|a, b| b.1.total_cmp(&a.1))
}

fn decode(
    state: &mut WhisperState,
    mut params: FullParams<'_, '_>,
    audio: &[f32],
    cancel: &AtomicBool,
) -> Result<(), WhisperError> {
    // The flag outlives the synchronous FFI call and is safe to read from any worker.
    unsafe {
        params.set_abort_callback(Some(abort));
        params.set_abort_callback_user_data(std::ptr::from_ref(cancel).cast_mut().cast());
    }
    state.full(params, audio).map(drop)
}

unsafe extern "C" fn abort(data: *mut std::ffi::c_void) -> bool {
    unsafe { &*data.cast::<AtomicBool>() }.load(Ordering::Relaxed)
}

fn decode_error(error: WhisperError) -> RecognitionError {
    backend_error(error, false)
}

fn backend_error(error: WhisperError, backend: bool) -> RecognitionError {
    let message = format!("Transcription failed: {error:?}");
    if backend {
        RecognitionError::Backend(message)
    } else {
        RecognitionError::Other(message)
    }
}

#[cfg(test)]
mod tests;
