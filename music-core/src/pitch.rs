use crate::{spectrum::Spectrum, Reading};

pub(crate) struct Detector {
    rate: f64,
    stride: usize,
    first: usize,
    last: usize,
    span: usize,
    recent: Vec<f32>,
    spectrum: Spectrum,
}

#[derive(Clone, Copy)]
struct Candidate {
    period: f64,
    error: f64,
}

struct Fit<'a> {
    samples: &'a [f32],
    width: usize,
    scale: f64,
}

impl Detector {
    pub(crate) fn new(rate: f64, len: usize) -> Self {
        let stride = (rate / 24_000.).round() as usize;
        let coarse = rate / stride as f64;
        let first = (coarse / 4500.).floor() as usize;
        let last = ((coarse / 26.).ceil() as usize).min(len / stride / 2 - 2);
        let span = ((coarse * 0.022).round() as usize).min(len / stride - last - 2);
        Self {
            rate,
            stride,
            first,
            last,
            span,
            recent: vec![0.; span + last + 2],
            spectrum: Spectrum::new(len),
        }
    }

    pub(crate) fn detect(&mut self, samples: &[f32], floor: f32, hybrid: bool) -> Reading {
        let mut power = 0.0;
        for (i, (out, chunk)) in self
            .recent
            .iter_mut()
            .zip(samples.rchunks_exact(self.stride))
            .enumerate()
        {
            *out = chunk.iter().sum::<f32>() / self.stride as f32;
            if i < self.span {
                power += (*out as f64).powi(2);
            }
        }
        let rms = (power / self.span as f64).sqrt() as f32;
        let silent = Reading {
            rms,
            ..Reading::default()
        };
        if rms < if hybrid { floor.max(1e-7) } else { 0.0001 } {
            return silent;
        }

        // Find the first credible CMNDF trough, not the deeper minimum an
        // octave below it. Every lag is measured over the same recent 22 ms.
        let (mut sum, mut prev, mut before) = (0., 1., 1.);
        let (mut best, mut min) = (self.first, f64::INFINITY);
        for lag in 1..=self.last + 1 {
            let diff = squared_distance(
                &self.recent[..self.span],
                &self.recent[lag..lag + self.span],
            );
            sum += diff;
            let next = if sum > 0. {
                diff * lag as f64 / sum
            } else {
                1.
            };
            if lag >= self.first && next < min {
                min = next;
                best = lag;
            }
            if lag > self.first && prev < 0.18 && next >= prev && before > prev {
                best = lag - 1;
                min = prev;
                break;
            }
            before = prev;
            prev = next;
        }
        if min > if hybrid { 0.32 } else { 0.225 } {
            return silent;
        }
        let width = ((self.rate * 0.022).round() as usize)
            .min(samples.len() - (self.last + 2) * self.stride);
        let fit = Fit {
            samples,
            width,
            scale: self.span as f64 / (2. * width as f64 * power),
        };
        let mut note = fit.refine((best * self.stride) as f64, self.stride);
        if note.error > 0.008 {
            let initial = note;
            // A dominant third harmonic may also put the first credible trough
            // at two thirds of a full cycle. Test that ratio as well.
            for (ratio, partial) in [(2.0, 2), (3.0, 3), (1.5, 3)] {
                let period = initial.period * ratio;
                if period > self.rate / 26. * 1.04 {
                    continue;
                }
                let lower = fit.refine_multiple(period, self.stride);
                if lower.error < initial.error * 0.42
                    && lower.period <= self.rate / 26.
                    && has_fundamental(samples, lower.period, partial)
                {
                    note = lower;
                    break;
                }
            }
        }
        if note.period < 60. {
            let cycles = (96. / note.period).round();
            note.period = fit.refine(note.period * cycles, self.stride).period / cycles;
        } else if note.period > width as f64 / 2. && note.error > 0.0001 {
            let corrected = fit.refine_bass(note.period);
            // Do not perturb an already stable estimate for a sub-0.1-cent
            // gain correction, where sample noise dominates interpolation.
            if (corrected - note.period).abs() > note.period * 0.000058 {
                note.period = corrected;
            }
        }
        let hz = self.rate / note.period;
        let mut confidence = 1. - note.error;
        if hybrid && confidence < 0.93 && self.spectrum.confirms(samples, self.rate, hz) {
            confidence += 0.06;
        }
        if !(26.0..=4500.0).contains(&hz) || confidence < if hybrid { 0.77 } else { 0.85 } {
            return silent;
        }
        Reading {
            hz: hz as f32,
            confidence: confidence as f32,
            rms,
            valid: 1,
            frames: 0,
        }
    }
}

// Independent lanes permit vectorization without enabling unsafe fast-math.
fn squared_distance(a: &[f32], b: &[f32]) -> f64 {
    let mut sums = [0f32; 4];
    let mut x = a.chunks_exact(4);
    let mut y = b.chunks_exact(4);
    for (u, v) in x.by_ref().zip(y.by_ref()) {
        for k in 0..4 {
            let d = u[k] - v[k];
            sums[k] += d * d;
        }
    }
    let mut result = sums.iter().sum::<f32>();
    for (u, v) in x.remainder().iter().zip(y.remainder()) {
        let d = u - v;
        result += d * d;
    }
    result as f64
}

impl Fit<'_> {
    // For a decaying bass tone, the previous cycle can be appreciably louder
    // than the current one. Normalized correlation removes that gain bias.
    fn refine_bass(&self, period: f64) -> f64 {
        let center = period.round() as usize;
        let step = (center / 128).max(1);
        let n = self.samples.len();
        if center + step + self.width > n {
            return period;
        }
        let corr = |lag: usize| {
            let (mut xx, mut xy, mut yy) = (0., 0., 0.);
            for i in n - self.width..n {
                let x = self.samples[i] as f64;
                let y = self.samples[i - lag] as f64;
                xx += x * x;
                xy += x * y;
                yy += y * y;
            }
            if xx * yy > 0. {
                xy / (xx * yy).sqrt()
            } else {
                0.
            }
        };
        let (left, mid, right) = (corr(center - step), corr(center), corr(center + step));
        let peak = 2. * mid - left - right;
        if peak > 0. && mid >= left && mid >= right {
            center as f64 + step as f64 * (right - left) / (2. * peak)
        } else {
            period
        }
    }

    // A short analysis window may cover less than a full bass cycle. The
    // nearest harmonic trough is then displaced by more than a couple of
    // samples. Bracket its true minimum before sub-sample interpolation.
    fn refine_multiple(&self, period: f64, stride: usize) -> Candidate {
        let mut center = period.round() as usize;
        let mut step = (period * 0.025).round() as usize;
        let max = self.samples.len() - self.width - 1;
        center = center.clamp(2, max);
        while step > stride {
            let left = center.saturating_sub(step).max(2);
            let right = (center + step).min(max);
            let (lo, mid, hi) = (self.error(left), self.error(center), self.error(right));
            if lo < mid && lo <= hi {
                center = left;
            } else if hi < mid {
                center = right;
            }
            step /= 2;
        }
        self.refine(center as f64, stride * 2)
    }

    fn error(&self, lag: usize) -> f64 {
        let end = self.samples.len();
        squared_distance(
            &self.samples[end - self.width..],
            &self.samples[end - self.width - lag..end - lag],
        ) * self.scale
    }

    fn refine(&self, period: f64, radius: usize) -> Candidate {
        let max = self.samples.len() - self.width - 1;
        let mut center = (period.round() as usize).clamp(2, max);
        let mut mid = self.error(center);
        for _ in 0..=radius {
            let (left, right) = (self.error(center - 1), self.error(center + 1));
            if left < mid && center > 2 {
                center -= 1;
                mid = left;
                continue;
            }
            if right < mid && center < max {
                center += 1;
                mid = right;
                continue;
            }
            let curve = left + right - 2. * mid;
            let offset = if curve > 0. {
                ((left - right) / (2. * curve)).clamp(-0.5, 0.5)
            } else {
                0.
            };
            return Candidate {
                period: center as f64 + offset,
                error: (mid - 0.25 * (left - right) * offset).max(0.),
            };
        }
        Candidate {
            period: center as f64,
            error: mid,
        }
    }
}

// A louder second/third partial can masquerade as the fundamental. Only
// switch to the longer period when real energy supports the lower note.
fn has_fundamental(samples: &[f32], period: f64, multiple: usize) -> bool {
    let cycles = (((samples.len() - 1) as f64 / period).floor() as usize).min(6);
    if cycles < 2 {
        return false;
    }
    let span = (period * cycles as f64).round() as usize;
    let data = &samples[samples.len() - span..];
    let partial = |harmonic: usize| {
        let coeff = 2. * (std::f64::consts::TAU * harmonic as f64 / period).cos();
        let (mut prev, mut prev2, mut power) = (0., 0., 0.);
        for (i, sample) in data.iter().enumerate() {
            let v = *sample as f64 * (1. - (std::f64::consts::TAU * i as f64 / span as f64).cos());
            power += v * v;
            let y = v + coeff * prev - prev2;
            prev2 = prev;
            prev = y;
        }
        if power > 0. {
            3. * (prev * prev + prev2 * prev2 - coeff * prev * prev2) / (span as f64 * power)
        } else {
            0.
        }
    };
    let fundamental = partial(1);
    fundamental > 0.008 || fundamental + partial(multiple + 1) > 0.012
}
