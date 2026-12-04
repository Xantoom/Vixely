//! Audio files browsers can't read directly:
//!
//! - AIFF is the Mac's WAV: the same PCM, stored big-endian, with the sample rate as an 80-bit
//!   float. Its sound data only needs a WAV header in front and its bytes swapped.
//! - Apple Lossless (ALAC, in MP4/M4A/MOV/MKV) is decoded packet-by-packet from Mediabunny into
//!   planar `f32` audio, using O(1) memory regardless of file length.

use symphonia::core::audio::{Audio, GenericAudioBufferRef};
use symphonia::core::codecs::audio::well_known::CODEC_ID_ALAC;
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::packet::Packet;
use symphonia::core::units::{Duration, Timestamp};
use symphonia::default::codecs::AlacDecoder;

const PCM: u16 = 1;
const IEEE_FLOAT: u16 = 3;
const ALAW: u16 = 6;
const MULAW: u16 = 7;

/// How the bytes of AIFF sound data become WAV sound data.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reorder {
	/// Already as WAV wants it.
	None,
	/// Each sample's bytes reversed: samples of this many bytes.
	Swap(u8),
	/// 8-bit samples: signed in AIFF, unsigned in WAV.
	Unsign,
}

#[derive(Debug, PartialEq)]
pub struct AiffFormat {
	pub channels: u16,
	pub rate: u32,
	pub bits: u16,
	pub tag: u16,
	pub reorder: Reorder,
}

/// An IEEE 754 80-bit extended float, as AIFF writes its sample rate.
fn extended(b: &[u8]) -> f64 {
	let exponent = i32::from(u16::from_be_bytes([b[0], b[1]]) & 0x7FFF);
	let mantissa = u64::from_be_bytes([b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9]]);
	if exponent == 0 && mantissa == 0 {
		return 0.0;
	}
	mantissa as f64 * 2f64.powi(exponent - 16383 - 63)
}

/// Reads the COMM chunk of an AIFF (`compressed` false) or AIFF-C file.
pub fn aiff_format(comm: &[u8], compressed: bool) -> Result<AiffFormat, String> {
	if comm.len() < 18 {
		return Err("AIFF: COMM chunk too short".into());
	}
	let channels = u16::from_be_bytes([comm[0], comm[1]]);
	let bits = u16::from_be_bytes([comm[6], comm[7]]);
	let rate = extended(&comm[8..18]).round();
	if channels == 0 || !(1.0..=1_000_000.0).contains(&rate) {
		return Err("AIFF: bad channel count or sample rate".into());
	}
	let kind = if compressed {
		comm.get(18..22).ok_or("AIFF-C: no compression type")?
	} else {
		b"NONE"
	};
	let bytes = bits.div_ceil(8);
	let (tag, bits, reorder) = match kind {
		b"NONE" | b"twos" if bytes == 1 => (PCM, 8, Reorder::Unsign),
		b"NONE" | b"twos" if (2..=4).contains(&bytes) => (PCM, bytes * 8, Reorder::Swap(bytes as u8)),
		b"sowt" if (2..=4).contains(&bytes) => (PCM, bytes * 8, Reorder::None),
		b"raw " if bytes == 1 => (PCM, 8, Reorder::None),
		b"fl32" | b"FL32" => (IEEE_FLOAT, 32, Reorder::Swap(4)),
		b"fl64" | b"FL64" => (IEEE_FLOAT, 64, Reorder::Swap(8)),
		b"ulaw" | b"ULAW" => (MULAW, 8, Reorder::None),
		b"alaw" | b"ALAW" => (ALAW, 8, Reorder::None),
		other => {
			return Err(format!(
				"AIFF-C: {} audio is not supported",
				String::from_utf8_lossy(other).trim()
			));
		}
	};
	Ok(AiffFormat {
		channels,
		rate: rate as u32,
		bits,
		tag,
		reorder,
	})
}

/// A WAV header for `data_length` bytes of sound data, followed by `trailing` bytes of other
/// chunks (padding included).
pub fn wav_header(channels: u16, rate: u32, bits: u16, tag: u16, data_length: u32, trailing: u32) -> Vec<u8> {
	let block = channels.saturating_mul(bits.div_ceil(8));
	let riff_size = 36u32
		.saturating_add(data_length)
		.saturating_add(data_length % 2)
		.saturating_add(trailing);
	let byte_rate = rate.saturating_mul(u32::from(block));
	let mut out = Vec::with_capacity(44);
	out.extend(b"RIFF");
	out.extend(riff_size.to_le_bytes());
	out.extend(b"WAVEfmt ");
	out.extend(16u32.to_le_bytes());
	out.extend(tag.to_le_bytes());
	out.extend(channels.to_le_bytes());
	out.extend(rate.to_le_bytes());
	out.extend(byte_rate.to_le_bytes());
	out.extend(block.to_le_bytes());
	out.extend(bits.to_le_bytes());
	out.extend(b"data");
	out.extend(data_length.to_le_bytes());
	out
}

/// Reorders sound data in place, `data` holding whole samples.
pub fn reorder(data: &mut [u8], reorder: Reorder) {
	match reorder {
		Reorder::None => {}
		Reorder::Swap(width) => {
			for sample in data.chunks_exact_mut(usize::from(width)) {
				sample.reverse();
			}
		}
		Reorder::Unsign => {
			for byte in data {
				*byte ^= 0x80;
			}
		}
	}
}

/// Packet-by-packet Apple Lossless decoder, outputting planar `f32` samples.
pub struct AlacStream {
	decoder: AlacDecoder,
	channels: u16,
	rate: u32,
	bits: u16,
}

impl AlacStream {
	/// Creates a decoder from the ALAC magic cookie (24/48 bytes, optionally prefixed by a `frma`
	/// or `alac` atom header).
	pub fn new(cookie: &[u8]) -> Result<Self, String> {
		let failed = |error: SymphoniaError| format!("ALAC: {error}");
		let mut params = AudioCodecParameters::new();
		params.for_codec(CODEC_ID_ALAC).with_extra_data(cookie.to_vec().into_boxed_slice());
		let decoder = AlacDecoder::try_new(&params, &AudioDecoderOptions::default()).map_err(failed)?;
		// Locate the 24-byte ALACSpecificConfig after any optional `frma`/`alac` atom headers.
		let mut cfg = cookie;
		if cfg.len() >= 12 && &cfg[4..8] == b"frma" {
			cfg = &cfg[12..];
		}
		if cfg.len() >= 12 && &cfg[4..8] == b"alac" {
			cfg = &cfg[12..];
		}
		if cfg.len() < 24 {
			return Err("ALAC: magic cookie too short".into());
		}
		let bits = u16::from(cfg[5]);
		let channels = u16::from(cfg[9]);
		let rate = u32::from_be_bytes([cfg[20], cfg[21], cfg[22], cfg[23]]);
		Ok(Self {
			decoder,
			channels,
			rate,
			bits,
		})
	}

	pub fn channels(&self) -> u16 {
		self.channels
	}

	pub fn rate(&self) -> u32 {
		self.rate
	}

	pub fn bits(&self) -> u16 {
		self.bits
	}

	/// Decodes one ALAC access unit into planar `f32` samples (`[ch0..., ch1...]`).
	pub fn decode(&mut self, packet_bytes: &[u8]) -> Result<Vec<f32>, String> {
		let packet = Packet::new(0, Timestamp::ZERO, Duration::ZERO, packet_bytes);
		let buffer = match self.decoder.decode(&packet) {
			Ok(GenericAudioBufferRef::S32(buffer)) => buffer,
			Ok(_) => return Err("ALAC: unexpected sample format".into()),
			Err(SymphoniaError::DecodeError(_)) => return Ok(Vec::new()),
			Err(error) => return Err(format!("ALAC: {error}")),
		};
		let frames = buffer.frames();
		let planes: Vec<&[i32]> = buffer.iter_planes().collect();
		let mut out = Vec::with_capacity(frames * planes.len());
		const SCALE: f32 = 1.0 / 2_147_483_648.0;
		for plane in planes {
			out.extend(plane[..frames].iter().map(|&sample| sample as f32 * SCALE));
		}
		Ok(out)
	}

	pub fn reset(&mut self) {
		self.decoder.reset();
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn comm(channels: u16, frames: u32, bits: u16, rate_extended: [u8; 10], kind: &[u8]) -> Vec<u8> {
		let mut out = channels.to_be_bytes().to_vec();
		out.extend(frames.to_be_bytes());
		out.extend(bits.to_be_bytes());
		out.extend(rate_extended);
		out.extend(kind);
		out
	}

	/// 44100 as an 80-bit float.
	const RATE_44100: [u8; 10] = [0x40, 0x0E, 0xAC, 0x44, 0, 0, 0, 0, 0, 0];

	#[test]
	fn reads_aiff_formats() {
		assert_eq!(extended(&RATE_44100), 44100.0);
		let format = aiff_format(&comm(2, 10, 16, RATE_44100, b""), false).unwrap();
		assert_eq!(
			format,
			AiffFormat {
				channels: 2,
				rate: 44100,
				bits: 16,
				tag: PCM,
				reorder: Reorder::Swap(2)
			}
		);
		assert_eq!(
			aiff_format(&comm(1, 10, 24, RATE_44100, b"sowt"), true)
				.unwrap()
				.reorder,
			Reorder::None
		);
		assert_eq!(
			aiff_format(&comm(1, 10, 32, RATE_44100, b"fl32"), true).unwrap().tag,
			IEEE_FLOAT
		);
		assert_eq!(
			aiff_format(&comm(1, 10, 8, RATE_44100, b""), false).unwrap().reorder,
			Reorder::Unsign
		);
		assert!(aiff_format(&comm(1, 10, 16, RATE_44100, b"ima4"), true).is_err());
	}

	#[test]
	fn reorders_samples() {
		let mut data = [1, 2, 3, 4, 5, 6];
		reorder(&mut data, Reorder::Swap(3));
		assert_eq!(data, [3, 2, 1, 6, 5, 4]);
		let mut data = [0x00, 0xFF];
		reorder(&mut data, Reorder::Unsign);
		assert_eq!(data, [0x80, 0x7F]);
	}

	#[test]
	fn writes_wav_headers() {
		let header = wav_header(2, 48000, 24, PCM, 600, 20);
		assert_eq!(header.len(), 44);
		assert_eq!(&header[0..4], b"RIFF");
		assert_eq!(u32::from_le_bytes(header[4..8].try_into().unwrap()), 656);
		assert_eq!(u16::from_le_bytes([header[32], header[33]]), 6);
		assert_eq!(u32::from_le_bytes(header[40..44].try_into().unwrap()), 600);
	}
}
