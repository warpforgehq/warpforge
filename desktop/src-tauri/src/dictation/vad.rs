use std::ops::Range;

use transcribe_cpp::{Model, VadOptions};

use super::audio::WHISPER_RATE;

const LEAD: usize = WHISPER_RATE as usize * 3 / 20;
/// Kept after the last speech so a fading final word is not clipped.
const TAIL: usize = WHISPER_RATE as usize * 3 / 10;

fn options() -> VadOptions {
    VadOptions {
        min_speech_ms: 120,
        min_silence_ms: 200,
        speech_pad_ms: 60,
        ..VadOptions::default()
    }
}

/// Speech ranges found by Silero VAD.
/// @param model the loaded voice activity model
/// @param samples 16 kHz mono audio
/// @returns speech ranges in sample offsets, in order; empty for silence
pub fn speech_ranges(model: &Model, samples: &[f32]) -> Result<Vec<Range<usize>>, String> {
    let result = model
        .vad_session()
        .and_then(|mut session| session.run(samples, &options()))
        .map_err(|e| format!("Voice activity detection failed: {e}"))?;
    Ok(result
        .segments
        .iter()
        .map(|segment| {
            let clamp = |sample: i64| (sample.max(0) as usize).min(samples.len());
            clamp(segment.start_sample)..clamp(segment.end_sample)
        })
        .filter(|range| !range.is_empty())
        .collect())
}

/// The audio to decode: from just before the first speech to a short tail
/// after the last.
/// @param ranges speech ranges, in order
/// @param len recording length in samples
/// @returns the span, or `None` when nothing was said
pub fn span(ranges: &[Range<usize>], len: usize) -> Option<Range<usize>> {
    let (first, last) = (ranges.first()?, ranges.last()?);
    Some(first.start.saturating_sub(LEAD)..(last.end + TAIL).min(len))
}

/// The first `limit` samples of speech, joined, for language ID.
/// @param samples the recording
/// @param ranges speech ranges, in order
/// @param limit how much speech to take
/// @returns at most `limit` samples of speech
pub fn speech_head(samples: &[f32], ranges: &[Range<usize>], limit: usize) -> Vec<f32> {
    let mut head = Vec::with_capacity(limit);
    for range in ranges {
        let take = range.len().min(limit - head.len());
        head.extend_from_slice(&samples[range.start..range.start + take]);
        if head.len() == limit {
            break;
        }
    }
    head
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn span_pads_the_first_and_last_speech_within_the_recording() {
        assert_eq!(span(&[], 100), None);
        assert_eq!(
            span(&[LEAD + 10..LEAD + 20, 50_000..60_000], 70_000),
            Some(10..60_000 + TAIL)
        );
        assert_eq!(span(std::slice::from_ref(&(5..60_000)), 60_100), Some(0..60_100));
    }

    #[test]
    fn speech_head_joins_ranges_up_to_the_limit() {
        let samples: Vec<f32> = (0..20).map(|i| i as f32).collect();
        assert_eq!(speech_head(&samples, &[2..4, 10..15], 4), [2.0, 3.0, 10.0, 11.0]);
        assert_eq!(speech_head(&samples, std::slice::from_ref(&(2..4)), 10), [2.0, 3.0]);
    }
}
