use std::ops::Range;

use super::audio::{rms, WHISPER_RATE};

const FRAME: usize = (WHISPER_RATE / 50) as usize;
const MIN_VOICED_FRAMES: usize = 4;
const PAUSE_FRAMES: usize = 20;
const PADDING_FRAMES: usize = 6;
const WINDOW: usize = 25 * WHISPER_RATE as usize;
const PROBE_GAP: usize = WHISPER_RATE as usize / 3;
const LONG_GAP: usize = 2 * WHISPER_RATE as usize;

pub struct Window {
    pub range: Range<usize>,
    pub pause: Option<Range<usize>>,
}

pub fn windows(ranges: &[Range<usize>]) -> Vec<Window> {
    let mut windows = Vec::new();
    let Some(first) = ranges.first() else {
        return windows;
    };
    let mut start = first.start;
    let mut remaining = ranges;
    while let Some(last) = remaining.last() {
        let limit = start + WINDOW;
        let stops = remaining.partition_point(|range| range.start < limit);
        let gaps = remaining[..stops]
            .windows(2)
            .map(|pair| pair[0].end..pair[1].start);
        let end = if let Some(gap) = gaps.clone().find(|gap| gap.len() >= LONG_GAP) {
            gap.start
        } else if last.end <= limit {
            last.end
        } else {
            gaps.clone()
                .filter(|gap| gap.start >= start + WINDOW / 2)
                .max_by_key(Range::len)
                .map_or(limit.min(remaining[stops - 1].end), |gap| gap.start)
        };
        let pause = gaps
            .filter(|gap| gap.end < end && gap.len() >= PROBE_GAP)
            .max_by_key(Range::len);
        windows.push(Window {
            range: start..end,
            pause,
        });
        remaining = &remaining[remaining.partition_point(|range| range.end <= end)..];
        if let Some(next) = remaining.first() {
            start = next.start.max(end);
        }
    }
    windows
}

const SPEECH_RMS: f32 = 0.01;

pub fn speech_ranges(samples: &[f32]) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    let mut start = 0;
    let mut last = 0;
    let mut voiced = 0;
    for (i, frame) in samples.chunks(FRAME).enumerate() {
        if voiced > 0 && i - last >= PAUSE_FRAMES {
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
    fn a_minute_with_short_pauses_needs_only_three_windows() {
        let mut audio = vec![0.0; 60 * 50 * FRAME];
        for second in (0..60).step_by(4) {
            let start = second * 50 * FRAME;
            audio[start..start + (4 * 50 - 24) * FRAME].fill(0.1);
        }
        let windows = windows(&speech_ranges(&audio));
        assert_eq!(windows.len(), 3);
        assert!(windows
            .iter()
            .all(|window| window.range.len() <= WINDOW && window.pause.is_none()));
    }

    #[test]
    fn long_speech_is_split_without_duplicating_audio() {
        let audio = vec![0.1; WINDOW + 10 * FRAME];
        assert_eq!(
            windows(&speech_ranges(&audio))
                .into_iter()
                .map(|window| window.range)
                .collect::<Vec<_>>(),
            vec![0..WINDOW, WINDOW..audio.len()]
        );
    }
}
