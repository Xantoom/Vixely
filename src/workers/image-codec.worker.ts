/**
 * Runs image codecs off the main thread, so encoding a large AVIF or decoding an iPhone photo
 * never freezes the interface. Each library loads on its first use only: opening a HEIC photo
 * doesn't download the encoders, and exporting doesn't download libheif. Pixel buffers and
 * results are transferred, not copied.
 */
import type { CodecRequest, CodecResponse } from '@/media/image-codec';
import { encodeBmp, encodeTiff } from '@/media/image-formats';
import { createWorkerWasmLoader } from './wasm-loader';

/** Core image codecs (JPEG, PNG, WebP, BMP/TIFF/ICO decode). */
type ImageCodec = Pick<
	typeof import('@/wasm/vixely-image/vixely_image.js'),
	'encode_jpeg' | 'encode_png' | 'encode_webp' | 'decode_image'
>;
/** AVIF encoder, loaded lazily only when exporting AVIF. */
type AvifCodec = Pick<typeof import('@/wasm/vixely-avif/vixely_avif.js'), 'encode_avif'>;
/** JPEG XL encoder and decoder, loaded lazily only when reading or exporting JXL. */
type JxlCodec = Pick<typeof import('@/wasm/vixely-jxl/vixely_jxl.js'), 'encode_jxl' | 'decode_jxl'>;
type LibHeif = Awaited<ReturnType<typeof import('libheif-js/libheif-wasm/libheif-bundle.mjs').default>>;

let libheif: Promise<LibHeif> | null = null;

const loadImageCodec = createWorkerWasmLoader<ImageCodec>({
	label: 'image-codec',
	loadThreaded: async () => import('@/wasm/vixely-image-mt/vixely_image.js'),
	loadSingle: async () => import('@/wasm/vixely-image/vixely_image.js'),
});

const loadAvifCodec = createWorkerWasmLoader<AvifCodec>({
	label: 'image-codec-avif',
	loadThreaded: async () => import('@/wasm/vixely-avif-mt/vixely_avif.js'),
	loadSingle: async () => import('@/wasm/vixely-avif/vixely_avif.js'),
});

const loadJxlCodec = createWorkerWasmLoader<JxlCodec>({
	label: 'image-codec-jxl',
	loadThreaded: async () => import('@/wasm/vixely-jxl-mt/vixely_jxl.js'),
	loadSingle: async () => import('@/wasm/vixely-jxl/vixely_jxl.js'),
});

async function loadLibHeif(): Promise<LibHeif> {
	libheif ??= import('libheif-js/libheif-wasm/libheif-bundle.mjs')
		.then(async (module) => module.default())
		.catch((error: unknown) => {
			libheif = null;
			throw error;
		});
	return libheif;
}

interface Result {
	bytes: Uint8Array;
	width?: number;
	height?: number;
}

/** Cap decoded HEIF dimensions to avoid multi-GB allocations from crafted headers (100 MP). */
const MAX_HEIF_PIXELS = 100_000_000;

async function decodeHeic(bytes: Uint8Array): Promise<Result> {
	const lib = await loadLibHeif();
	const images = new lib.HeifDecoder().decode(bytes);
	try {
		const [primary] = images;
		if (!primary) throw new Error('No image in this HEIF file');
		const width = primary.get_width();
		const height = primary.get_height();
		if (width <= 0 || height <= 0 || width * height > MAX_HEIF_PIXELS) {
			throw new Error('HEIF image dimensions are invalid or too large');
		}
		const decoded = await new Promise<Uint8ClampedArray<ArrayBuffer>>((resolve, reject) => {
			primary.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (result) => {
				if (result) resolve(result.data);
				else reject(new Error('HEIF decoding failed'));
			});
		});
		return { bytes: new Uint8Array(decoded.buffer), width, height };
	} finally {
		for (const image of images) image.free();
	}
}

async function run(request: CodecRequest): Promise<Result> {
	if (request.op === 'decode-heic') return decodeHeic(request.bytes);
	if (request.op === 'decode') {
		if (request.format === 'jxl') {
			const codec = await loadJxlCodec(false);
			const decoded = codec.decode_jxl(request.bytes);
			try {
				return { bytes: decoded.take_rgba(), width: decoded.width, height: decoded.height };
			} finally {
				decoded.free();
			}
		}
		const codec = await loadImageCodec(false);
		const decoded = codec.decode_image(request.bytes);
		try {
			return { bytes: decoded.take_rgba(), width: decoded.width, height: decoded.height };
		} finally {
			decoded.free();
		}
	}
	const { rgba, width, height, quality, exif } = request;
	switch (request.format) {
		case 'bmp':
			return { bytes: encodeBmp(rgba, width, height) };
		case 'tiff':
			return { bytes: encodeTiff(rgba, width, height) };
		case 'avif': {
			const codec = await loadAvifCodec(true);
			return { bytes: codec.encode_avif(rgba, width, height, quality, request.speed, exif) };
		}
		case 'jxl': {
			const codec = await loadJxlCodec(true);
			return { bytes: codec.encode_jxl(rgba, width, height, quality, request.effort, exif) };
		}
		case 'jpeg': {
			const codec = await loadImageCodec(false);
			return { bytes: codec.encode_jpeg(rgba, width, height, quality, exif) };
		}
		case 'png': {
			const codec = await loadImageCodec(!request.lossless);
			return { bytes: codec.encode_png(rgba, width, height, request.lossless ? 0 : quality, exif) };
		}
		case 'webp': {
			const codec = await loadImageCodec(false);
			return { bytes: codec.encode_webp(rgba, width, height, quality, exif) };
		}
	}
}

self.addEventListener('message', (event: MessageEvent<CodecRequest>) => {
	const request = event.data;
	run(request).then(
		(result) => {
			const response: CodecResponse = { id: request.id, ok: true, ...result };
			self.postMessage(response, { transfer: [result.bytes.buffer] });
		},
		(error: unknown) => {
			const response: CodecResponse = {
				id: request.id,
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			};
			self.postMessage(response);
		},
	);
});
