//! Decoders for image formats that browsers can't read themselves.

use crate::encode::EncodeError;

pub struct Decoded {
	pub width: u32,
	pub height: u32,
	/// Straight sRGB RGBA, row by row from the top.
	pub rgba: Vec<u8>,
}

fn fail(error: impl std::fmt::Display) -> EncodeError {
	EncodeError(error.to_string())
}

/// BMP, TIFF and ICO through the `image` crate.
pub fn raster(bytes: &[u8]) -> Result<Decoded, EncodeError> {
	let image = image::load_from_memory(bytes).map_err(fail)?.into_rgba8();
	Ok(Decoded {
		width: image.width(),
		height: image.height(),
		rgba: image.into_raw(),
	})
}

/// JPEG XL through jxl-oxide, converted to sRGB. Only the first frame of an animation is read.
pub fn jxl(bytes: &[u8]) -> Result<Decoded, EncodeError> {
	use jxl_oxide::{EnumColourEncoding, JxlImage, RenderingIntent};
	let mut image = JxlImage::builder().read(bytes).map_err(fail)?;
	image.request_color_encoding(EnumColourEncoding::srgb(RenderingIntent::Relative));
	let render = image.render_frame(0).map_err(fail)?;
	let mut stream = render.stream();
	let (width, height, channels) = (stream.width(), stream.height(), stream.channels() as usize);
	let pixel_count = width as usize * height as usize;
	if channels == 4 {
		// Stream u8 directly into the output RGBA buffer (5x less peak WASM memory than Vec<f32>).
		let mut rgba = vec![0u8; pixel_count * 4];
		stream.write_to_buffer(&mut rgba);
		return Ok(Decoded { width, height, rgba });
	}
	let mut rgba = Vec::with_capacity(pixel_count * 4);
	let mut row = vec![0u8; width as usize * channels];
	while rgba.len() < pixel_count * 4 {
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
