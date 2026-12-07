import { createIdleWorker } from '@/workers/client';

/**
 * Animated images, off the main thread: reading GIF, APNG and animated WebP frame by frame, and
 * writing GIFs with gifski. Encoding and trimming reuse a pooled worker (with idle timeout and
 * `onFilesClosed` cleanup) so the compiled WASM module and Rayon thread pool stay warm across
 * size-limit retries and batch items instead of being torn down on every pass.
 */

export interface EncodeOptions {
	/** GIF through gifski, or lossless APNG. */
	format: 'gif' | 'apng';
	width: number;
	height: number;
	/** Number of frames that will be added. APNG needs it up front. */
	frames: number;
	/** 1 to 100, GIF only. */
	quality: number;
	/** 1 to 100; 100 adds no lossy compression. */
	lossy: number;
	/** −1 plays once, 0 loops forever, n loops n more times. */
	repeat: number;
	/** GIF only: false keeps flat colours, without dithering noise. */
	dither: boolean;
}

export type GifRequest =
	| { type: 'decode'; bytes: ArrayBuffer; format: string }
	| ({ type: 'begin' } & EncodeOptions)
	| { type: 'frame'; rgba: ArrayBuffer; width: number; height: number; pts: number; duration: number }
	| { type: 'finish' }
	| { type: 'webp-still'; id: number; rgba: ArrayBuffer; width: number; height: number }
	| { type: 'trim'; bytes: ArrayBuffer; start: number; end: number; repeat: number };

export type GifResponse =
	| { type: 'size'; width: number; height: number }
	| { type: 'frame'; bitmap: ImageBitmap; delay: number }
	| { type: 'done' }
	/** A frame given to the encoder was taken in: the next may come. */
	| { type: 'added' }
	| { type: 'gif'; bytes: Uint8Array }
	| { type: 'webp-still'; id: number; bytes: Uint8Array }
	| { type: 'error'; message: string };

function spawn(): Worker {
	return new Worker(new URL('../workers/gif.worker.ts', import.meta.url), { type: 'module' });
}

const encodePool = createIdleWorker(spawn);

/**
 * Decodes every frame of an animation. Frames arrive one by one as bitmaps with their delay in
 * milliseconds, so the first ones show while the rest decode. Resolves with the canvas size.
 */
export async function decodeAnimation(
	file: File,
	format: string,
	onFrame: (bitmap: ImageBitmap, delay: number) => void,
	signal?: AbortSignal,
): Promise<{ width: number; height: number }> {
	if (signal?.aborted) throw new DOMException('Decoding was stopped.', 'AbortError');
	const bytes = await file.arrayBuffer();
	if (signal?.aborted) throw new DOMException('Decoding was stopped.', 'AbortError');
	const worker = spawn();
	return new Promise((resolve, reject) => {
		let size = { width: 0, height: 0 };
		const stop = () => {
			worker.terminate();
			reject(new DOMException('Decoding was stopped.', 'AbortError'));
		};
		signal?.addEventListener('abort', stop, { once: true });
		worker.onmessage = (event: MessageEvent<GifResponse>) => {
			const message = event.data;
			if (message.type === 'size') size = { width: message.width, height: message.height };
			else if (message.type === 'frame') onFrame(message.bitmap, message.delay);
			else if (message.type === 'done') {
				signal?.removeEventListener('abort', stop);
				worker.terminate();
				resolve(size);
			} else if (message.type === 'error') {
				signal?.removeEventListener('abort', stop);
				worker.terminate();
				reject(new Error(message.message));
			}
		};
		worker.onerror = () => {
			signal?.removeEventListener('abort', stop);
			worker.terminate();
			reject(new Error('The animation could not be decoded.'));
		};
		const request: GifRequest = { type: 'decode', bytes, format };
		worker.postMessage(request, [bytes]);
	});
}

/** Writes a GIF with gifski, or an APNG, in the pooled worker. Frames are handed over as they are drawn. */
export class GifEncoder {
	private worker = encodePool.acquire();
	private result: Promise<Uint8Array>;
	private stop: (error: Error) => void = () => undefined;
	/** Frames handed over and not taken in yet, and who waits for room. */
	private inFlight = 0;
	private room: (() => void) | null = null;
	private released = false;

	constructor(options: EncodeOptions) {
		this.result = new Promise((resolve, reject) => {
			this.stop = reject;
			this.worker.onmessage = (event: MessageEvent<GifResponse>) => {
				const message = event.data;
				if (message.type === 'added') {
					this.inFlight -= 1;
					this.room?.();
					this.room = null;
					return;
				}
				if (message.type === 'gif') {
					this.release(false);
					resolve(message.bytes);
				} else if (message.type === 'error') {
					this.release(false);
					reject(new Error(message.message));
				}
			};
			this.worker.onerror = () => {
				this.release(true);
				reject(new Error('The GIF encoder failed.'));
			};
		});
		this.result.then(
			() => {
				this.ended = true;
			},
			() => {
				this.ended = true;
			},
		);
		const begin: GifRequest = { type: 'begin', ...options };
		this.worker.postMessage(begin);
	}

	private release(terminate: boolean) {
		if (this.released) return;
		this.released = true;
		this.worker.onmessage = null;
		this.worker.onerror = null;
		if (terminate) encodePool.terminate();
		else encodePool.release();
	}

	/**
	 * Adds a frame shown from `pts` for `duration` seconds. The pixels are transferred, not copied.
	 * Resolves once the encoder has room: frames drawn faster than it takes them would otherwise
	 * pile up in memory, uncompressed.
	 */
	async addFrame(
		rgba: Uint8ClampedArray<ArrayBuffer>,
		width: number,
		height: number,
		pts: number,
		duration: number,
	): Promise<void> {
		const request: GifRequest = { type: 'frame', rgba: rgba.buffer, width, height, pts, duration };
		this.inFlight += 1;
		this.worker.postMessage(request, [rgba.buffer]);
		// A few frames ahead keep the encoder busy, about 30 MB at 1080p.
		while (this.inFlight >= GifEncoder.AHEAD) {
			// Stopped or failed: the result says why, and nothing more is taken in.
			await Promise.race([
				new Promise<void>((resolve) => {
					this.room = resolve;
				}),
				this.result.then(() => undefined),
			]);
			if (this.ended) return;
		}
	}

	private static readonly AHEAD = 4;
	private ended = false;

	/** Encodes the frames added and resolves with the GIF file. */
	async finish(): Promise<Uint8Array> {
		const request: GifRequest = { type: 'finish' };
		this.worker.postMessage(request);
		return this.result;
	}

	/** Stops the encoder: `finish` rejects with an AbortError rather than waiting forever. */
	cancel() {
		this.release(true);
		this.stop(new DOMException('The export was stopped.', 'AbortError'));
	}
}

/** Encodes lossless WebP stills in a worker, for browsers that can't encode WebP themselves. */
export class WebpStillEncoder {
	private worker = spawn();
	private next = 0;
	private pending = new Map<number, { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void }>();

	constructor() {
		this.worker.onmessage = (event: MessageEvent<GifResponse>) => {
			const message = event.data;
			if (message.type === 'webp-still') {
				this.pending.get(message.id)?.resolve(message.bytes);
				this.pending.delete(message.id);
			} else if (message.type === 'error') {
				this.failAll(new Error(message.message));
			}
		};
		this.worker.onerror = () => {
			this.failAll(new Error('The WebP encoder stopped.'));
		};
	}

	async encode(rgba: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): Promise<Uint8Array> {
		const id = this.next++;
		const result = new Promise<Uint8Array>((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
		});
		const request: GifRequest = { type: 'webp-still', id, rgba: rgba.buffer, width, height };
		this.worker.postMessage(request, [rgba.buffer]);
		return result;
	}

	close() {
		this.worker.terminate();
		this.failAll(new DOMException('The encoder was closed.', 'AbortError'));
	}

	private failAll(error: Error) {
		for (const { reject } of this.pending.values()) reject(error);
		this.pending.clear();
	}
}

/**
 * Cuts a GIF between two times, in seconds, without re-encoding its frames. See `trim_gif` in
 * vixely-gif.
 */
export async function trimGif(file: File, start: number, end: number, repeat: number): Promise<Uint8Array> {
	const bytes = await file.arrayBuffer();
	const worker = encodePool.acquire();
	return new Promise((resolve, reject) => {
		const done = (terminate: boolean) => {
			worker.onmessage = null;
			worker.onerror = null;
			if (terminate) encodePool.terminate();
			else encodePool.release();
		};
		worker.onmessage = (event: MessageEvent<GifResponse>) => {
			const message = event.data;
			done(false);
			if (message.type === 'gif') resolve(message.bytes);
			else if (message.type === 'error') reject(new Error(message.message));
		};
		worker.onerror = () => {
			done(true);
			reject(new Error('The GIF trimmer failed.'));
		};
		const request: GifRequest = { type: 'trim', bytes, start, end, repeat };
		worker.postMessage(request, [bytes]);
	});
}
