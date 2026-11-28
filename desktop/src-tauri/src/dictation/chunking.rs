use std::ops::Range;

use super::audio::WHISPER_RATE;

const RATE: usize = WHISPER_RATE as usize;
const TARGET_SECONDS: f64 = 30.0;
/// Audio up to this long is decoded in one run; longer audio is cut at pauses.
pub const MAX_CHUNK_SAMPLES: usize = 40 * RATE;
const MIN_CHUNK_SAMPLES: usize = 5 * RATE;

#[derive(Debug, Clone, Copy, PartialEq)]
struct Candidate {
    cut: usize,
    gap_seconds: f64,
}

fn candidates(ranges: &[Range<usize>]) -> Vec<Candidate> {
    ranges
        .windows(2)
        .filter(|pair| pair[1].start > pair[0].end)
        .map(|pair| Candidate {
            cut: (pair[0].end + pair[1].start) / 2,
            gap_seconds: (pair[1].start - pair[0].end) as f64 / RATE as f64,
        })
        .collect()
}

/// Greedy, left to right: each cut is the best pause 5-40 s after the previous
/// one, preferring long pauses near 30 s that leave at least 5 s after them.
/// Without a pause it is a hard cut at 40 s, or halfway when that would leave
/// under 5 s.
fn plan_cuts(candidates: &[Candidate], from: usize, end: usize) -> Vec<usize> {
    let mut cuts = Vec::new();
    let mut start = from;
    let mut first = 0;
    while end - start > MAX_CHUNK_SAMPLES {
        while first < candidates.len() && candidates[first].cut < start + MIN_CHUNK_SAMPLES {
            first += 1;
        }
        let mut best: Option<(usize, f64)> = None;
        let mut fallback: Option<(usize, f64)> = None;
        for candidate in candidates[first..]
            .iter()
            .take_while(|candidate| candidate.cut <= start + MAX_CHUNK_SAMPLES)
        {
            let position = (candidate.cut - start) as f64 / RATE as f64;
            let off_target = if position > TARGET_SECONDS {
                0.1 * (position - TARGET_SECONDS)
            } else {
                0.05 * (TARGET_SECONDS - position)
            };
            let score = candidate.gap_seconds.min(1.0) - off_target;
            if end.saturating_sub(candidate.cut) >= MIN_CHUNK_SAMPLES
                && best.is_none_or(|(_, best)| score > best)
            {
                best = Some((candidate.cut, score));
            }
            if fallback.is_none_or(|(_, fallback)| score > fallback) {
                fallback = Some((candidate.cut, score));
            }
        }
        let hard_cut = if end - start < MAX_CHUNK_SAMPLES + MIN_CHUNK_SAMPLES {
            start + (end - start) / 2
        } else {
            start + MAX_CHUNK_SAMPLES
        };
        start = best.or(fallback).map_or(hard_cut, |(cut, _)| cut);
        cuts.push(start);
    }
    cuts
}

/// Split the decoded span into chunks cut in the middle of pauses.
/// @param ranges speech ranges inside `span`, in order
/// @param span the audio to decode
/// @returns consecutive chunks covering `span`; one chunk when it is 40 s or less
pub fn chunks(ranges: &[Range<usize>], span: Range<usize>) -> Vec<Range<usize>> {
    let mut start = span.start;
    let mut chunks = Vec::new();
    for cut in plan_cuts(&candidates(ranges), span.start, span.end) {
        chunks.push(start..cut);
        start = cut;
    }
    chunks.push(start..span.end);
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seconds(s: f64) -> usize {
        (s * RATE as f64) as usize
    }

    #[test]
    fn short_audio_is_one_chunk() {
        let span = 0..MAX_CHUNK_SAMPLES;
        assert_eq!(chunks(&[0..10, 20..MAX_CHUNK_SAMPLES], span.clone()), [span]);
    }

    #[test]
    fn a_minute_with_pauses_is_cut_near_thirty_seconds() {
        let ranges: Vec<_> = (0..15)
            .map(|i| seconds(i as f64 * 4.0)..seconds(i as f64 * 4.0 + 3.5))
            .collect();
        let span = 0..ranges.last().unwrap().end;
        let chunks = chunks(&ranges, span.clone());
        assert_eq!(chunks.len(), 2);
        let cut = chunks[0].end;
        assert!((seconds(26.0)..=seconds(34.0)).contains(&cut), "{cut}");
        assert_eq!(chunks[0].start, span.start);
        assert_eq!(chunks[1], cut..span.end);
    }

    #[test]
    fn continuous_speech_gets_hard_cuts_without_a_short_rest() {
        let span = 0..seconds(100.0);
        let cuts: Vec<_> = chunks(std::slice::from_ref(&span), span.clone())
            .iter()
            .map(|c| c.len())
            .collect();
        assert_eq!(cuts, [seconds(40.0), seconds(40.0), seconds(20.0)]);
        let span = 0..seconds(42.0);
        assert_eq!(
            chunks(std::slice::from_ref(&span.clone()), span),
            [0..seconds(21.0), seconds(21.0)..seconds(42.0)]
        );
    }

    #[test]
    fn chunks_start_at_the_span_offset() {
        let span = seconds(2.0)..seconds(47.0);
        let ranges = [seconds(2.0)..seconds(30.0), seconds(31.0)..seconds(47.0)];
        let chunks = chunks(&ranges, span.clone());
        assert_eq!(chunks.first().unwrap().start, span.start);
        assert_eq!(chunks.last().unwrap().end, span.end);
        assert_eq!(chunks[0].end, seconds(30.5));
    }
}
