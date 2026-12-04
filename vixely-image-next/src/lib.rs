//! AVIF and JPEG XL codecs, compiled to WebAssembly and loaded on demand in the image codec worker.

use rgb::FromSlice;
use wasm_bindgen::prelude::*;

/// Starts the encoders' thread pool, one Web Worker per thread. Multithreaded build only.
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

fn js_error(error: CodecError) -> JsError {
	JsError::new(&error.0)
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

fn is_opaque(rgba: &[u8]) -> bool {
	rgba.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 255)
}

fn rgba_to_rgb(rgba: &[u8]) -> Vec<u8> {
	let mut rgb = Vec::with_capacity((rgba.len() / 4) * 3);
	for p in rgba.as_chunks::<4>().0 {
		rgb.extend_from_slice(&[p[0], p[1], p[2]]);
	}
	rgb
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

/// Maps a JPEG-like quality (1 to 100) to a JPEG XL Butteraugli distance, as libjxl's cjxl does.
/// 100 means lossless.
pub fn jxl_distance(quality: f32) -> f32 {
	let q = quality.clamp(1.0, 100.0);
	if q >= 30.0 {
		0.1 + (100.0 - q) * 0.09
	} else {
		53.0 / 3000.0 * q * q - 23.0 / 20.0 * q + 25.0
	}
}

/// JPEG XL. Quality 100 encodes losslessly. `effort` goes from 1 (fastest) to 9.
///
/// jxl-encoder 0.3.1 writes files that decoders can't read back once the image spans several
/// 256×256 groups, in two cases: lossless with ANS entropy coding, and an alpha channel at lossy
/// effort 3 and above. Lossless therefore uses Huffman coding, and transparent lossy images stay at
/// effort 2. Opaque lossy images, the common case, go through as RGB with every option.
/// `large_tests` guards all of this.
pub fn jxl(
	rgba: &[u8],
	width: u32,
	height: u32,
	quality: f32,
	effort: u8,
	exif: &[u8],
) -> Result<Vec<u8>, CodecError> {
	use jxl_encoder::{ImageMetadata, LosslessConfig, LossyConfig, PixelLayout};
	check_size(rgba, width, height)?;
	let effort = effort.clamp(1, 9);
	let lossless = quality >= 100.0;
	let metadata = if exif.is_empty() {
		ImageMetadata::new()
	} else {
		ImageMetadata::new().with_exif(exif)
	};

	let opaque = is_opaque(rgba);
	let rgb: Vec<u8>;
	let (pixels, layout) = if opaque {
		rgb = rgba_to_rgb(rgba);
		(&rgb[..], PixelLayout::Rgb8)
	} else {
		(rgba, PixelLayout::Rgba8)
	};

	if lossless {
		let config = LosslessConfig::new().with_effort(effort).with_ans(false);
		config
			.encode_request(width, height, layout)
			.with_metadata(&metadata)
			.encode(pixels)
			.map_err(fail)
	} else {
		let effort = if opaque { effort } else { effort.min(2) };
		let config = LossyConfig::new(jxl_distance(quality)).with_effort(effort);
		config
			.encode_request(width, height, layout)
			.with_metadata(&metadata)
			.encode(pixels)
			.map_err(fail)
	}
}

pub struct Decoded {
	pub width: u32,
	pub height: u32,
	/// Straight sRGB RGBA, row by row from the top.
	pub rgba: Vec<u8>,
}

/// Cap decoded JXL pixel count to avoid OOM from crafted headers (100 MP).
const MAX_JXL_PIXELS: usize = 100_000_000;

/// JPEG XL through jxl-oxide, converted to sRGB. Only the first frame of an animation is read.
pub fn decode_jxl_bytes(bytes: &[u8]) -> Result<Decoded, CodecError> {
	use jxl_oxide::{EnumColourEncoding, JxlImage, RenderingIntent};
	let mut image = JxlImage::builder().read(bytes).map_err(fail)?;
	image.request_color_encoding(EnumColourEncoding::srgb(RenderingIntent::Relative));
	let render = image.render_frame(0).map_err(fail)?;
	let mut stream = render.stream();
	let (width, height, channels) = (stream.width(), stream.height(), stream.channels() as usize);
	if width == 0 || height == 0 || channels == 0 {
		return Err(CodecError("invalid JXL dimensions or channel count".into()));
	}
	let pixel_count = (width as usize)
		.checked_mul(height as usize)
		.filter(|&p| p <= MAX_JXL_PIXELS)
		.ok_or_else(|| CodecError("JXL image is too large".into()))?;
	let byte_count = pixel_count
		.checked_mul(4)
		.ok_or_else(|| CodecError("JXL image size overflow".into()))?;
	if channels == 4 {
		// Stream u8 directly into the output RGBA buffer (5x less peak WASM memory than Vec<f32>).
		let mut rgba = vec![0u8; byte_count];
		stream.write_to_buffer(&mut rgba);
		return Ok(Decoded { width, height, rgba });
	}
	let row_len = (width as usize)
		.checked_mul(channels)
		.ok_or_else(|| CodecError("JXL row size overflow".into()))?;
	let mut rgba = Vec::with_capacity(byte_count);
	let mut row = vec![0u8; row_len];
	while rgba.len() < byte_count {
		let written = stream.write_to_buffer(&mut row);
		if written == 0 {
			break;
		}
		for pixel in row[..written].chunks_exact(channels) {
			match channels {
				1 => rgba.extend_from_slice(&[pixel[0], pixel[0], pixel[0], 255]),
				2 => rgba.extend_from_slice(&[pixel[0], pixel[0], pixel[0], pixel[1]]),
				3 => rgba.extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]),
				_ => rgba.extend_from_slice(&[pixel[0], pixel[1], pixel[2], pixel[3]]),
			}
		}
	}
	Ok(Decoded { width, height, rgba })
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
	avif(rgba, width, height, quality, speed, exif).map_err(js_error)
}

#[wasm_bindgen]
pub fn encode_jxl(
	rgba: &[u8],
	width: u32,
	height: u32,
	quality: f32,
	effort: u8,
	exif: &[u8],
) -> Result<Vec<u8>, JsError> {
	jxl(rgba, width, height, quality, effort, exif).map_err(js_error)
}

#[wasm_bindgen]
pub struct DecodedImage {
	pub width: u32,
	pub height: u32,
	rgba: Vec<u8>,
}

#[wasm_bindgen]
impl DecodedImage {
	/// Moves the RGBA pixels out without cloning inside WebAssembly.
	pub fn take_rgba(&mut self) -> Vec<u8> {
		std::mem::take(&mut self.rgba)
	}
}

#[wasm_bindgen]
pub fn decode_jxl(bytes: &[u8]) -> Result<DecodedImage, JsError> {
	let decoded = decode_jxl_bytes(bytes).map_err(js_error)?;
	Ok(DecodedImage {
		width: decoded.width,
		height: decoded.height,
		rgba: decoded.rgba,
	})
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
	fn jxl_round_trips() {
		let (rgba, w, h) = sample();
		for quality in [80.0, 100.0] {
			let out = jxl(&rgba, w, h, quality, 3, &[]).unwrap();
			let decoded = decode_jxl_bytes(&out).unwrap();
			assert_eq!((decoded.width, decoded.height), (w, h));
			if quality >= 100.0 {
				assert_eq!(decoded.rgba, rgba, "quality 100 must be lossless");
			}
		}
	}

	#[test]
	fn jxl_distance_matches_cjxl() {
		assert!((jxl_distance(90.0) - 1.0).abs() < 1e-5);
		assert!((jxl_distance(100.0) - 0.1).abs() < 1e-5);
	}

	#[test]
	fn exif_does_not_break_avif_or_jxl() {
		let (rgba, w, h) = sample();
		let exif = exif_blob();
		let avif_file = avif(&rgba, w, h, 70.0, 10, &exif).unwrap();
		assert_eq!(&avif_file[4..12], b"ftypavif");
		assert!(avif_file.windows(6).any(|window| window == b"Vixely"));
		let jxl_file = jxl(&rgba, w, h, 80.0, 3, &exif).unwrap();
		assert!(decode_jxl_bytes(&jxl_file).is_ok());
	}
}

#[cfg(test)]
mod large_tests {
	/// Larger than one 256×256 group, which is where multi-group code paths start.
	fn image(transparent: bool) -> (Vec<u8>, u32, u32) {
		let (w, h) = (800u32, 500u32);
		let mut rgba = Vec::with_capacity((w * h * 4) as usize);
		for i in 0..(w * h) {
			let alpha = if transparent && i % w < 100 { 0 } else { 255 };
			rgba.extend_from_slice(&[(i % 251) as u8, (i * 3 % 253) as u8, 90, alpha]);
		}
		(rgba, w, h)
	}

	#[test]
	fn jxl_round_trips_multi_group_images() {
		for transparent in [false, true] {
			let (rgba, w, h) = image(transparent);
			for quality in [85.0, 100.0] {
				for effort in [1, 5, 7] {
					let out = super::jxl(&rgba, w, h, quality, effort, &[]).unwrap();
					let decoded = super::decode_jxl_bytes(&out).unwrap_or_else(|e| {
						panic!("transparent {transparent}, quality {quality}, effort {effort}: {e}")
					});
					assert_eq!((decoded.width, decoded.height), (w, h));
					if quality >= 100.0 {
						assert_eq!(decoded.rgba, rgba, "lossless must be exact");
					}
				}
			}
		}
	}
}
