//! Image encoders. Every function takes straight (not premultiplied) sRGB RGBA pixels, row by
//! row from the top, and returns the encoded file.

use rgb::FromSlice;

#[derive(Debug)]
pub struct EncodeError(pub String);

impl std::fmt::Display for EncodeError {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		f.write_str(&self.0)
	}
}

fn fail(error: impl std::fmt::Display) -> EncodeError {
	EncodeError(error.to_string())
}

fn check_size(rgba: &[u8], width: u32, height: u32) -> Result<(), EncodeError> {
	let expected = (width as usize)
		.checked_mul(height as usize)
		.and_then(|pixels| pixels.checked_mul(4));
	if width == 0 || height == 0 || expected != Some(rgba.len()) {
		return Err(EncodeError(format!(
			"expected {width}×{height} RGBA pixels, got {} bytes",
			rgba.len()
		)));
	}
	Ok(())
}

/// JPEG with jpegli. Chroma is kept at full resolution from quality 90, where subsampling
/// starts to show on edges and text; below that, 4:2:0 gives smaller files.
pub fn jpeg(rgba: &[u8], width: u32, height: u32, quality: f32, exif: &[u8]) -> Result<Vec<u8>, EncodeError> {
	use zenjpeg::encoder::{ChromaSubsampling, EncoderConfig, PixelLayout, Unstoppable};
	check_size(rgba, width, height)?;
	let subsampling = if quality >= 90.0 {
		ChromaSubsampling::None
	} else {
		ChromaSubsampling::Quarter
	};
	let config = EncoderConfig::ycbcr(quality.clamp(1.0, 100.0), subsampling)
		.progressive(true)
		.auto_optimize(true);
	let mut encoder = config
		.encode_from_bytes(width, height, PixelLayout::Rgbx8Srgb)
		.map_err(fail)?;
	encoder.push_packed(rgba, Unstoppable).map_err(fail)?;
	let jpeg = encoder.finish().map_err(fail)?;
	Ok(embed_jpeg_exif(jpeg, exif))
}

/// Inserts an EXIF APP1 segment after SOI and any JFIF APP0 segment. EXIF too large for one
/// segment (64 KiB) is left out rather than split, which few readers support.
fn embed_jpeg_exif(jpeg: Vec<u8>, exif: &[u8]) -> Vec<u8> {
	if exif.is_empty() || exif.len() + 8 > u16::MAX as usize || !jpeg.starts_with(&[0xFF, 0xD8]) {
		return jpeg;
	}
	let mut at = 2;
	if jpeg.len() >= 6 && jpeg.get(2..4) == Some(&[0xFF, 0xE0]) {
		let length = u16::from_be_bytes([jpeg[4], jpeg[5]]) as usize;
		if let Some(end) = 4usize.checked_add(length)
			&& end <= jpeg.len()
		{
			at = end;
		}
	}
	let mut segment = vec![0xFF, 0xE1];
	segment.extend_from_slice(&((exif.len() + 8) as u16).to_be_bytes());
	segment.extend_from_slice(b"Exif\0\0");
	segment.extend_from_slice(exif);
	let mut out = Vec::with_capacity(jpeg.len() + segment.len());
	out.extend_from_slice(&jpeg[..at]);
	out.extend_from_slice(&segment);
	out.extend_from_slice(&jpeg[at..]);
	out
}

fn is_opaque(rgba: &[u8]) -> bool {
	rgba.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 255)
}

/// Strips the alpha channel from an opaque RGBA buffer in a single exact allocation.
fn rgba_to_rgb(rgba: &[u8]) -> Vec<u8> {
	let mut rgb = Vec::with_capacity((rgba.len() / 4) * 3);
	for p in rgba.as_chunks::<4>().0 {
		rgb.extend_from_slice(&[p[0], p[1], p[2]]);
	}
	rgb
}

/// PNG. With `lossy_quality` set (1 to 100), colours are reduced to a palette of at most 256 by
/// libimagequant, with dithering: typically 60 to 80 % smaller and hard to tell apart. Either way
/// oxipng directly encodes and searches for the smallest lossless encoding of the result.
pub fn png(
	rgba: &[u8],
	width: u32,
	height: u32,
	lossy_quality: Option<u8>,
	exif: &[u8],
) -> Result<Vec<u8>, EncodeError> {
	check_size(rgba, width, height)?;
	let mut raw = match lossy_quality {
		None => {
			let opaque = is_opaque(rgba);
			let (color_type, data) = if opaque {
				(oxipng::ColorType::RGB { transparent_color: None }, rgba_to_rgb(rgba))
			} else {
				(oxipng::ColorType::RGBA, rgba.to_vec())
			};
			oxipng::RawImage::new(width, height, color_type, oxipng::BitDepth::Eight, data).map_err(fail)?
		}
		Some(quality) => {
			let mut attributes = imagequant::new();
			attributes.set_quality(0, quality.min(100)).map_err(fail)?;
			attributes.set_speed(3).map_err(fail)?;
			let pixels: Vec<imagequant::RGBA> = rgba.as_rgba().to_vec();
			let mut image = attributes
				.new_image(pixels, width as usize, height as usize, 0.0)
				.map_err(fail)?;
			let mut result = attributes.quantize(&mut image).map_err(fail)?;
			result.set_dithering_level(1.0).map_err(fail)?;
			let (palette, indices) = result.remapped(&mut image).map_err(fail)?;
			let oxipng_palette: Vec<oxipng::RGBA8> = palette
				.into_iter()
				.map(|c| oxipng::RGBA8::new(c.r, c.g, c.b, c.a))
				.collect();
			oxipng::RawImage::new(
				width,
				height,
				oxipng::ColorType::Indexed {
					palette: oxipng_palette,
				},
				oxipng::BitDepth::Eight,
				indices,
			)
			.map_err(fail)?
		}
	};
	if !exif.is_empty() {
		raw.add_png_chunk(*b"eXIf", exif.to_vec());
	}
	let mut options = oxipng::Options::from_preset(2);
	if !exif.is_empty() {
		options.strip = oxipng::StripChunks::None;
	}
	raw.create_optimized_png(&options).map_err(fail)
}

/// WebP. Quality 100 encodes losslessly. Method 4 is libwebp's default balance of speed and size.
/// An opaque picture goes through as RGB, so the file carries no alpha channel.
pub fn webp(rgba: &[u8], width: u32, height: u32, quality: f32, exif: &[u8]) -> Result<Vec<u8>, EncodeError> {
	use zenwebp::{EncodeRequest, LosslessConfig, LossyConfig, PixelLayout};
	check_size(rgba, width, height)?;
	let quality = quality.clamp(1.0, 100.0);
	let rgb: Vec<u8>;
	let (pixels, layout) = if is_opaque(rgba) {
		rgb = rgba_to_rgb(rgba);
		(&rgb[..], PixelLayout::Rgb8)
	} else {
		(rgba, PixelLayout::Rgba8)
	};
	let lossless = LosslessConfig::new().with_quality(100.0).with_method(4);
	let lossy = LossyConfig::new().with_quality(quality).with_method(4);
	let request = if quality >= 100.0 {
		EncodeRequest::lossless(&lossless, pixels, layout, width, height)
	} else {
		EncodeRequest::lossy(&lossy, pixels, layout, width, height)
	};
	let request = if exif.is_empty() {
		request
	} else {
		request.with_exif(exif)
	};
	request.encode().map_err(fail)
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

	#[test]
	fn jpeg_is_valid() {
		let (rgba, w, h) = sample();
		let out = jpeg(&rgba, w, h, 85.0, &[]).unwrap();
		assert_eq!(&out[..2], &[0xFF, 0xD8]);
		assert_eq!(&out[out.len() - 2..], &[0xFF, 0xD9]);
	}

	#[test]
	fn png_round_trips_losslessly() {
		let (rgba, w, h) = sample();
		let out = png(&rgba, w, h, None, &[]).unwrap();
		let mut reader = png::Decoder::new(std::io::Cursor::new(out)).read_info().unwrap();
		let mut buf = vec![0; reader.output_buffer_size().unwrap()];
		let info = reader.next_frame(&mut buf).unwrap();
		assert_eq!((info.width, info.height), (w, h));
		assert_eq!(&buf[..info.buffer_size()], &rgba[..]);
	}

	#[test]
	fn lossy_png_uses_a_palette_and_keeps_transparency() {
		let (rgba, w, h) = sample();
		let out = png(&rgba, w, h, Some(80), &[]).unwrap();
		let reader = png::Decoder::new(std::io::Cursor::new(out)).read_info().unwrap();
		assert_eq!(reader.info().color_type, png::ColorType::Indexed);
		assert!(reader.info().trns.is_some());
	}

	#[test]
	fn opaque_png_drops_the_alpha_channel() {
		let (mut rgba, w, h) = sample();
		for pixel in rgba.as_chunks_mut::<4>().0 {
			pixel[3] = 255;
		}
		let out = png(&rgba, w, h, None, &[]).unwrap();
		let reader = png::Decoder::new(std::io::Cursor::new(out)).read_info().unwrap();
		assert_eq!(reader.info().color_type, png::ColorType::Rgb);
	}

	#[test]
	fn webp_round_trips_with_transparency() {
		let (rgba, w, h) = sample();
		for quality in [80.0, 100.0] {
			let out = webp(&rgba, w, h, quality, &[]).unwrap();
			assert_eq!((&out[..4], &out[8..12]), (&b"RIFF"[..], &b"WEBP"[..]));
			let (decoded, dw, dh) = zenwebp::oneshot::decode_rgba(&out).unwrap();
			assert_eq!((dw, dh), (w, h));
			assert_eq!(decoded[3], 0, "the transparent corner stays transparent");
			if quality >= 100.0 {
				// Fully transparent pixels may lose their unseen colour.
				let visible = |pixels: &[u8]| -> Vec<u8> {
					pixels
						.as_chunks::<4>()
						.0
						.iter()
						.filter(|p| p[3] > 0)
						.flatten()
						.copied()
						.collect()
				};
				assert_eq!(visible(&decoded), visible(&rgba), "quality 100 must be lossless");
			}
		}
	}

	#[test]
	fn opaque_webp_is_plain_vp8() {
		let (mut rgba, w, h) = sample();
		for pixel in rgba.as_chunks_mut::<4>().0 {
			pixel[3] = 255;
		}
		let out = webp(&rgba, w, h, 80.0, &[]).unwrap();
		assert_eq!(&out[12..16], b"VP8 ");
	}

	/// A minimal big-endian TIFF with one IFD holding Make = "Vixely".
	fn exif_blob() -> Vec<u8> {
		let mut tiff = b"MM\0\x2a\0\0\0\x08".to_vec();
		tiff.extend_from_slice(&[0, 1]); // one entry
		tiff.extend_from_slice(&[0x01, 0x0F, 0, 2, 0, 0, 0, 7, 0, 0, 0, 26]); // Make, ASCII, 7 bytes at 26
		tiff.extend_from_slice(&[0, 0, 0, 0]); // no next IFD
		tiff.extend_from_slice(b"Vixely\0");
		tiff
	}

	fn make_of(file: &[u8]) -> Option<String> {
		let exif = exif::Reader::new()
			.read_from_container(&mut std::io::Cursor::new(file))
			.ok()?;
		let field = exif.get_field(exif::Tag::Make, exif::In::PRIMARY)?;
		Some(field.display_value().to_string().trim_matches('"').to_owned())
	}

	#[test]
	fn exif_is_embedded_in_jpeg_and_png() {
		let (rgba, w, h) = sample();
		let exif = exif_blob();
		assert_eq!(
			make_of(&jpeg(&rgba, w, h, 85.0, &exif).unwrap()).as_deref(),
			Some("Vixely")
		);
		assert_eq!(
			make_of(&png(&rgba, w, h, None, &exif).unwrap()).as_deref(),
			Some("Vixely")
		);
		assert_eq!(
			make_of(&png(&rgba, w, h, Some(80), &exif).unwrap()).as_deref(),
			Some("Vixely")
		);
		assert_eq!(make_of(&jpeg(&rgba, w, h, 85.0, &[]).unwrap()), None);
	}

	#[test]
	fn rejects_mismatched_buffers() {
		assert!(jpeg(&[0; 12], 2, 2, 80.0, &[]).is_err());
	}
}
