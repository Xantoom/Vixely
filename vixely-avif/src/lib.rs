//! AVIF image encoder, compiled to WebAssembly and loaded on demand in the image codec worker.

use rgb::FromSlice;
use wasm_bindgen::prelude::*;

/// Starts the encoder's thread pool, one Web Worker per thread. Multithreaded build only.
#[cfg(feature = "threads")]
pub use wasm_bindgen_rayon::init_thread_pool;

#[derive(Debug)]
pub struct CodecError(pub String);

impl std::fmt::Display for CodecError {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		f.write_str(&self.0)
	}
}

fn fail(error: impl std::fmt::Display) -> CodecError {
	CodecError(error.to_string())
}

fn check_size(rgba: &[u8], width: u32, height: u32) -> Result<(), CodecError> {
	let expected = (width as usize)
		.checked_mul(height as usize)
		.and_then(|pixels| pixels.checked_mul(4));
	if width == 0 || height == 0 || expected != Some(rgba.len()) {
		return Err(CodecError(format!(
			"expected {width}×{height} RGBA pixels, got {} bytes",
			rgba.len()
		)));
	}
	Ok(())
}

/// AVIF with rav1e. `speed` goes from 1 (slowest, smallest) to 10 (fastest).
pub fn avif(
	rgba: &[u8],
	width: u32,
	height: u32,
	quality: f32,
	speed: u8,
	exif: &[u8],
) -> Result<Vec<u8>, CodecError> {
	check_size(rgba, width, height)?;
	let quality = quality.clamp(1.0, 100.0);
	let image = ravif::Img::new(rgba.as_rgba(), width as usize, height as usize);
	let mut encoder = ravif::Encoder::new()
		.with_quality(quality)
		.with_alpha_quality(quality)
		.with_speed(speed.clamp(1, 10));
	if !exif.is_empty() {
		encoder = encoder.with_exif(exif);
	}
	Ok(encoder.encode_rgba(image).map_err(fail)?.avif_file)
}

#[wasm_bindgen]
pub fn encode_avif(
	rgba: &[u8],
	width: u32,
	height: u32,
	quality: f32,
	speed: u8,
	exif: &[u8],
) -> Result<Vec<u8>, JsError> {
	avif(rgba, width, height, quality, speed, exif).map_err(|error| JsError::new(&error.0))
}

#[cfg(test)]
mod tests {
	use super::*;

	/// A 64×48 gradient with a transparent corner.
	fn sample() -> (Vec<u8>, u32, u32) {
		let (w, h) = (64u32, 48u32);
		let mut rgba = Vec::with_capacity((w * h * 4) as usize);
		for y in 0..h {
			for x in 0..w {
				let alpha = if x < 8 && y < 8 { 0 } else { 255 };
				rgba.extend_from_slice(&[(x * 4) as u8, (y * 5) as u8, 128, alpha]);
			}
		}
		(rgba, w, h)
	}

	/// A minimal big-endian TIFF with one IFD holding Make = "Vixely".
	fn exif_blob() -> Vec<u8> {
		let mut tiff = b"MM\0\x2a\0\0\0\x08".to_vec();
		tiff.extend_from_slice(&[0, 1]);
		tiff.extend_from_slice(&[0x01, 0x0F, 0, 2, 0, 0, 0, 7, 0, 0, 0, 26]);
		tiff.extend_from_slice(&[0, 0, 0, 0]);
		tiff.extend_from_slice(b"Vixely\0");
		tiff
	}

	#[test]
	fn avif_is_valid() {
		let (rgba, w, h) = sample();
		let out = avif(&rgba, w, h, 70.0, 10, &[]).unwrap();
		assert_eq!(&out[4..12], b"ftypavif");
	}

	#[test]
	fn exif_does_not_break_avif() {
		let (rgba, w, h) = sample();
		let exif = exif_blob();
		let avif_file = avif(&rgba, w, h, 70.0, 10, &exif).unwrap();
		assert_eq!(&avif_file[4..12], b"ftypavif");
		assert!(avif_file.windows(6).any(|window| window == b"Vixely"));
	}
}
