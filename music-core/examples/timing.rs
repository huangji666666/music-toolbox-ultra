//! Local CPU time per analysis. This excludes capture, JNI and presentation.
use std::{f64::consts::TAU, hint::black_box, time::Instant};
use ultra_music_core::Engine;

fn main() {
    const RATE: u32 = 48000;
    const HOP: usize = 1536; // 32 ms, equivalent to smooth mode.
    for name in ["silence", "A2", "bass", "noise"] {
        let mut engine = Engine::new(RATE).unwrap();
        let mut frames = vec![0i16; HOP * 144];
        let mut seed = 0x1378u32;
        for (i, value) in frames.iter_mut().enumerate() {
            let phase = TAU * i as f64 / RATE as f64;
            *value = match name {
                "silence" => 0,
                "A2" => (12000. * (110. * phase).sin()) as i16,
                "bass" => (4500. * (30.868 * phase).sin() + 15000. * (61.736 * phase).sin()) as i16,
                _ => {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    (seed >> 16) as i16
                }
            }
        }
        let mut ns = Vec::with_capacity(1024);
        for _ in 0..8 {
            for (i, input) in frames.chunks_exact(HOP).enumerate() {
                let now = Instant::now();
                black_box(engine.process(black_box(input), 1., 0.0012, true).unwrap());
                if i >= 16 {
                    ns.push(now.elapsed().as_nanos());
                }
            }
        }
        ns.sort_unstable();
        let us = |percent| ns[ns.len() * percent / 100] as f64 / 1000.;
        println!(
            "{name:7} n={} median={:.1} us p95={:.1} us",
            ns.len(),
            us(50),
            us(95)
        );
    }
}
