use std::ops::Range;

use super::audio::{rms, WHISPER_RATE};

const FRAME: usize = (WHISPER_RATE / 50) as usize;
const MIN_VOICED_FRAMES: usize = 4;
const PAUSE_FRAMES: usize = 20;
const PADDING_FRAMES: usize = 6;
const MAX_FRAMES: usize = 1_000;
const SPEECH_RMS: f32 = 0.01;

pub fn speech_ranges(samples: &[f32]) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    let mut start = 0;
    let mut last = 0;
    let mut voiced = 0;
    for (i, frame) in samples.chunks(FRAME).enumerate() {
        if voiced > 0 && (i - last >= PAUSE_FRAMES || i - start >= MAX_FRAMES) {
            if voiced >= MIN_VOICED_FRAMES {
                ranges.push(padded(start, last, samples.len()));
            }
            voiced = 0;
        }
        if rms(frame) >= SPEECH_RMS {
            if voiced == 0 {
                start = i;
            }
            last = i;
            voiced += 1;
        }
    }
    if voiced >= MIN_VOICED_FRAMES {
        ranges.push(padded(start, last, samples.len()));
    }
    for i in 1..ranges.len() {
        let (before, after) = ranges.split_at_mut(i);
        let left = &mut before[i - 1];
        let right = &mut after[0];
        if left.end > right.start {
            let boundary = (left.end + right.start) / 2;
            left.end = boundary;
            right.start = boundary;
        }
    }
    ranges
}

fn padded(start: usize, last: usize, len: usize) -> Range<usize> {
    start.saturating_sub(PADDING_FRAMES) * FRAME..((last + 1 + PADDING_FRAMES) * FRAME).min(len)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_silence_and_clicks_and_splits_pauses() {
        let mut audio = vec![0.001; 200 * FRAME];
        audio[FRAME..2 * FRAME].fill(0.1);
        assert!(speech_ranges(&audio).is_empty());
        audio[FRAME..2 * FRAME].fill(0.001);
        audio[20 * FRAME..30 * FRAME].fill(0.1);
        audio[70 * FRAME..90 * FRAME].fill(0.1);
        assert_eq!(
            speech_ranges(&audio),
            vec![14 * FRAME..36 * FRAME, 64 * FRAME..96 * FRAME]
        );
    }

    #[test]
    fn long_speech_is_split_without_duplicating_audio() {
        let audio = vec![0.1; (MAX_FRAMES + 100) * FRAME];
        assert_eq!(
            speech_ranges(&audio),
            vec![0..MAX_FRAMES * FRAME, MAX_FRAMES * FRAME..audio.len()]
        );
    }
}
