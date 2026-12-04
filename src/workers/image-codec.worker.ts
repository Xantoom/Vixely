/**
 * Runs image codecs off the main thread, so encoding a large AVIF or decoding an iPhone photo
 * never freezes the interface. Each library loads on its first use only: opening a HEIC photo
 * doesn't download the encoders, and exporting doesn't download libheif. Pixel buffers and
 * results are transferred, not copied.
 */
import type { CodecRequest, CodecResponse } from '@/media/image-codec';
import { encodeBmp, encodeTiff } from '@/media/image-formats';

/** Core image codecs (JPEG, PNG, WebP, BMP/TIFF/ICO decode). */
type ImageCodec = Pick<
	typeof import('@/wasm/vixely-image/vixely_image.js'),
	'encode_jpeg' | 'encode_png' | 'encode_webp' | 'decode_image'
>;
/** Next-gen image codecs (AVIF + JPEG XL), loaded lazily only when requested. */
type NextImageCodec = Pick<
	typeof import('@/wasm/vixely-image-next/vixely_image_next.js'),
	'encode_avif' | 'encode_jxl' | 'decode_jxl'
>;
type LibHeif = Awaited<ReturnType<typeof import('libheif-js/libheif-wasm/libheif-bundle.mjs').default>>;

let imageCodec: Promise<ImageCodec> | null = null;
let poolReady: Promise<void> | null = null;
let initPool: ((threads: number) => Promise<void>) | null = null;

let nextImageCodec: Promise<NextImageCodec> | null = null;
let nextPoolReady: Promise<void> | null = null;
let initNextPool: ((threads: number) => Promise<void>) | null = null;

let libheif: Promise<LibHeif> | null = null;

/** Threads for the encoders: enough to matter, few enough to leave the page responsive. */
const THREADS = Math.min(8, Math.max(1, (navigator.hardwareConcurrency || 1) - 1));

/** Checks whether the browser can reserve the MT build's shared WebAssembly memory before downloading it. */
function canReserveSharedMemory(): boolean {
	if (!self.crossOriginIsolated || THREADS <= 1) return false;
	try {
		return new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true }).buffer instanceof SharedArrayBuffer;
	} catch {
		return false;
	}
}

/**
 * Loads the core codec build (JPEG, PNG, WebP, BMP/TIFF/ICO decode). Uses the multithreaded build
 * when shared memory is available (speeds up lossy PNG quantisation), starting the Rayon pool
 * lazily on first threaded call.
 */
async function loadCodecBuild(): Promise<ImageCodec> {
	if (canReserveSharedMemory()) {
		try {
			const module = await import('@/wasm/vixely-image-mt/vixely_image.js');
			await module.default();
			initPool = async (threads) => {
				await module.initThreadPool(threads);
			};
			return module;
		} catch (error) {
			console.warn('[image-codec] threads unavailable, using one', error);
		}
	}
	const module = await import('@/wasm/vixely-image/vixely_image.js');
	await module.default();
	return module;
}

async function loadImageCodec(threaded: boolean): Promise<ImageCodec> {
	imageCodec ??= loadCodecBuild().catch((error: unknown) => {
		imageCodec = null;
		initPool = null;
		throw error;
	});
	const module = await imageCodec;
	if (threaded && initPool && THREADS > 1) {
		const start = initPool;
		poolReady ??= start(THREADS).catch((error: unknown) => {
			poolReady = null;
			console.warn('[image-codec] thread pool failed, continuing single-threaded', error);
		});
		await poolReady;
	}
	return module;
}

/**
 * Loads the AVIF + JPEG XL codec build on demand so JPEG/PNG/WebP users never download rav1e or
 * jxl-encoder/jxl-oxide.
 */
async function loadNextCodecBuild(): Promise<NextImageCodec> {
	if (canReserveSharedMemory()) {
		try {
			const module = await import('@/wasm/vixely-image-next-mt/vixely_image_next.js');
			await module.default();
			initNextPool = async (threads) => {
				await module.initThreadPool(threads);
			};
			return module;
		} catch (error) {
			console.warn('[image-codec-next] threads unavailable, using one', error);
		}
	}
	const module = await import('@/wasm/vixely-image-next/vixely_image_next.js');
	await module.default();
	return module;
}

async function loadNextImageCodec(threaded: boolean): Promise<NextImageCodec> {
	nextImageCodec ??= loadNextCodecBuild().catch((error: unknown) => {
		nextImageCodec = null;
		initNextPool = null;
		throw error;
	});
	const module = await nextImageCodec;
	if (threaded && initNextPool && THREADS > 1) {
		const start = initNextPool;
		nextPoolReady ??= start(THREADS).catch((error: unknown) => {
			nextPoolReady = null;
			console.warn('[image-codec-next] thread pool failed, continuing single-threaded', error);
		});
		await nextPoolReady;
	}
	return module;
}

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
			const codec = await loadNextImageCodec(false);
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
			const codec = await loadNextImageCodec(true);
			return { bytes: codec.encode_avif(rgba, width, height, quality, request.speed, exif) };
		}
		case 'jxl': {
			const codec = await loadNextImageCodec(true);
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
