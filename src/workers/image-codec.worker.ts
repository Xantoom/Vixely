/**
 * Runs image codecs off the main thread, so encoding a large AVIF or decoding an iPhone photo
 * never freezes the interface. Each library loads on its first use only: opening a HEIC photo
 * doesn't download the encoders, and exporting doesn't download libheif. Pixel buffers and
 * results are transferred, not copied.
 */
import type { CodecRequest, CodecResponse } from '@/media/image-codec';

/** What both builds offer: the single and multithreaded ones differ only in how they start. */
type ImageCodec = Pick<
	typeof import('@/wasm/vixely-image/vixely_image.js'),
	'encode_jpeg' | 'encode_png' | 'encode_webp' | 'encode_avif' | 'encode_jxl' | 'decode_image'
>;
type LibHeif = Awaited<ReturnType<typeof import('libheif-js/libheif-wasm/libheif-bundle.mjs').default>>;

let imageCodec: Promise<ImageCodec> | null = null;
let poolReady: Promise<void> | null = null;
let initPool: ((threads: number) => Promise<void>) | null = null;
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
 * The multithreaded build where the page may share memory between workers (cross-origin
 * isolated), several times faster for AVIF and JPEG XL; otherwise the single-threaded one.
 * The Rayon thread pool is started lazily only for encoders that actually use it.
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

async function decodeHeic(bytes: Uint8Array): Promise<Result> {
	const lib = await loadLibHeif();
	const images = new lib.HeifDecoder().decode(bytes);
	const [primary] = images;
	if (!primary) throw new Error('No image in this HEIF file');
	const width = primary.get_width();
	const height = primary.get_height();
	const decoded = await new Promise<Uint8ClampedArray<ArrayBuffer>>((resolve, reject) => {
		primary.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (result) => {
			if (result) resolve(result.data);
			else reject(new Error('HEIF decoding failed'));
		});
	});
	for (const image of images) image.free();
	return { bytes: new Uint8Array(decoded.buffer), width, height };
}

async function run(request: CodecRequest): Promise<Result> {
	if (request.op === 'decode-heic') return decodeHeic(request.bytes);
	const needsThreads =
		request.op === 'encode' &&
		(request.format === 'avif' || request.format === 'jxl' || (request.format === 'png' && !request.lossless));
	const codec = await loadImageCodec(needsThreads);
	if (request.op === 'decode') {
		const decoded = codec.decode_image(request.bytes, request.format);
		try {
			return { bytes: decoded.take_rgba(), width: decoded.width, height: decoded.height };
		} finally {
			decoded.free();
		}
	}
	const { rgba, width, height, quality, exif } = request;
	switch (request.format) {
		case 'jpeg':
			return { bytes: codec.encode_jpeg(rgba, width, height, quality, exif) };
		case 'png':
			return { bytes: codec.encode_png(rgba, width, height, request.lossless ? 0 : quality, exif) };
		case 'webp':
			return { bytes: codec.encode_webp(rgba, width, height, quality, exif) };
		case 'avif':
			return { bytes: codec.encode_avif(rgba, width, height, quality, request.speed, exif) };
		case 'jxl':
			return { bytes: codec.encode_jxl(rgba, width, height, quality, request.effort, exif) };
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
