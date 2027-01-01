//! Spectral confirmation only for borderline hybrid readings, never the main estimator.
use std::f32::consts::TAU;

pub(crate) struct Spectrum {
    bins: Vec<(f32, f32)>,
    roots: Vec<(f32, f32)>,
    blackman: Vec<f32>,
    levels: Vec<f32>,
}

impl Spectrum {
    pub(crate) fn new(n: usize) -> Self {
        let angle = |i| TAU * (i as f32) / (n as f32);
        Self {
            bins: vec![(0., 0.); n],
            roots: (0..n / 2)
                .map(|i| (angle(i).cos(), -angle(i).sin()))
                .collect(),
            blackman: (0..n)
                .map(|i| 0.42 - 0.5 * angle(i).cos() + 0.08 * (2. * angle(i)).cos())
                .collect(),
            levels: vec![0.; n / 2],
        }
    }

    pub(crate) fn confirms(&mut self, samples: &[f32], sr: f64, hz: f64) -> bool {
        let n = self.bins.len();
        let shift = usize::BITS - n.trailing_zeros();
        for (i, sample) in samples.iter().enumerate() {
            self.bins[i.reverse_bits() >> shift] = (sample * self.blackman[i], 0.);
        }
        let mut size = 2;
        while size <= n {
            for chunk in self.bins.chunks_exact_mut(size) {
                let (even, odd) = chunk.split_at_mut(size / 2);
                for (i, (a, b)) in even.iter_mut().zip(odd).enumerate() {
                    let (cos, sin) = self.roots[i * (n / size)];
                    let re = cos * b.0 - sin * b.1;
                    let im = cos * b.1 + sin * b.0;
                    *b = (a.0 - re, a.1 - im);
                    *a = (a.0 + re, a.1 + im);
                }
            }
            size *= 2;
        }
        let bin_width = sr / (n as f64);
        let first = (26. / bin_width) as usize;
        let last = (4500. / bin_width) as usize / 3;
        for i in first..3 * last {
            let (re, im) = self.bins[i];
            let db = 10. * ((re * re + im * im) / (n * n) as f32).log10();
            self.levels[i] = ((db + 100.) * (255. / 70.)).floor().clamp(1., 255.);
        }
        let mut peak = 0.;
        let mut bin = 0;
        for i in first..last {
            let product = self.levels[i] * self.levels[2 * i] * self.levels[3 * i];
            if product > peak {
                bin = i;
                peak = product;
            }
        }
        bin != 0 && (hz - (bin as f64) * bin_width).abs() < bin_width.max(0.035 * hz)
    }
}
