/// Sample rate whisper expects.
pub const WHISPER_RATE: u32 = 16_000;

pub struct Resampler {
    rate: u32,
    filled: u32,
    sum: f32,
}

impl Resampler {
    pub fn new(rate: u32) -> Self {
        Self {
            rate: rate.max(1),
            filled: 0,
            sum: 0.0,
        }
    }

    pub fn push(&mut self, sample: f32, mut emit: impl FnMut(f32)) {
        // Average each output interval, weighting input frames that span its boundary.
        let mut remaining = WHISPER_RATE;
        while remaining > 0 {
            let weight = remaining.min(self.rate - self.filled);
            self.sum += sample * weight as f32;
            self.filled += weight;
            remaining -= weight;
            if self.filled == self.rate {
                emit(self.sum / self.rate as f32);
                self.filled = 0;
                self.sum = 0.0;
            }
        }
    }
}

#[cfg(test)]
pub fn to_whisper_input(interleaved: &[f32], channels: u16, rate: u32) -> Vec<f32> {
    let mut output = Vec::new();
    let mut resampler = Resampler::new(rate);
    let channels = usize::from(channels);
    for frame in interleaved.chunks_exact(channels) {
        resampler.push(frame.iter().sum::<f32>() / channels as f32, |sample| {
            output.push(sample)
        });
    }
    output
}

/// Root-mean-square level of a buffer.
/// @param samples audio samples
/// @returns RMS in 0.0..=1.0 for normalized input, 0.0 when empty
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

const FRAME: usize = (WHISPER_RATE / 50) as usize;
const SPEECH_RMS: f32 = 0.01;

/// Whether any 20 ms frame is loud enough to hold speech. Whisper invents
/// sentences for silent input, so silent recordings are never transcribed.
/// @param samples 16 kHz mono samples
/// @returns true when at least one frame crosses the speech threshold
pub fn has_speech(samples: &[f32]) -> bool {
    samples.chunks(FRAME).any(|frame| rms(frame) >= SPEECH_RMS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(rate: u32, freq: f32, seconds: f32, amp: f32) -> Vec<f32> {
        let n = (rate as f32 * seconds) as usize;
        (0..n)
            .map(|i| amp * (2.0 * std::f32::consts::PI * freq * i as f32 / rate as f32).sin())
            .collect()
    }

    #[test]
    fn resample_keeps_duration() {
        for rate in [8_000, 22_050, 44_100, 48_000, 96_000] {
            let input = vec![0.0; rate as usize];
            let out = to_whisper_input(&input, 1, rate);
            assert!(
                (out.len() as i64 - 16_000).abs() <= 1,
                "{rate}: {}",
                out.len()
            );
        }
    }

    #[test]
    fn resample_identity_at_target_rate() {
        let input = vec![0.1, 0.2, 0.3];
        for (sample, expected) in to_whisper_input(&input, 1, WHISPER_RATE).iter().zip(input) {
            assert!((sample - expected).abs() < f32::EPSILON);
        }
    }

    #[test]
    fn resample_preserves_tone_level() {
        let tone = sine(48_000, 440.0, 1.0, 0.5);
        let out = to_whisper_input(&tone, 1, 48_000);
        let expected = 0.5 / std::f32::consts::SQRT_2;
        assert!((rms(&out) - expected).abs() < 0.02, "rms {}", rms(&out));
    }

    #[test]
    fn streaming_resample_weights_frames_at_chunk_boundaries() {
        let mut resampler = Resampler::new(24_000);
        let mut output = Vec::new();
        resampler.push(0.0, |sample| output.push(sample));
        resampler.push(1.0, |sample| output.push(sample));
        resampler.push(0.0, |sample| output.push(sample));
        assert_eq!(output, [1.0 / 3.0, 1.0 / 3.0]);
    }

    #[test]
    fn whisper_input_from_stereo_48k() {
        let stereo: Vec<f32> = sine(48_000, 220.0, 0.5, 0.3)
            .into_iter()
            .flat_map(|s| [s, s])
            .collect();
        let out = to_whisper_input(&stereo, 2, 48_000);
        assert!((out.len() as i64 - 8_000).abs() <= 1);
    }
}
