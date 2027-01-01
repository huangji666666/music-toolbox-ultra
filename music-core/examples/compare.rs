//! Cross-check the app's own Web Audio estimator with identical PCM fixtures.
use std::io::{self, Read};
use ultra_music_core::Engine;

fn main() {
    let floor = if std::env::args().nth(1).as_deref() == Some("--auto") {
        0.0006
    } else {
        0.0012
    };
    let mut input = Vec::new();
    io::stdin().read_to_end(&mut input).unwrap();
    let mut pcm = [0_i16; 4096];
    let mut rate = 0;
    let mut engine = None;
    assert_eq!(input.len() % 8197, 0);
    for row in input.chunks_exact(8197) {
        let next = u32::from_le_bytes(row[..4].try_into().unwrap());
        if next != rate {
            rate = next;
            engine = Engine::new(rate);
        }
        for (v, pair) in pcm.iter_mut().zip(row[5..].chunks_exact(2)) {
            *v = i16::from_le_bytes([pair[0], pair[1]]);
        }
        let note = engine
            .as_mut()
            .unwrap()
            .process(&pcm, 1., floor, row[4] == 1)
            .unwrap();
        println!(
            "{} {} {} {}",
            note.hz, note.confidence, note.rms, note.valid
        );
    }
}
