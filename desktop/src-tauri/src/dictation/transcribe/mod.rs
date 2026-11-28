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
    let mut previous = None;
    for window in vad::windows(ranges) {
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
    state.pcm_to_mel(audio, threads).map_err(decode_error)?;
    let (_, probabilities) = state.lang_detect(0, threads).map_err(|error| {
        backend_error(error, matches!(error, WhisperError::GenericError(-7 | -6)))
    })?;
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
mod tests {
    use super::*;

    #[test]
    fn selects_highest_probability_in_allowed_set() {
        let mut probabilities = vec![0.0; whisper_rs::get_lang_max_id() as usize + 1];
        for (code, probability) in [("en", 0.2), ("uk", 0.3), ("fr", 0.5)] {
            probabilities[whisper_rs::get_lang_id(code).unwrap() as usize] = probability;
        }
        assert_eq!(
            best_language(["en", "ru", "uk"].into_iter(), &probabilities),
            Some(("uk", 0.3))
        );
        assert_eq!(
            best_language(["en", "ru"].into_iter(), &probabilities),
            Some(("en", 0.2))
        );
        assert_eq!(best_language(["invalid"].into_iter(), &probabilities), None);
    }

    #[test]
    fn language_switch_needs_duration_and_margin_and_ties_follow_selection() {
        let mut scores = vec![0.0; whisper_rs::get_lang_max_id() as usize + 1];
        let uk = language_id("uk").unwrap() as usize;
        let ru = language_id("ru").unwrap() as usize;
        scores[uk] = 0.4;
        scores[ru] = 0.4;
        let allowed = ["uk", "ru"];
        let duration = MIN_SWITCH_SAMPLES;
        assert_eq!(
            select_language(allowed.into_iter(), &scores, None, duration),
            "uk"
        );
        assert_eq!(
            select_language(allowed.into_iter().rev(), &scores, None, duration),
            "ru"
        );
        scores[ru] = 0.55;
        assert_eq!(
            select_language(allowed.into_iter(), &scores, Some("uk"), duration),
            "uk"
        );
        scores[ru] = 0.7;
        assert_eq!(
            select_language(allowed.into_iter(), &scores, Some("uk"), duration - 1),
            "uk"
        );
        assert_eq!(
            select_language(allowed.into_iter(), &scores, Some("uk"), duration),
            "ru"
        );
    }

    #[test]
    fn failed_prompt_tokenization_leaves_decoding_unprompted() {
        let prompt = optional_prompt(Err(WhisperError::InvalidText));
        assert!(prompt_tail(&prompt, 448).is_empty());
        assert_eq!(optional_prompt(Ok(vec![1, 2, 3])), [1, 2, 3]);
    }

    #[test]
    fn prompt_token_budget_keeps_the_project_tail() {
        let tokens: Vec<_> = (0..300).collect();
        let capped = prompt_tail(&tokens, 448);
        assert_eq!(capped, &tokens[77..]);
        assert_eq!(prompt_tail(&tokens[..3], 448), &tokens[..3]);
    }

    #[test]
    fn abort_callback_reads_live_flag() {
        let flag = AtomicBool::new(false);
        let data = std::ptr::from_ref(&flag).cast_mut().cast();
        assert!(!unsafe { abort(data) });
        flag.store(true, Ordering::Relaxed);
        assert!(unsafe { abort(data) });
    }
}
