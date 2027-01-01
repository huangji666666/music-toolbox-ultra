//! One reusable detector per audio input. No device, OS, or UI dependencies.
mod pitch;
mod spectrum;

use pitch::Detector;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Reading {
    pub hz: f32,
    pub confidence: f32,
    pub rms: f32,
    pub valid: u32,
    pub frames: u64,
}

pub struct Engine {
    detector: Detector,
    history: Vec<f32>,
    frames: u64,
}

impl Engine {
    pub fn new(rate: u32) -> Option<Self> {
        if !(16_000..=192_000).contains(&rate) {
            return None;
        }
        let length = 4096 * rate.div_ceil(48_000).next_power_of_two() as usize;
        Some(Self {
            detector: Detector::new(rate as f64, length),
            history: vec![0.; length],
            frames: 0,
        })
    }

    /// Feed one mono s16 block at unity gain or the user's input gain.
    /// Silence is a valid API outcome. None denotes invalid arguments.
    pub fn process(&mut self, pcm: &[i16], gain: f32, floor: f32, hybrid: bool) -> Option<Reading> {
        if pcm.is_empty()
            || pcm.len() > 4096
            || !(0.0..=32.0).contains(&gain)
            || !(0.0..=1.0).contains(&floor)
        {
            return None;
        }
        let start = self.history.len() - pcm.len();
        self.history.copy_within(pcm.len().., 0);
        for (to, sample) in self.history[start..].iter_mut().zip(pcm) {
            *to = *sample as f32 * (gain / 32768.);
        }
        self.frames = self.frames.saturating_add(pcm.len() as u64);
        let mut result = self.detector.detect(&self.history, floor, hybrid);
        result.frames = self.frames;
        Some(result)
    }
}

#[no_mangle]
pub extern "C" fn ultra_pitch_v1_create(rate: u32) -> *mut Engine {
    match Engine::new(rate) {
        Some(detector) => Box::into_raw(Box::new(detector)),
        None => std::ptr::null_mut(),
    }
}

/// # Safety
/// The handle is null or a live pointer from ultra_pitch_v1_create, released once.
#[no_mangle]
pub unsafe extern "C" fn ultra_pitch_v1_destroy(engine: *mut Engine) {
    if !engine.is_null() {
        drop(unsafe { Box::from_raw(engine) });
    }
}

/// # Safety
/// The handle is exclusive until return. PCM and output are valid, aligned,
/// non-overlapping regions of the sizes specified by include/ultra_pitch.h.
#[no_mangle]
pub unsafe extern "C" fn ultra_pitch_v1_process(
    engine: *mut Engine,
    pcm: *const i16,
    count: u32,
    gain: f32,
    floor: f32,
    hybrid: u32,
    out: *mut Reading,
) -> i32 {
    if engine.is_null()
        || pcm.is_null()
        || out.is_null()
        || !(1..=4096).contains(&count)
        || hybrid > 1
    {
        return 0;
    }
    let input = unsafe { std::slice::from_raw_parts(pcm, count as usize) };
    let result = unsafe { &mut *engine }.process(input, gain, floor, hybrid == 1);
    if let Some(reading) = result {
        unsafe { out.write(reading) };
        1
    } else {
        0
    }
}
