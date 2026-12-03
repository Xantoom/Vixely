/**
 * Runs vixely-gif off the main thread: decoding animations and encoding GIFs with gifski, which
 * would otherwise freeze the page for seconds. See `src/media/gif-codec.ts`.
 */
import type { GifRequest, GifResponse } from '@/media/gif-codec';

type GifModule = Pick<
	typeof import('@/wasm/vixely-gif/vixely_gif.js'),
	'AnimationReader' | 'GifWriter' | 'ApngWriter' | 'encode_webp_lossless' | 'trim_gif'
>;

/** Threads for gifski: enough to speed up quantization, few enough to leave the page responsive. */
const THREADS = Math.min(8, Math.max(1, (navigator.hardwareConcurrency || 1) - 1));

let loading: Promise<GifModule> | null = null;
let loadedThreaded = false;
let poolReady: Promise<void> | null = null;
let initPool: ((threads: number) => Promise<void>) | null = null;

function canReserveSharedMemory(): boolean {
	if (!self.crossOriginIsolated || THREADS <= 1) return false;
	try {
		return new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true }).buffer instanceof SharedArrayBuffer;
	} catch {
		return false;
	}
}

async function loadBuild(threaded: boolean): Promise<GifModule> {
	if (threaded && canReserveSharedMemory()) {
		try {
			const module = await import('@/wasm/vixely-gif-mt/vixely_gif.js');
			await module.default();
			initPool = async (threads) => {
				await module.initThreadPool(threads);
			};
			loadedThreaded = true;
			return module;
		} catch (error) {
			console.warn('[gif] threads unavailable, using one', error);
		}
	}
	const module = await import('@/wasm/vixely-gif/vixely_gif.js');
	await module.default();
	return module;
}

async function load(threaded = false): Promise<GifModule> {
	if (!loading || (threaded && !loadedThreaded && canReserveSharedMemory())) {
		loading = loadBuild(threaded).catch((error: unknown) => {
			loading = null;
			initPool = null;
			throw error;
		});
	}
	const module = await loading;
	if (threaded && initPool && THREADS > 1) {
		const start = initPool;
		poolReady ??= start(THREADS).catch((error: unknown) => {
			poolReady = null;
			console.warn('[gif] thread pool failed, continuing single-threaded', error);
		});
		await poolReady;
	}
	return module;
}

function post(message: GifResponse, transfer: Transferable[] = []) {
	self.postMessage(message, { transfer });
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function decode(bytes: ArrayBuffer, format: string) {
	const gif = await load();
	const reader = new gif.AnimationReader(new Uint8Array(bytes), format);
	try {
		post({ type: 'size', width: reader.width(), height: reader.height() });
		for (let frame = reader.next_frame(); frame; frame = reader.next_frame()) {
			try {
				const rgba = frame.take_rgba();
				const clamped =
					rgba.buffer instanceof ArrayBuffer
						? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength)
						: new Uint8ClampedArray(rgba);
				const pixels = new ImageData(clamped, frame.width, frame.height);
				// Frames are handed over one at a time, so a long GIF shows while it decodes.
				const bitmap = await createImageBitmap(pixels);
				post({ type: 'frame', bitmap, delay: frame.delay }, [bitmap]);
			} finally {
				frame.free();
			}
		}
		post({ type: 'done' });
	} finally {
		reader.free();
	}
}

type Writer =
	| { format: 'gif'; writer: InstanceType<GifModule['GifWriter']> }
	| { format: 'apng'; writer: InstanceType<GifModule['ApngWriter']> };

let writer: Writer | null = null;
/** Messages are handled in order, even though loading the module is asynchronous. */
let queue: Promise<void> = Promise.resolve();

async function handle(request: GifRequest) {
	if (request.type === 'decode') {
		await decode(request.bytes, request.format);
	} else if (request.type === 'begin') {
		const gif = await load(request.format === 'gif');
		if (writer) {
			writer.writer.free();
			writer = null;
		}
		writer =
			request.format === 'gif'
				? {
						format: 'gif',
						writer: new gif.GifWriter(
							request.quality,
							request.lossy,
							request.repeat,
							false,
							request.dither,
						),
					}
				: {
						format: 'apng',
						writer: new gif.ApngWriter(request.width, request.height, request.frames, request.repeat),
					};
	} else if (request.type === 'frame') {
		const pixels = new Uint8Array(request.rgba);
		if (writer?.format === 'gif') writer.writer.add_frame(pixels, request.width, request.height, request.pts);
		else writer?.writer.add_frame(pixels, request.duration * 1000);
		post({ type: 'added' });
	} else if (request.type === 'trim') {
		const gif = await load();
		const bytes = gif.trim_gif(new Uint8Array(request.bytes), request.start, request.end, request.repeat);
		post({ type: 'gif', bytes }, [bytes.buffer]);
	} else if (request.type === 'webp-still') {
		const gif = await load();
		const bytes = gif.encode_webp_lossless(new Uint8Array(request.rgba), request.width, request.height);
		post({ type: 'webp-still', id: request.id, bytes }, [bytes.buffer]);
	} else if (writer) {
		// `finish` consumes the APNG writer; the GIF writer is freed after.
		const bytes = writer.writer.finish();
		if (writer.format === 'gif') writer.writer.free();
		writer = null;
		post({ type: 'gif', bytes }, [bytes.buffer]);
	}
}

self.onmessage = (event: MessageEvent<GifRequest>) => {
	queue = queue
		.then(async () => handle(event.data))
		.catch((error: unknown) => {
			post({ type: 'error', message: describe(error) });
		});
};
