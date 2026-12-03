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
