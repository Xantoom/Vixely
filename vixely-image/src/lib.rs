//! Image encoders and decoders, compiled to WebAssembly and run in a worker.
//!
//! Loaded only when an image is exported, or opened in a format the browser can't read.

pub mod decode;
pub mod encode;

use wasm_bindgen::prelude::*;

/// Starts the encoders' thread pool, one Web Worker per thread. Multithreaded build only.
#[cfg(feature = "threads")]
pub use wasm_bindgen_rayon::init_thread_pool;

fn js_error(error: encode::EncodeError) -> JsError {
	JsError::new(&error.0)
}

#[wasm_bindgen]
pub fn encode_jpeg(rgba: &[u8], width: u32, height: u32, quality: f32, exif: &[u8]) -> Result<Vec<u8>, JsError> {
	encode::jpeg(rgba, width, height, quality, exif).map_err(js_error)
}

/// `lossy_quality` of 0 encodes losslessly. In every encoder, an empty `exif` embeds none.
#[wasm_bindgen]
pub fn encode_png(rgba: &[u8], width: u32, height: u32, lossy_quality: u8, exif: &[u8]) -> Result<Vec<u8>, JsError> {
	encode::png(rgba, width, height, (lossy_quality > 0).then_some(lossy_quality), exif).map_err(js_error)
}

/// Quality 100 encodes losslessly.
#[wasm_bindgen]
pub fn encode_webp(rgba: &[u8], width: u32, height: u32, quality: f32, exif: &[u8]) -> Result<Vec<u8>, JsError> {
	encode::webp(rgba, width, height, quality, exif).map_err(js_error)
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

/// Decodes BMP, TIFF and ICO. JPEG XL lives in `vixely-image-next`.
#[wasm_bindgen]
pub fn decode_image(bytes: &[u8]) -> Result<DecodedImage, JsError> {
	let decoded = decode::raster(bytes).map_err(js_error)?;
	Ok(DecodedImage {
		width: decoded.width,
		height: decoded.height,
		rgba: decoded.rgba,
	})
}
