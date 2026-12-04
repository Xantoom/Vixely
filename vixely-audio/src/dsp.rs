//! Audio DSP for Vixely: 5-band RBJ equalizer, linked soft-knee compressor, WSOLA time
//! stretcher, Catmull-Rom resampler, combined speed/pitch processor and TPDF dither.
//! Compiled to WebAssembly with `+simd128` for fast, low-memory offline and playback processing.

use std::f64::consts::{SQRT_2, TAU};

use crate::denoise::Denoiser;

#[derive(Clone, Copy)]
enum BandKind {
	LowShelf,
	Peaking,
	HighShelf,
}

const EQ_BANDS: [(BandKind, f64); 5] = [
	(BandKind::LowShelf, 80.0),
	(BandKind::Peaking, 250.0),
	(BandKind::Peaking, 1000.0),
	(BandKind::Peaking, 4000.0),
	(BandKind::HighShelf, 12_000.0),
];

const EQ_Q: f64 = 1.0;

#[derive(Clone, Copy)]
struct BiquadCoeffs {
	b0: f64,
	b1: f64,
	b2: f64,
	a1: f64,
	a2: f64,
}

fn biquad_coeffs(kind: BandKind, frequency: f64, gain: f64, rate: f64) -> BiquadCoeffs {
	let a = 10.0_f64.powf(gain / 40.0);
	let w0 = TAU * frequency.min(rate * 0.5 - 1.0) / rate;
	let (sin, cos) = w0.sin_cos();
	let (b0, b1, b2, a0, a1, a2) = match kind {
		BandKind::Peaking => {
			let alpha = sin / (2.0 * EQ_Q);
			(
				1.0 + alpha * a,
				-2.0 * cos,
				1.0 - alpha * a,
				1.0 + alpha / a,
				-2.0 * cos,
				1.0 - alpha / a,
			)
		}
		BandKind::LowShelf => {
			let alpha = (sin * 0.5) * SQRT_2;
			let root = 2.0 * a.sqrt() * alpha;
			(
				a * ((a + 1.0) - (a - 1.0) * cos + root),
				2.0 * a * ((a - 1.0) - (a + 1.0) * cos),
				a * ((a + 1.0) - (a - 1.0) * cos - root),
				(a + 1.0) + (a - 1.0) * cos + root,
				-2.0 * ((a - 1.0) + (a + 1.0) * cos),
				(a + 1.0) + (a - 1.0) * cos - root,
			)
		}
		BandKind::HighShelf => {
			let alpha = (sin * 0.5) * SQRT_2;
			let root = 2.0 * a.sqrt() * alpha;
			(
				a * ((a + 1.0) + (a - 1.0) * cos + root),
				-2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
				a * ((a + 1.0) + (a - 1.0) * cos - root),
				(a + 1.0) - (a - 1.0) * cos + root,
				2.0 * ((a - 1.0) - (a + 1.0) * cos),
				(a + 1.0) - (a - 1.0) * cos - root,
			)
		}
	};
	BiquadCoeffs {
		b0: b0 / a0,
		b1: b1 / a0,
		b2: b2 / a0,
		a1: a1 / a0,
		a2: a2 / a0,
	}
}

struct BandFilter {
	c: BiquadCoeffs,
	/// Per-channel state `[x1, x2, y1, y2]`.
	state: Vec<[f64; 4]>,
}

/// 5-band RBJ equalizer matching Web Audio `BiquadFilterNode` formulas.
pub struct Equalizer {
	bands: Vec<BandFilter>,
	channels: usize,
}

impl Equalizer {
	pub fn new(gains: &[f64], channels: usize, rate: f64) -> Option<Self> {
		let bands: Vec<BandFilter> = EQ_BANDS
			.iter()
			.enumerate()
			.filter_map(|(index, &(kind, freq))| {
				let gain = gains.get(index).copied().unwrap_or(0.0);
				if gain == 0.0 {
					return None;
				}
				Some(BandFilter {
					c: biquad_coeffs(kind, freq, gain, rate),
					state: vec![[0.0; 4]; channels],
				})
			})
			.collect();
		if bands.is_empty() {
			None
		} else {
			Some(Self { bands, channels })
		}
	}

	/// Filters `frames` frames of planar audio in place.
	pub fn process(&mut self, planar: &mut [f32], frames: usize) {
		if frames == 0 || self.channels == 0 {
			return;
		}
		for band in &mut self.bands {
			let BiquadCoeffs { b0, b1, b2, a1, a2 } = band.c;
			for (ch, state) in band.state.iter_mut().enumerate().take(self.channels) {
				let start = ch * frames;
				let Some(slice) = planar.get_mut(start..start + frames) else {
					continue;
				};
				let [mut x1, mut x2, mut y1, mut y2] = *state;
				for sample in slice.iter_mut() {
					let x = f64::from(*sample);
					let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
					x2 = x1;
					x1 = x;
					y2 = y1;
					y1 = y;
					*sample = y as f32;
				}
				*state = [x1, x2, y1, y2];
			}
		}
	}
}

const COMP_ATTACK: f64 = 0.008;
const COMP_RELEASE: f64 = 0.18;
const COMP_KNEE: f64 = 6.0;

/// Linked-channel soft-knee compressor.
pub struct Compressor {
	channels: usize,
	attack: f64,
	release: f64,
	threshold: f64,
	ratio: f64,
	makeup: f64,
	level: f64,
}

impl Compressor {
	pub fn new(channels: usize, rate: f64, threshold: f64, ratio: f64, makeup: f64) -> Self {
		Self {
			channels,
			attack: (-1.0 / (COMP_ATTACK * rate)).exp(),
			release: (-1.0 / (COMP_RELEASE * rate)).exp(),
			threshold,
			ratio,
			makeup,
			level: 0.0,
		}
	}

	#[inline]
	fn reduction(&self, db: f64) -> f64 {
		let over = db - self.threshold;
		if over <= -COMP_KNEE * 0.5 {
			return 0.0;
		}
		let slope = 1.0 - 1.0 / self.ratio;
		if over >= COMP_KNEE * 0.5 {
			return over * slope;
		}
		let x = over + COMP_KNEE * 0.5;
		(slope * x * x) / (2.0 * COMP_KNEE)
	}

	/// Compresses `frames` frames of planar audio in place.
	pub fn process(&mut self, planar: &mut [f32], frames: usize) {
		if frames == 0 || self.channels == 0 || planar.len() < frames * self.channels {
			return;
		}
		const LN_TO_DB: f64 = 20.0 / std::f64::consts::LN_10;
		const DB_TO_LN: f64 = std::f64::consts::LN_10 / 20.0;
		let knee_low_linear = ((self.threshold - COMP_KNEE * 0.5) * DB_TO_LN).exp();
		let makeup_gain = (self.makeup * DB_TO_LN).exp() as f32;
		for i in 0..frames {
			let mut peak = 0.0_f64;
			for c in 0..self.channels {
				peak = peak.max(f64::from(planar[c * frames + i].abs()));
			}
			let coeff = if peak > self.level { self.attack } else { self.release };
			self.level = coeff * self.level + (1.0 - coeff) * peak;
			let gain = if self.level <= knee_low_linear {
				makeup_gain
			} else {
				let db = self.level.ln() * LN_TO_DB;
				((self.makeup - self.reduction(db)) * DB_TO_LN).exp() as f32
			};
			for c in 0..self.channels {
				planar[c * frames + i] *= gain;
			}
		}
	}
}

/// Runs optional noise reduction, optional compressor and optional equalizer in a single WASM pass.
pub struct SoundChain {
	reducer: Option<Denoiser>,
	compressor: Option<Compressor>,
	equalizer: Option<Equalizer>,
	channels: usize,
}

impl SoundChain {
	pub fn new(
		channels: usize,
		rate: u32,
		denoise: f32,
		comp: Option<(f64, f64, f64)>,
		eq_gains: &[f64],
	) -> Self {
		let reducer = (denoise > 0.0).then(|| Denoiser::new(channels, rate, denoise));
		let compressor = comp.map(|(threshold, ratio, makeup)| Compressor::new(channels, f64::from(rate), threshold, ratio, makeup));
		let equalizer = Equalizer::new(eq_gains, channels, f64::from(rate));
		Self {
			reducer,
			compressor,
			equalizer,
			channels,
		}
	}

	pub fn process(&mut self, planar: &[f32], frames: usize) -> (Vec<f32>, usize) {
		let frames = frames.min(planar.len() / self.channels.max(1));
		let (mut out, ready) = match &mut self.reducer {
			Some(reducer) => reducer.process(planar, frames),
			None => (planar[..frames * self.channels].to_vec(), frames),
		};
		self.shape(&mut out, ready);
		(out, ready)
	}

	pub fn finish(&mut self) -> (Vec<f32>, usize) {
		let Some(reducer) = &mut self.reducer else {
			return (Vec::new(), 0);
		};
		let (mut out, ready) = reducer.finish();
		self.shape(&mut out, ready);
		(out, ready)
	}

	fn shape(&mut self, planar: &mut [f32], frames: usize) {
		if frames == 0 {
			return;
		}
		if let Some(compressor) = &mut self.compressor {
			compressor.process(planar, frames);
		}
		if let Some(equalizer) = &mut self.equalizer {
			equalizer.process(planar, frames);
		}
	}
}

const WSOLA_WINDOW: f64 = 0.042;
const WSOLA_TOLERANCE: f64 = 0.012;
const WSOLA_STRIDE: usize = 4;

/// Streaming WSOLA time stretcher (changes tempo without changing pitch).
pub struct TimeStretcher {
	channels: usize,
	speed: f64,
	size: usize,
	hop: usize,
	tolerance: usize,
	window: Vec<f32>,
	input: Vec<Vec<f32>>,
	base: usize,
	length: usize,
	output: Vec<Vec<f32>>,
	out_base: usize,
	laid: usize,
	previous: Option<usize>,
}

impl TimeStretcher {
	pub fn new(channels: usize, sample_rate: f64, speed: f64) -> Self {
		let channels = channels.max(1);
		let sample_rate = if sample_rate.is_finite() && sample_rate > 0.0 {
			sample_rate
		} else {
			48_000.0
		};
		let speed = if speed.is_finite() && speed > 0.0 { speed } else { 1.0 };
		let size = ((WSOLA_WINDOW * sample_rate).round() as usize & !1).max(64);
		let hop = size / 2;
		let tolerance = (WSOLA_TOLERANCE * sample_rate).round() as usize;
		let window: Vec<f32> = (0..size)
			.map(|n| (0.5 - 0.5 * (TAU * n as f64 / size as f64).cos()) as f32)
			.collect();
		let input = (0..channels).map(|_| vec![0.0_f32; size * 8]).collect();
		let output = (0..channels).map(|_| vec![0.0_f32; size * 8]).collect();
		Self {
			channels,
			speed,
			size,
			hop,
			tolerance,
			window,
			input,
			base: 0,
			length: 0,
			output,
			out_base: 0,
			laid: 0,
			previous: None,
		}
	}

	pub fn push(&mut self, planar: &[f32], frames: usize) -> (Vec<f32>, usize) {
		self.append(planar, frames);
		self.lay(false);
		self.take(false)
	}

	pub fn flush(&mut self) -> (Vec<f32>, usize) {
		self.lay(true);
		self.take(true)
	}

	fn append(&mut self, planar: &[f32], frames: usize) {
		if frames == 0 || self.channels == 0 {
			return;
		}
		if self.length + frames > self.input[0].len() {
			let grown = (self.input[0].len() * 2).max(self.length + frames);
			for channel in &mut self.input {
				channel.resize(grown, 0.0);
			}
		}
		for (c, channel) in self.input.iter_mut().enumerate().take(self.channels) {
			channel[self.length..self.length + frames].copy_from_slice(&planar[c * frames..(c + 1) * frames]);
		}
		self.length += frames;
	}

	fn best_start(&self, ideal: usize, ending: bool) -> usize {
		let Some(previous) = self.previous else {
			return ideal;
		};
		let natural = previous + self.hop;
		let available_end = (self.base + self.length).saturating_sub(self.size);
		let low = self.base.max(ideal.saturating_sub(self.tolerance));
		let high = (ideal + self.tolerance).min(available_end);
		if high <= low || ending {
			return ideal.clamp(self.base, available_end.max(self.base));
		}

		let step = WSOLA_STRIDE * 2;
		let nat_base = natural.saturating_sub(self.base);
		let mut best = ideal;
		let mut best_score = f32::NEG_INFINITY;

		if self.channels == 1 {
			let ch = &self.input[0];
			let mut start = low;
			while start <= high {
				let s_base = start - self.base;
				let mut score = 0.0_f32;
				let mut energy = 1e-9_f32;
				let mut n = 0;
				while n < self.size {
					let a = ch.get(nat_base + n).copied().unwrap_or(0.0);
					let b = ch.get(s_base + n).copied().unwrap_or(0.0);
					score += a * b;
					energy += b * b;
					n += step;
				}
				let normalised = score / energy.sqrt();
				if normalised > best_score {
					best_score = normalised;
					best = start;
				}
				start += WSOLA_STRIDE;
			}
		} else {
			let mut start = low;
			while start <= high {
				let s_base = start - self.base;
				let mut score = 0.0_f32;
				let mut energy = 1e-9_f32;
				let mut n = 0;
				while n < self.size {
					let mut a = 0.0_f32;
					let mut b = 0.0_f32;
					for ch in &self.input {
						a += ch.get(nat_base + n).copied().unwrap_or(0.0);
						b += ch.get(s_base + n).copied().unwrap_or(0.0);
					}
					score += a * b;
					energy += b * b;
					n += step;
				}
				let normalised = score / energy.sqrt();
				if normalised > best_score {
					best_score = normalised;
					best = start;
				}
				start += WSOLA_STRIDE;
			}
		}
		best
	}

	fn lay(&mut self, ending: bool) {
		loop {
			let ideal = (self.laid as f64 * self.hop as f64 * self.speed).round() as usize;
			let needed = ideal + self.tolerance + self.size;
			let available = self.base + self.length;
			if !ending && needed > available {
				break;
			}
			if ending && ideal >= available {
				break;
			}
			let start = self.best_start(ideal, ending || needed > available);
			let at = self.laid * self.hop - self.out_base;
			self.ensure_output(at + self.size);
			let src_offset = start.saturating_sub(self.base);
			let copy_len = self.size.min(self.input[0].len().saturating_sub(src_offset));
			for c in 0..self.channels {
				let from = &self.input[c][src_offset..src_offset + copy_len];
				let to = &mut self.output[c][at..at + copy_len];
				for ((dst, &src), &w) in to.iter_mut().zip(from.iter()).zip(self.window.iter()) {
					*dst += src * w;
				}
			}
			self.previous = Some(start);
			self.laid += 1;
			self.drop_input();
		}
	}

	fn ensure_output(&mut self, frames: usize) {
		if frames <= self.output[0].len() {
			return;
		}
		let grown = (self.output[0].len() * 2).max(frames);
		for channel in &mut self.output {
			channel.resize(grown, 0.0);
		}
	}

	fn drop_input(&mut self) {
		let next_ideal = (self.laid as f64 * self.hop as f64 * self.speed).round() as usize;
		let prev_nat = self.previous.unwrap_or(0) + self.hop;
		let keep_from = next_ideal.saturating_sub(self.tolerance).min(prev_nat).saturating_sub(1);
		let drop = keep_from.saturating_sub(self.base);
		if drop < self.size * 4 {
			return;
		}
		let drop = drop.min(self.length);
		for channel in &mut self.input {
			channel.copy_within(drop..self.length, 0);
		}
		self.base += drop;
		self.length -= drop;
	}

	fn take(&mut self, ending: bool) -> (Vec<f32>, usize) {
		let final_end = if ending {
			(self.laid + 1) * self.hop
		} else {
			self.laid * self.hop
		};
		let frames = final_end.saturating_sub(self.out_base);
		let mut data = vec![0.0_f32; frames * self.channels];
		for (c, channel) in self.output.iter_mut().enumerate().take(self.channels) {
			let take_len = frames.min(channel.len());
			data[c * frames..c * frames + take_len].copy_from_slice(&channel[..take_len]);
			let len = channel.len();
			if take_len < len {
				channel.copy_within(take_len..len, 0);
				channel[len - take_len..].fill(0.0);
			} else {
				channel.fill(0.0);
			}
		}
		self.out_base += frames;
		(data, frames)
	}
}

/// Streaming 4-point Catmull-Rom resampler.
pub struct Resampler {
	channels: usize,
	factor: f64,
	tail: Vec<Vec<f32>>,
	position: f64,
}

impl Resampler {
	pub fn new(channels: usize, factor: f64) -> Self {
		Self {
			channels,
			factor,
			tail: (0..channels).map(|_| vec![0.0_f32; 3]).collect(),
			position: 3.0,
		}
	}

	pub fn push(&mut self, planar: &[f32], frames: usize) -> (Vec<f32>, usize) {
		if self.channels == 0 {
			return (Vec::new(), 0);
		}
		let kept = self.tail[0].len();
		let length = kept + frames;
		let mut joined: Vec<Vec<f32>> = Vec::with_capacity(self.channels);
		for c in 0..self.channels {
			let mut ch = Vec::with_capacity(length);
			ch.extend_from_slice(&self.tail[c]);
			ch.extend_from_slice(&planar[c * frames..(c + 1) * frames]);
			joined.push(ch);
		}
		let count = if length >= 3 && self.position <= (length - 3) as f64 {
			(((length - 3) as f64 - self.position) / self.factor).floor() as usize + 1
		} else {
			0
		};
		let mut output = vec![0.0_f32; count * self.channels];
		for (c, channel) in joined.iter().enumerate() {
			let out = &mut output[c * count..(c + 1) * count];
			for (i, dst) in out.iter_mut().enumerate() {
				let at = self.position + i as f64 * self.factor;
				let k = at.floor() as usize;
				let t = (at - k as f64) as f32;
				let p0 = k.checked_sub(1).and_then(|idx| channel.get(idx)).copied().unwrap_or(0.0);
				let p1 = channel.get(k).copied().unwrap_or(0.0);
				let p2 = channel.get(k + 1).copied().unwrap_or(0.0);
				let p3 = channel.get(k + 2).copied().unwrap_or(0.0);
				*dst = p1
					+ 0.5
						* t * (p2 - p0
						+ t * (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3 + t * (3.0 * (p1 - p2) + p3 - p0)));
			}
		}
		let next = self.position + count as f64 * self.factor;
		let keep_from = (next.floor() as isize - 1).clamp(0, length as isize) as usize;
		for c in 0..self.channels {
			self.tail[c].clear();
			self.tail[c].extend_from_slice(&joined[c][keep_from..]);
		}
		self.position = next - keep_from as f64;
		(output, count)
	}

	pub fn flush(&mut self) -> (Vec<f32>, usize) {
		let zeros = vec![0.0_f32; self.channels * 2];
		self.push(&zeros, 2)
	}
}

/// Independent speed and pitch processor combining `TimeStretcher` and `Resampler`.
pub struct SpeedPitch {
	channels: usize,
	speed: f64,
	stretcher: Option<TimeStretcher>,
	resampler: Option<Resampler>,
	received: usize,
	emitted: usize,
}

impl SpeedPitch {
	pub fn new(channels: usize, sample_rate: f64, speed: f64, semitones: f64) -> Self {
		let factor = 2.0_f64.powf(semitones / 12.0);
		let tempo = speed / factor;
		let stretcher = ((tempo - 1.0).abs() > 1e-6).then(|| TimeStretcher::new(channels, sample_rate, tempo));
		let resampler = ((factor - 1.0).abs() > 1e-6).then(|| Resampler::new(channels, factor));
		Self {
			channels,
			speed,
			stretcher,
			resampler,
			received: 0,
			emitted: 0,
		}
	}

	pub fn push(&mut self, planar: &[f32], frames: usize) -> (Vec<f32>, usize) {
		let frames = frames.min(planar.len() / self.channels.max(1));
		self.received += frames;
		let (data, frames) = match &mut self.stretcher {
			Some(stretcher) => stretcher.push(planar, frames),
			None => (planar[..frames * self.channels].to_vec(), frames),
		};
		let (out, out_frames) = match &mut self.resampler {
			Some(resampler) => resampler.push(&data, frames),
			None => (data, frames),
		};
		self.emitted += out_frames;
		(out, out_frames)
	}

	pub fn flush(&mut self) -> (Vec<f32>, usize) {
		let (rest, rest_frames) = self.drain();
		let total_wanted = (self.received as f64 / self.speed).round() as usize;
		let wanted = total_wanted.saturating_sub(self.emitted);
		if rest_frames <= wanted {
			self.emitted += rest_frames;
			return (rest, rest_frames);
		}
		let mut data = vec![0.0_f32; wanted * self.channels];
		for c in 0..self.channels {
			data[c * wanted..(c + 1) * wanted].copy_from_slice(&rest[c * rest_frames..c * rest_frames + wanted]);
		}
		self.emitted += wanted;
		(data, wanted)
	}

	fn drain(&mut self) -> (Vec<f32>, usize) {
		let Some(stretcher) = &mut self.stretcher else {
			return match &mut self.resampler {
				Some(resampler) => resampler.flush(),
				None => (Vec::new(), 0),
			};
		};
		let (rest, rest_frames) = stretcher.flush();
		let Some(resampler) = &mut self.resampler else {
			return (rest, rest_frames);
		};
		let (last, last_frames) = resampler.push(&rest, rest_frames);
		let (end, end_frames) = resampler.flush();
		let frames = last_frames + end_frames;
		let mut data = vec![0.0_f32; frames * self.channels];
		for c in 0..self.channels {
			data[c * frames..c * frames + last_frames]
				.copy_from_slice(&last[c * last_frames..(c + 1) * last_frames]);
			data[c * frames + last_frames..c * frames + frames]
				.copy_from_slice(&end[c * end_frames..(c + 1) * end_frames]);
		}
		(data, frames)
	}
}

/// Applies 16-bit triangular PDF dither in place using a fast xorshift32 PRNG.
pub fn apply_tpdf_dither(samples: &mut [f32], mut state: u32) -> u32 {
	if state == 0 {
		state = 0x6d2b_79f5;
	}
	const SCALE: f32 = (1.0 / 4_294_967_296.0) * (1.0 / 32_768.0);
	for sample in samples.iter_mut() {
		state ^= state << 13;
		state ^= state >> 17;
		state ^= state << 5;
		let r1 = state;
		state ^= state << 13;
		state ^= state >> 17;
		state ^= state << 5;
		let r2 = state;
		*sample += (r1 as f32 - r2 as f32) * SCALE;
	}
	state
}

#[cfg(test)]
mod tests {
	use super::*;

	const RATE: usize = 48_000;

	fn tone(seconds: usize, freq: f64) -> Vec<f32> {
		(0..seconds * RATE)
			.map(|n| (TAU * freq * n as f64 / RATE as f64).sin() as f32)
			.collect()
	}

	fn frequency_of(signal: &[f32]) -> f64 {
		let from = signal.len() / 5;
		let to = signal.len() * 4 / 5;
		let middle = &signal[from..to];
		let crossings = middle.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count();
		crossings as f64 * RATE as f64 / middle.len() as f64
	}

	#[test]
	fn equalizer_boosts_centre_frequency() {
		let mut data = tone(1, 1000.0);
		let mut eq = Equalizer::new(&[0.0, 0.0, 6.0, 0.0, 0.0], 1, RATE as f64).unwrap();
		eq.process(&mut data, RATE);
		let tail = &data[RATE / 2..];
		let rms = (tail.iter().map(|&v| f64::from(v) * f64::from(v)).sum::<f64>() / tail.len() as f64).sqrt();
		let db = 20.0 * (rms * SQRT_2).log10();
		assert!((db - 6.0).abs() < 0.2, "got {db} dB");
	}

	#[test]
	fn compressor_reduces_dynamic_range() {
		let mut signal: Vec<f32> = (0..2 * RATE)
			.map(|n| {
				let amp = if n < RATE { 0.8 } else { 0.1 };
				(amp * (TAU * 220.0 * n as f64 / RATE as f64).sin()) as f32
			})
			.collect();
		let peak_db = |s: &[f32], from: usize, to: usize| {
			let p = s[from..to].iter().map(|v| v.abs()).fold(0.0_f32, f32::max);
			20.0 * f64::from(p).log10()
		};
		let before = peak_db(&signal, RATE / 2, RATE) - peak_db(&signal, RATE * 3 / 2, 2 * RATE);
		let mut comp = Compressor::new(1, RATE as f64, -20.0, 5.0, 5.6);
		comp.process(&mut signal, 2 * RATE);
		let after = peak_db(&signal, RATE / 2, RATE) - peak_db(&signal, RATE * 3 / 2, 2 * RATE);
		assert!(after < before - 6.0, "before={before}, after={after}");
	}

	#[test]
	fn time_stretcher_preserves_pitch_and_scales_duration() {
		let input = tone(3, 440.0);
		let mut stretcher = TimeStretcher::new(1, RATE as f64, 1.5);
		let mut out = Vec::new();
		for chunk in input.chunks(1024) {
			let (part, _) = stretcher.push(chunk, chunk.len());
			out.extend_from_slice(&part);
		}
		let (tail, _) = stretcher.flush();
		out.extend_from_slice(&tail);
		let secs = out.len() as f64 / RATE as f64;
		assert!((secs - 2.0).abs() < 0.1, "secs={secs}");
		let freq = frequency_of(&out);
		assert!((430.0..450.0).contains(&freq), "freq={freq}");
	}

	#[test]
	fn speed_pitch_shifts_pitch_and_duration_independently() {
		let input = tone(3, 440.0);
		let mut sp = SpeedPitch::new(1, RATE as f64, 1.5, 3.0);
		let mut out = Vec::new();
		for chunk in input.chunks(1024) {
			let (part, _) = sp.push(chunk, chunk.len());
			out.extend_from_slice(&part);
		}
		let (tail, _) = sp.flush();
		out.extend_from_slice(&tail);
		let secs = out.len() as f64 / RATE as f64;
		assert!((secs - 2.0).abs() < 0.1, "secs={secs}");
		let expected = 440.0 * 2.0_f64.powf(3.0 / 12.0);
		let freq = frequency_of(&out);
		assert!((freq - expected).abs() < expected * 0.03, "freq={freq}, expected={expected}");
	}
}
