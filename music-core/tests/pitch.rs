use std::{f64::consts::TAU, ptr};
use ultra_music_core::*;

fn signal(rate: u32, hz: f64, n: usize) -> Vec<i16> {
    (0..n)
        .map(|i| (16000. * (TAU * hz * i as f64 / rate as f64).sin()).round() as i16)
        .collect()
}

#[test]
fn streaming_rate_and_frame_counter() {
    for rate in [16000, 22050, 32000, 44100, 48000, 96000, 192000] {
        let mut detector = Engine::new(rate).unwrap();
        let input = signal(rate, 110., rate as usize / 4);
        let mut frames = 0;
        for chunk in input.chunks(701) {
            let sample = detector.process(chunk, 1., 0.0012, true).unwrap();
            frames += chunk.len() as u64;
            assert_eq!(sample.frames, frames);
            if frames > rate as u64 / 8 {
                assert_eq!(sample.valid, 1, "rate {rate}");
                assert!((sample.hz - 110.).abs() < 0.02, "rate {rate}, {sample:?}");
            }
        }
    }
}

#[test]
fn full_keyboard_same_pitch_in_both_modes() {
    for rate in [44_100, 48_000] {
        for midi in 21..=108 {
            let hz = 440. * 2.0f64.powf((midi as f64 - 69.) / 12.);
            let samples = signal(rate, hz, 4096);
            for hybrid in [true, false] {
                let note = Engine::new(rate)
                    .unwrap()
                    .process(&samples, 1., 0.0012, hybrid)
                    .unwrap();
                let cents = 1200. * (note.hz as f64 / hz).log2();
                assert!(
                    note.valid == 1 && cents.abs() < 1.,
                    "rate {rate}, MIDI {midi} ({hz}Hz), error {cents} cents, {note:?}"
                );
            }
        }
    }
}

#[test]
fn noise_silence_and_damping() {
    let mut state = 1_u32;
    let noise = (0..4096)
        .map(|_| {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            (state >> 16) as i16
        })
        .collect::<Vec<_>>();
    let mut detector = Engine::new(48_000).unwrap();
    let note = signal(48_000, 82.4069, 4096);
    assert_eq!(
        detector.process(&note, 0.001, 0.0012, true).unwrap().valid,
        0
    );
    let mid = detector.process(&note, 1., 0.0012, true).unwrap();
    assert_eq!(mid.valid, 1);
    let empty = detector.process(&[0; 4096], 1., 0.0012, true).unwrap();
    assert!(empty.hz == 0. && empty.valid == 0 && empty.rms == 0.);
    assert_eq!(detector.process(&noise, 1., 0.0012, true).unwrap().valid, 0);
    assert_eq!(
        detector
            .process(&[123; 4096], 1., 0.0012, true)
            .unwrap()
            .valid,
        0
    );
}

#[test]
fn stronger_second_harmonic_keeps_the_low_note() {
    for hz in [41.203, 82.407, 110., 329.628] {
        let samples: Vec<i16> = (0..4096)
            .map(|i| {
                let t = TAU * hz * (i as f64) / 48_000.;
                (3600. * t.sin() + 16_000. * (2. * t).sin() + 300. * (3. * t).sin()) as i16
            })
            .collect();
        let note = Engine::new(48_000)
            .unwrap()
            .process(&samples, 1., 0.0012, true)
            .unwrap();
        assert!((note.hz as f64 - hz).abs() < 0.1, "{hz}: {note:?}");
    }
}

#[test]
fn bass_fundamental_survives_dominant_partial_at_different_phases() {
    for rate in [44100, 48000] {
        let mut engine = Engine::new(rate).unwrap();
        for hz in [30.868, 41.203, 82.407, 110., 329.628] {
            for harmonic in [2., 3.] {
                for phase in [0., 0.27, 0.92, 2.38] {
                    let samples = (0..4096)
                        .map(|i| {
                            let t = TAU * hz * i as f64 / rate as f64 + phase;
                            (5000. * t.sin() + 15_000. * (harmonic * t).sin()) as i16
                        })
                        .collect::<Vec<_>>();
                    let note = engine.process(&samples, 1., 0.0012, true).unwrap();
                    let error = 1200. * (note.hz as f64 / hz).log2();
                    assert!(
                        error.abs() <= 1.,
                        "rate {rate}, hz {hz}, harmonic {harmonic}, phase {phase}: {note:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn foreign_call_boundary() {
    assert!(ultra_pitch_v1_create(0).is_null());
    let engine = ultra_pitch_v1_create(48000);
    let input = signal(48000, 440., 4096);
    let mut note = Reading::default();
    unsafe {
        assert_eq!(
            ultra_pitch_v1_process(
                ptr::null_mut(),
                input.as_ptr(),
                4096,
                1.,
                0.001,
                1,
                &mut note
            ),
            0
        );
        assert_eq!(
            ultra_pitch_v1_process(engine, ptr::null(), 4096, 1., 0.001, 1, &mut note),
            0
        );
        assert_eq!(
            ultra_pitch_v1_process(engine, input.as_ptr(), 4096, 1., 0.001, 1, ptr::null_mut()),
            0
        );
        assert_eq!(
            ultra_pitch_v1_process(engine, input.as_ptr(), 4096, f32::NAN, 0.001, 1, &mut note),
            0
        );
        assert_eq!(
            ultra_pitch_v1_process(engine, input.as_ptr(), 4096, 1., 0.001, 1, &mut note),
            1
        );
        assert_eq!(note.frames, 4096);
        assert!((note.hz - 440.).abs() < 0.05);
        ultra_pitch_v1_destroy(engine);
    }
}
