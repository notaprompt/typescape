use std::collections::VecDeque;

const STEP: f64 = 1.0 / 60.0;
const MAX_DROPS: usize = 24;

#[repr(C)]
pub struct WaveSize {
    width: u32,
    height: u32,
}

struct Drop {
    x: f64,
    y: f64,
    strength: f64,
    radius: f64,
}

struct MusicPhrase {
    energy: f64,
    last_sample: f64,
    last_hit: f64,
    last_accent: f64,
    armed: bool,
}

impl MusicPhrase {
    fn new() -> Self {
        Self {
            energy: 0.0,
            last_sample: f64::NEG_INFINITY,
            last_hit: f64::NEG_INFINITY,
            last_accent: f64::NEG_INFINITY,
            armed: true,
        }
    }

    fn accent(&mut self, bass: f64, mid: f64, beat: f64, now: f64) -> bool {
        if bass == 0.0 && mid == 0.0 && beat == 0.0 {
            if self.last_sample.is_finite() {
                *self = Self::new();
            }
            return false;
        }
        if now < self.last_sample || now - self.last_sample > 0.5 {
            *self = Self::new();
        }
        self.last_sample = now;

        // The player can sample the same decaying analyzer envelope on
        // multiple redraws. Wait for it to fall before arming the next attack.
        if beat <= 0.15 {
            self.armed = true;
        }
        if !self.armed || beat < 0.26 {
            return false;
        }
        self.armed = false;
        let elapsed = now - self.last_hit;
        if elapsed < 0.24 {
            return false;
        }
        self.last_hit = now;
        // Timing matters more than peak amplitude once a beat qualifies.
        let hit_weight = (0.67 + 0.33 * beat) * 0.29;
        self.energy = (self.energy * (-elapsed / 2.5).exp() + hit_weight).min(1.0);
        if self.energy < 0.77 || now - self.last_accent < 2.35 {
            return false;
        }
        self.energy = 0.0;
        self.last_accent = now;
        true
    }
}

pub struct Wave {
    width: usize,
    height: usize,
    wake: bool,
    seed: u32,
    random: u32,
    heights: Vec<f32>,
    velocities: Vec<f32>,
    next: Vec<f32>,
    damping: Vec<f32>,
    pending: VecDeque<Drop>,
    time: Option<f64>,
    carry: f64,
    steps: u64,
    next_drop: u64,
    activity: f64,
    traveler: [f64; 4],
    previous_pointer: Option<(f64, f64, f64)>,
    last_beat: f64,
    last_flow: f64,
    beat_count: u32,
    bass: f64,
    previous_beat: f64,
    last_audio: f64,
    timbre: f64,
    high_baseline: f64,
    treble_armed: bool,
    last_treble: f64,
    treble_count: u32,
    music_phrase: MusicPhrase,
}

impl Wave {
    fn new(seed: u32, wake: bool, aspect: f64) -> Self {
        let aspect = if aspect.is_finite() {
            aspect.clamp(0.35, 3.5)
        } else {
            16.0 / 9.0
        };
        let width = (128.0 * aspect.sqrt()).round().clamp(72.0, 224.0) as usize;
        let height = (width as f64 / aspect).round().clamp(64.0, 224.0) as usize;
        let cells = width * height;
        let mut field = Self {
            width,
            height,
            wake,
            seed,
            random: seed,
            heights: vec![0.0; cells],
            velocities: vec![0.0; cells],
            next: vec![0.0; cells],
            damping: vec![0.0; cells],
            pending: VecDeque::with_capacity(MAX_DROPS),
            time: None,
            carry: 0.0,
            steps: 0,
            next_drop: 0,
            activity: 0.0,
            traveler: [0.0; 4],
            previous_pointer: None,
            last_beat: f64::NEG_INFINITY,
            last_flow: f64::NEG_INFINITY,
            beat_count: 0,
            bass: 0.0,
            previous_beat: 0.0,
            last_audio: f64::NEG_INFINITY,
            timbre: 0.5,
            high_baseline: 0.0,
            treble_armed: true,
            last_treble: f64::NEG_INFINITY,
            treble_count: 0,
            music_phrase: MusicPhrase::new(),
        };
        for y in 1..height - 1 {
            for x in 1..width - 1 {
                let rim = x.min(y).min(width - 1 - x).min(height - 1 - y);
                field.damping[y * width + x] = if rim < 8 {
                    0.91 + rim as f32 * 0.0104
                } else {
                    0.993
                };
            }
        }
        field.reset();
        field
    }

    fn random(&mut self) -> f64 {
        f64::from(super::seeded_sample(&mut self.random)) / 4294967296.0
    }

    fn reset(&mut self) {
        self.heights.fill(0.0);
        self.velocities.fill(0.0);
        self.next.fill(0.0);
        self.pending.clear();
        self.time = None;
        self.carry = 0.0;
        self.steps = 0;
        self.activity = 0.0;
        self.random = self.seed;
        self.previous_pointer = None;
        self.last_beat = f64::NEG_INFINITY;
        self.last_flow = f64::NEG_INFINITY;
        self.beat_count = 0;
        self.bass = 0.0;
        self.previous_beat = 0.0;
        self.last_audio = f64::NEG_INFINITY;
        self.timbre = 0.5;
        self.reset_treble();
        self.music_phrase = MusicPhrase::new();
        self.next_drop = 65 + (self.random() * 90.0) as u64;
        self.traveler = [
            0.25 + self.random() * 0.5,
            0.25 + self.random() * 0.5,
            0.2 + self.random() * 0.6,
            0.2 + self.random() * 0.6,
        ];
        let (w, h) = (self.width, self.height);
        let short = w.min(h) as f64;
        let rings = [
            (
                (0.38 + self.random() * 0.13) * w as f64,
                (0.42 + self.random() * 0.12) * h as f64,
                short * 0.29,
                0.29,
            ),
            (
                (0.62 + self.random() * 0.08) * w as f64,
                (0.52 + self.random() * 0.10) * h as f64,
                short * 0.15,
                -0.19,
            ),
        ];
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let i = y * w + x;
                for (cx, cy, radius, amplitude) in rings {
                    let distance = (x as f64 - cx).hypot(y as f64 - cy) - radius;
                    let ring = amplitude * (-distance * distance / 9.0).exp();
                    self.heights[i] = (f64::from(self.heights[i]) + ring) as f32;
                    self.velocities[i] =
                        (f64::from(self.velocities[i]) + ring * distance * 0.075) as f32;
                }
            }
        }
    }

    fn enqueue(&mut self, x: f64, y: f64, strength: f64, radius: f64) {
        if self.pending.len() == MAX_DROPS {
            self.pending.pop_front();
        }
        self.pending.push_back(Drop {
            x,
            y,
            strength: strength.clamp(-1.6, 1.6),
            radius,
        });
        self.activity = (self.activity + strength.abs() * 0.3).min(1.0);
    }

    fn drop(&mut self, drop: Drop) {
        let (w, h) = (self.width, self.height);
        let (cx, cy) = (drop.x * (w - 1) as f64, drop.y * (h - 1) as f64);
        let radius = (drop.radius * w.min(h) as f64).max(2.0);
        let x0 = (cx - radius).floor().max(1.0) as usize;
        let y0 = (cy - radius).floor().max(1.0) as usize;
        let x1 = (cx + radius).ceil().min((w - 2) as f64) as usize;
        let y1 = (cy + radius).ceil().min((h - 2) as f64) as usize;
        for y in y0..=y1 {
            for x in x0..=x1 {
                let distance = (x as f64 - cx).hypot(y as f64 - cy) / radius;
                if distance >= 1.0 {
                    continue;
                }
                let bump = (0.5 + 0.5 * (std::f64::consts::PI * distance).cos()) * drop.strength;
                let i = y * w + x;
                self.heights[i] = (f64::from(self.heights[i]) + bump).clamp(-2.5, 2.5) as f32;
                self.velocities[i] =
                    (f64::from(self.velocities[i]) + bump * 0.075).clamp(-0.8, 0.8) as f32;
            }
        }
    }

    fn step(&mut self) {
        while let Some(drop) = self.pending.pop_front() {
            self.drop(drop);
        }
        self.activity *= 0.988;
        if self.steps >= self.next_drop {
            if self.activity < 0.18 {
                let x = 0.18 + self.random() * 0.64;
                let y = 0.20 + self.random() * 0.60;
                let strength = 0.42 + self.random() * 0.36;
                let radius = 0.028 + self.random() * 0.018;
                self.drop(Drop {
                    x,
                    y,
                    strength,
                    radius,
                });
            }
            self.next_drop = self.steps + 135 + (self.random() * 150.0) as u64;
            self.traveler[2] = 0.18 + self.random() * 0.64;
            self.traveler[3] = 0.20 + self.random() * 0.60;
        }
        if self.wake && self.activity < 0.15 {
            let [x, y, tx, ty] = self.traveler;
            self.traveler[0] += (tx - x) * 0.004;
            self.traveler[1] += (ty - y) * 0.004;
            if self.steps % 10 == 0 {
                self.drop(Drop {
                    x: self.traveler[0],
                    y: self.traveler[1],
                    strength: 0.11,
                    radius: 0.022,
                });
            }
        }
        let (w, h) = (self.width, self.height);
        let height = &self.heights;
        for y in 1..h - 1 {
            let row = y * w;
            let top = &height[row - w..row];
            let center = &height[row..row + w];
            let bottom = &height[row + w..row + 2 * w];
            for (column, out) in self.next[row..row + w]
                .iter_mut()
                .enumerate()
                .take(w - 1)
                .skip(1)
            {
                let height = center[column];
                // Four-neighbor coefficient 0.23 stays below the stability limit.
                let lap = center[column - 1] + center[column + 1] + top[column] + bottom[column]
                    - 4.0 * height;
                let i = row + column;
                *out = ((self.velocities[i] + lap * 0.23 - height * 0.00045) * self.damping[i])
                    .clamp(-0.8, 0.8);
            }
        }
        std::mem::swap(&mut self.velocities, &mut self.next);
        for (height, velocity) in self.heights.iter_mut().zip(&self.velocities) {
            *height = (*height + velocity).clamp(-2.5, 2.5);
        }
        self.steps += 1;
    }

    fn pending_steps(&self, elapsed: f64) -> (f64, u32) {
        let carry = self.carry + elapsed.clamp(0.0, 8.0 * STEP);
        let count = (carry * 60.0 + 1e-7).floor().min(8.0) as u32;
        ((carry - f64::from(count) * STEP).max(0.0), count)
    }

    fn advance(&mut self, time: f64) {
        let time = time.max(0.0);
        if self.time.is_some_and(|last| time < last - 1e-7) {
            self.reset();
        }
        let count = if let Some(last) = self.time {
            let (carry, count) = self.pending_steps(time - last);
            self.carry = carry;
            count
        } else {
            self.carry = time % STEP;
            (time * 60.0 + 1e-7).floor().min(120.0) as u32
        };
        self.time = Some(time);
        for _ in 0..count {
            self.step();
        }
    }

    fn pointer(&mut self, x: f64, y: f64, now: f64) {
        if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
            self.previous_pointer = None;
            return;
        }
        let old = self.previous_pointer.replace((x, y, now));
        if let Some((px, py, time)) = old {
            let distance = (x - px).hypot(y - py);
            if distance > 0.002 {
                let velocity = (distance / (now - time).clamp(0.012, 0.15)).min(4.0);
                self.enqueue(x, y, (0.07 + velocity * 0.2).min(0.55), 0.019);
            }
        } else {
            self.enqueue(x, y, 0.07, 0.019);
        }
    }

    fn reset_treble(&mut self) {
        self.high_baseline = 0.0;
        self.treble_armed = true;
        self.last_treble = f64::NEG_INFINITY;
        self.treble_count = 0;
    }

    fn music(&mut self, bass: f64, mid: f64, high: f64, beat: f64, now: f64) {
        let mut dt = now - self.last_audio;
        if !(0.0..=0.5).contains(&dt) {
            dt = 1.0 / 30.0;
            self.timbre = 0.5;
            self.previous_beat = 0.0;
            self.reset_treble();
        }
        self.last_audio = now;
        let total = bass + mid + high;
        let desired = if total > 0.1 { (high + 0.5 * mid) / total } else { 0.5 };
        self.timbre += (desired - self.timbre) * (1.0 - (-dt / 2.4).exp());

        let beat_attack = beat > 0.08 && (self.previous_beat <= 0.08 || beat > self.previous_beat + 0.06);
        self.previous_beat = beat;
        let bass_attack = if bass >= mid.max(high) - 0.12 {
            (bass - self.bass - 0.08).max(0.0) * 2.0
        } else {
            0.0
        };
        let onset = (if beat_attack { beat } else { 0.0 }).max(bass_attack);
        self.bass = bass;
        if onset > 0.08 && now - self.last_beat > 0.14 {
            self.last_beat = now;
            self.beat_count = self.beat_count.wrapping_add(1);
            let hash = |y: u32| {
                let n = self.beat_count.wrapping_add(1).wrapping_mul(374761393)
                    ^ y.wrapping_add(1).wrapping_mul(668265263)
                    ^ self.seed;
                let n = (n ^ (n >> 13)).wrapping_mul(1274126177);
                f64::from(n ^ (n >> 16)) / 4294967296.0
            };
            self.enqueue(
                0.5 + (hash(3) - 0.5) * (0.30 + 0.52 * self.timbre),
                0.25 + hash(9) * 0.5,
                0.4 + onset * 1.15,
                0.03 + bass * 0.018,
            );
        }
        if mid > 0.15 && now - self.last_flow > 0.12 {
            self.last_flow = now;
            self.enqueue(
                0.5 + (now * 0.27).sin() * (0.09 + 0.25 * self.timbre),
                0.5 + (now * 0.19).cos() * (0.19 - 0.09 * self.timbre),
                mid * 0.28,
                0.027 + mid * 0.012,
            );
        }
        if total == 0.0 && beat == 0.0 {
            self.reset_treble();
        } else {
            let flux = high - self.high_baseline;
            self.high_baseline += flux * (1.0 - (-dt / 0.32).exp());
            if flux < 0.035 { self.treble_armed = true; }
            if self.treble_armed && flux > 0.095 && high > 0.12 && now - self.last_treble > 0.105 {
                self.treble_armed = false;
                self.last_treble = now;
                self.treble_count = self.treble_count.wrapping_add(1);
                let n = f64::from(self.treble_count);
                let sign = if self.treble_count % 2 == 1 { 1.0 } else { -1.0 };
                let x = 0.5 + sign * (0.24 + 0.07 * (n * 1.7).sin());
                let y = 0.43 + 0.16 * (n * 2.1).sin();
                self.enqueue(x, y, 0.24 + 0.55 * high, 0.019);
                self.enqueue(x + sign * 0.036, y + 0.022, -0.14 - 0.26 * high, 0.015);
            }
        }
        if self.music_phrase.accent(bass, mid, beat, now) {
            self.enqueue(0.42, 0.55, 1.32, 0.081);
            self.enqueue(0.59, 0.43, -1.03, 0.074);
        }
    }

    fn pack(&self, output: &mut [[f32; 4]]) {
        let (w, h) = (self.width, self.height);
        let heights = &self.heights;
        for y in 0..h {
            let row = &mut output[y * w..(y + 1) * w];
            if y == 0 || y + 1 == h {
                row.fill([0.0; 4]);
                continue;
            }
            row[0] = [0.0; 4];
            row[w - 1] = [0.0; 4];
            for (x, output) in row.iter_mut().enumerate().take(w - 1).skip(1) {
                let i = y * w + x;
                *output = [
                    heights[i],
                    self.velocities[i],
                    (heights[i + 1] - heights[i - 1]) * 0.5,
                    (heights[i + w] - heights[i - w]) * 0.5,
                ];
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn typescape_wave_new(
    seed: u32,
    wake: bool,
    aspect: f64,
    size: &mut WaveSize,
) -> *mut Wave {
    let wave = Box::new(Wave::new(seed, wake, aspect));
    *size = WaveSize {
        width: wave.width as u32,
        height: wave.height as u32,
    };
    Box::into_raw(wave)
}

#[no_mangle]
pub unsafe extern "C" fn typescape_wave_free(wave: *mut Wave) {
    // SAFETY: Swift releases the handle returned by typescape_wave_new exactly once.
    drop(unsafe { Box::from_raw(wave) });
}

#[no_mangle]
pub extern "C" fn typescape_wave_pointer(wave: &mut Wave, x: f64, y: f64, now: f64) {
    wave.pointer(x, y, now);
}

#[no_mangle]
pub extern "C" fn typescape_wave_music(wave: &mut Wave, bass: f64, mid: f64, high: f64, beat: f64, now: f64) {
    wave.music(bass, mid, high, beat, now);
}

#[no_mangle]
pub extern "C" fn typescape_wave_hold(wave: &mut Wave, time: f64) -> bool {
    let Some(last) = wave.time else { return false };
    if !time.is_finite() || time < last {
        return false;
    }
    let (carry, count) = wave.pending_steps(time - last);
    if count != 0 {
        return false;
    }
    wave.carry = carry;
    wave.time = Some(time);
    true
}

#[no_mangle]
pub unsafe extern "C" fn typescape_wave_frame(
    wave: &mut Wave,
    time: f64,
    output: *mut f32,
    cells: usize,
) -> bool {
    if output.is_null() || cells != wave.width * wave.height || !time.is_finite() {
        return false;
    }
    wave.advance(time);
    // SAFETY: the selected Metal upload buffer has exactly cells × 16 writable bytes
    // and is reserved by the caller until the command buffer completes.
    let output = unsafe { std::slice::from_raw_parts_mut(output.cast::<[f32; 4]>(), cells) };
    wave.pack(output);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packed(wave: &Wave) -> Vec<[f32; 4]> {
        let mut output = vec![[0.0; 4]; wave.width * wave.height];
        wave.pack(&mut output);
        output
    }

    #[test]
    fn browser_wave_samples_match_seed_phase_and_pointer_disturbance() {
        let mut wave = Wave::new(37, false, 16.0 / 9.0);
        assert_eq!((wave.width, wave.height), (171, 96));
        let sample = |wave: &Wave| {
            let values = packed(wave);
            let (x, y) = (0.55_f32 * 170.0, 0.38_f32 * 95.0);
            let (ix, iy) = (x as usize, y as usize);
            std::array::from_fn::<_, 4, _>(|channel| {
                let left = 1.0 - x.fract();
                let top = 1.0 - y.fract();
                (values[iy * 171 + ix][channel] * left
                    + values[iy * 171 + ix + 1][channel] * x.fract())
                    * top
                    + (values[(iy + 1) * 171 + ix][channel] * left
                        + values[(iy + 1) * 171 + ix + 1][channel] * x.fract())
                        * y.fract()
            })
        };
        for time in [0.0, 0.2, 0.8] {
            wave.advance(time);
        }
        wave.enqueue(0.55, 0.38, 1.0, 0.04);
        wave.advance(1.3);
        assert_eq!(wave.steps, 24);
        for (actual, browser) in sample(&wave)
            .into_iter()
            .zip([-0.1429135, 0.0536539, -0.0086785, 0.0009034])
        {
            assert!((actual - browser).abs() < 0.00002, "{actual} vs {browser}");
        }
    }

    #[test]
    fn steady_and_seeked_motion_match_and_large_gaps_remain_bounded() {
        let mut direct = Wave::new(37, true, 16.0 / 9.0);
        let mut moving = Wave::new(37, true, 16.0 / 9.0);
        direct.advance(2.0);
        for frame in 0..=120 {
            moving.advance(f64::from(frame) * STEP);
        }
        assert_eq!(packed(&direct), packed(&moving));
        moving.advance(0.0);
        let mut ripple = Wave::new(37, false, 16.0 / 9.0);
        assert_eq!(packed(&moving), packed(&ripple));
        ripple.advance(2.0);
        assert_ne!(packed(&direct), packed(&ripple));
        moving.advance(1200.0);
        assert_eq!(moving.steps, 8);
    }

    #[test]
    fn holding_substeps_preserves_input_and_exact_output_across_speeds() {
        for wake in [false, true] {
            for (speed, expected_renders) in [(0.1, 61), (0.35, 211), (0.8, 301)] {
                let mut normal = Wave::new(37, wake, 1.55);
                let mut held = Wave::new(37, wake, 1.55);
                let mut renders = 0;
                for tick in 0..=300 {
                    let now = f64::from(tick) / 30.0;
                    let time = now * speed;
                    for wave in [&mut normal, &mut held] {
                        let x = if (60..=90).contains(&tick) { now * 0.2 } else { -1.0 };
                        wave.pointer(x, 0.45, now);
                        wave.music(0.3, 0.2, 0.0, if tick % 17 == 0 { 0.8 } else { 0.0 }, now);
                    }
                    normal.advance(time);
                    if !typescape_wave_hold(&mut held, time) {
                        renders += 1;
                        held.advance(time);
                    }
                    assert_eq!(normal.steps, held.steps);
                    assert_eq!(normal.carry, held.carry);
                    assert_eq!(normal.heights, held.heights);
                }
                assert_eq!(renders, expected_renders);
                assert!(!typescape_wave_hold(&mut held, 0.0));
                assert!(!typescape_wave_hold(&mut held, f64::NAN));
            }
        }
    }

    #[test]
    fn pointer_and_music_create_bounded_impulses_without_touching_other_scenes() {
        let mut active = Wave::new(3, false, 0.04);
        let mut baseline = Wave::new(3, false, 0.04);
        assert_eq!((active.width, active.height), (76, 217));
        for frame in 0..100 {
            active.pointer(f64::from(frame) / 100.0, 0.42, f64::from(frame) / 30.0);
        }
        assert_eq!(active.pending.len(), MAX_DROPS);
        active.pointer(0.99, 0.42, 4.0);
        assert_eq!(active.pending.back().unwrap().x, 0.99);
        active.music(0.9, 0.7, 0.0, 1.0, 4.0);
        assert_eq!(active.beat_count, 1);
        active.music(0.9, 0.7, 0.0, 1.0, 4.04);
        assert_eq!(active.beat_count, 1);
        active.advance(STEP);
        baseline.advance(STEP);
        assert_ne!(packed(&active), packed(&baseline));
        assert!(active
            .heights
            .iter()
            .all(|v| v.is_finite() && v.abs() <= 2.5));
        assert!(active
            .velocities
            .iter()
            .all(|v| v.is_finite() && v.abs() <= 0.8));
    }

    #[test]
    fn strong_separate_beats_accent_wake_and_ripple() {
        fn accents(wake: bool, frames: u32, beat: impl Fn(u32) -> f64) -> Vec<u32> {
            let mut wave = Wave::new(17, wake, 16.0 / 9.0);
            let mut accents = Vec::new();
            for frame in 1..=frames {
                wave.music(0.4, 0.3, 0.0, beat(frame), f64::from(frame) / 20.0);
                let drops: Vec<_> = wave.pending.drain(..).filter(|drop| drop.radius >= 0.07).collect();
                if !drops.is_empty() {
                    assert_eq!(drops.len(), 2);
                    assert_eq!((drops[0].strength, drops[1].strength), (1.32, -1.03));
                    accents.push(frame);
                }
            }
            accents
        }
        for wake in [false, true] {
            assert_eq!(accents(wake, 88, |i| if i % 11 == 0 { 0.98 } else { 0.0 }), [44]);
            assert_eq!(accents(wake, 88, |i| if i % 11 == 0 { 0.34 } else { 0.0 }), [66]);
        }
        assert!(accents(true, 88, |i| if i % 11 == 0 { 0.19 } else { 0.0 }).is_empty());
        assert!(accents(true, 88, |_| 0.98).is_empty());
        assert!(accents(true, 320, |i| if i % 40 == 0 { 0.98 } else { 0.0 }).is_empty());
    }

    #[test]
    fn frequency_bands_produce_distinct_impulses_and_a_decay_tail_only_counts_once() {
        for wake in [false, true] {
            let mut wave = Wave::new(37, wake, 16.0 / 9.0);
            wave.music(0.0, 0.0, 0.8, 0.0, 1.0);
            let first: Vec<_> = wave.pending.drain(..).collect();
            assert_eq!(first.len(), 2);
            assert!(first[0].x > 0.5 && first[0].strength > 0.0 && first[1].strength < 0.0);
            for i in 1..30 {
                wave.music(0.0, 0.0, 0.8, 0.0, 1.0 + f64::from(i) / 30.0);
            }
            assert!(wave.pending.is_empty(), "a sustained high tone is one attack");
            wave.music(0.0, 0.0, 0.05, 0.0, 2.0);
            wave.music(0.0, 0.0, 0.95, 0.0, 2.2);
            assert_eq!(wave.pending.len(), 2);
            assert!(wave.pending[0].x < 0.5);
            wave.pending.clear();
            wave.music(0.0, 0.6, 0.0, 0.0, 2.3);
            assert_eq!(wave.pending.len(), 1);
            assert!((wave.pending[0].strength - 0.168).abs() < 1e-7);
            wave.pending.clear();
            let mut mids = Wave::new(37, wake, 16.0 / 9.0);
            mids.music(0.4, 0.7, 0.3, 0.0, 0.0);
            assert_eq!(mids.beat_count, 0, "bass spill from a higher band is not a kick");
            let mut drum = Wave::new(37, wake, 16.0 / 9.0);
            for i in 0..30 {
                drum.music(0.0, 0.0, 0.0, (-f64::from(i) / 10.0).exp(), f64::from(i) / 30.0);
            }
            assert_eq!(drum.beat_count, 1);
        }
    }

    #[test]
    fn spectral_history_moves_the_next_equal_strength_drum_and_resets_after_a_gap() {
        let place = |bright: bool| {
            let mut wave = Wave::new(37, false, 16.0 / 9.0);
            for i in 0..180 {
                wave.music(if bright { 0.0 } else { 0.06 }, 0.05, if bright { 0.8 } else { 0.0 }, 0.0, f64::from(i) / 30.0);
                wave.pending.clear();
            }
            // Bass below the independent attack threshold keeps both passages at the same drum count.
            wave.music(0.0, 0.0, 0.0, 0.8, 6.0);
            let placement = wave.pending[0].x;
            wave.music(0.0, 0.0, 0.0, 0.0, 7.0);
            assert_eq!(wave.timbre, 0.5);
            assert_eq!(wave.treble_count, 0);
            placement
        };
        assert!((place(true) - place(false)).abs() > 0.015);
    }

    #[test]
    fn silence_clears_an_incomplete_buildup() {
        let mut wave = Wave::new(17, true, 16.0 / 9.0);
        for frame in 1..=78 {
            let now = f64::from(frame) / 20.0;
            if frame == 34 {
                wave.music(0.0, 0.0, 0.0, 0.0, now);
            } else {
                let hit = if frame < 34 { frame % 11 == 0 } else { (frame - 34) % 11 == 0 };
                wave.music(0.4, 0.0, 0.0, if hit { 0.98 } else { 0.0 }, now);
            }
            let wide = wave.pending.drain(..).filter(|drop| drop.radius >= 0.07).count();
            assert_eq!(wide, if frame == 78 { 2 } else { 0 });
        }
    }
}
