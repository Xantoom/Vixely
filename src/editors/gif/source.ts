import { ALL_FORMATS, BlobSource, CanvasSink, Input, type InputVideoTrack } from 'mediabunny';
import { canDecode } from '@/media/decoders';
import { decodeAnimation } from '@/media/gif-codec';
import { decodeStill } from '@/media/probe';
import { ANIMATION_MIME, effectiveDelay, frameIndex, readContainerDelays } from './delays';
import type { SourceTiming } from './document';

/**
 * Where the pictures of an animation come from: the frames of a GIF held in memory, or a video
 * read on demand. The editor asks for the picture at a source time and never cares which.
 */
export interface FrameSource {
	width: number;
	height: number;
	duration: number;
	/** When each frame of an animation starts and how long it shows; null for a video. */
	timing: SourceTiming[] | null;
	/** Frame rate of a video, or null. */
	fps: number | null;
	/** The picture at a source time if it is ready now, to draw during playback. */
	peek: (time: number) => CanvasImageSource | null;
	/** The picture at a source time, read if needed. */
	fetch: (time: number) => Promise<CanvasImageSource | null>;
	/** Reads pictures ahead of playback, in order. A new call replaces the previous one. */
	prefetch: (times: readonly number[]) => void;
	/**
	 * The picture at each time, in order, at least `scale` times the source's size (a video is
	 * decoded no larger than needed). Valid until the next one is asked for.
	 */
	render: (times: readonly number[], scale: number) => AsyncGenerator<TexImageSource & CanvasImageSource>;
	/** Made of frames held in memory (an animation, or still images): more images can follow. */
	addImages?: (images: readonly StillImage[]) => Promise<FrameSource>;
	dispose: () => void;
}

/** A still image to make an animation from. */
export interface StillImage {
	file: File;
	format: string;
}

interface Frame extends SourceTiming {
	bitmap: ImageBitmap;
}

/**
 * Decodes an animation through the browser's native `ImageDecoder` with a bounded LRU bitmap
 * cache, so a large HD GIF/WebP/APNG never blows up RAM or VRAM. Returns null when the browser
 * has no native decoder for this format (or the file fails), letting the caller fall back to WASM.
 */
async function openNativeAnimation(
	file: File,
	kind: 'gif' | 'webp' | 'apng',
	onProgress: (frames: number) => void,
	signal: AbortSignal,
): Promise<FrameSource | null> {
	if (typeof ImageDecoder !== 'function') return null;
	const mime = ANIMATION_MIME[kind];
	if (!(await ImageDecoder.isTypeSupported(mime).catch(() => false))) return null;
	if (signal.aborted) throw new DOMException('Decoding was stopped.', 'AbortError');
	const buffer = await file.arrayBuffer();
	if (signal.aborted) throw new DOMException('Decoding was stopped.', 'AbortError');

	let decoder: ImageDecoder;
	try {
		decoder = new ImageDecoder({ data: buffer, type: mime });
		await decoder.tracks.ready;
	} catch {
		return null;
	}

	const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 0;
	if (frameCount <= 0) {
		decoder.close();
		return null;
	}

	const cache = new Map<number, ImageBitmap>();
	let width = 0;
	let height = 0;
	let limit = 64;
	const timing: SourceTiming[] = [];

	const remember = (index: number, bitmap: ImageBitmap) => {
		cache.get(index)?.close();
		cache.delete(index);
		cache.set(index, bitmap);
		while (cache.size > limit) {
			const [oldest, picture] = cache.entries().next().value ?? [];
			if (oldest === undefined) break;
			picture?.close();
			cache.delete(oldest);
		}
		return bitmap;
	};

	try {
		const first = await decoder.decode({ frameIndex: 0 });
		try {
			width = first.image.displayWidth || first.image.codedWidth;
			height = first.image.displayHeight || first.image.codedHeight;
			const frameBytes = Math.max(1, width * height * 4);
			limit = Math.max(16, Math.min(CACHE_LIMIT, Math.floor(cacheBudget() / frameBytes)));
			const firstBitmap = await createImageBitmap(first.image);
			remember(0, firstBitmap);
			const rawBytes = new Uint8Array(buffer);
			const containerDelays = readContainerDelays(rawBytes, kind);
			if (containerDelays && containerDelays.length === frameCount) {
				let clock = 0;
				for (const ms of containerDelays) {
					const duration = effectiveDelay(ms, kind);
					timing.push({ start: clock, duration });
					clock += duration;
				}
				onProgress(frameCount);
			} else {
				const firstMs = first.image.duration !== null ? first.image.duration / 1000 : 100;
				let clock = effectiveDelay(firstMs, kind);
				timing.push({ start: 0, duration: clock });
				onProgress(1);
				// For large animations whose container delays couldn't be parsed, avoid blocking open by
				// decoding hundreds of frames on the main thread: reuse frame 0's delay for the rest.
				if (frameCount > 32) {
					for (let index = 1; index < frameCount; index++) {
						timing.push({ start: clock, duration: effectiveDelay(firstMs, kind) });
						clock += effectiveDelay(firstMs, kind);
					}
					onProgress(frameCount);
				} else {
					for (let index = 1; index < frameCount; index++) {
						if (signal.aborted) throw new DOMException('Decoding was stopped.', 'AbortError');
						const result = await decoder.decode({ frameIndex: index });
						try {
							const ms = result.image.duration !== null ? result.image.duration / 1000 : 100;
							const duration = effectiveDelay(ms, kind);
							timing.push({ start: clock, duration });
							clock += duration;
							// Keep bitmaps eagerly only while the whole animation fits in the cache budget.
							if (cache.size < limit) remember(index, await createImageBitmap(result.image));
						} finally {
							result.image.close();
						}
						onProgress(index + 1);
					}
				}
			}
		} finally {
			first.image.close();
		}
	} catch (error) {
		for (const bitmap of cache.values()) bitmap.close();
		cache.clear();
		decoder.close();
		if (error instanceof DOMException && error.name === 'AbortError') throw error;
		return null;
	}

	return nativeAnimationSource(decoder, cache, timing, [], width, height, limit);
}

/**
 * Animation backed by a live `ImageDecoder` and a bounded LRU bitmap cache, with optional still
 * images appended after the decoded frames.
 */
function nativeAnimationSource(
	decoder: ImageDecoder,
	cache: Map<number, ImageBitmap>,
	baseTiming: SourceTiming[],
	extra: Frame[],
	width: number,
	height: number,
	limit: number,
): FrameSource {
	const timing: SourceTiming[] = [...baseTiming, ...extra.map(({ start, duration }) => ({ start, duration }))];
	const baseCount = baseTiming.length;
	const last = timing.at(-1);
	const duration = last ? last.start + last.duration : 0;
	let disposed = false;
	let prefetchRun = 0;
	let decodeChain: Promise<void> = Promise.resolve();
	const inflight = new Map<number, Promise<ImageBitmap | null>>();

	const remember = (index: number, bitmap: ImageBitmap) => {
		cache.get(index)?.close();
		cache.delete(index);
		cache.set(index, bitmap);
		while (cache.size > limit) {
			const [oldest, picture] = cache.entries().next().value ?? [];
			if (oldest === undefined) break;
			picture?.close();
			cache.delete(oldest);
		}
		return bitmap;
	};

	const decodeIndex = async (index: number): Promise<ImageBitmap | null> => {
		if (index >= baseCount) return extra[index - baseCount]?.bitmap ?? null;
		const hit = cache.get(index);
		if (hit) {
			cache.delete(index);
			cache.set(index, hit);
			return hit;
		}
		const existing = inflight.get(index);
		if (existing) return existing;
		const job = decodeChain.then(async () => {
			if (disposed) return null;
			const again = cache.get(index);
			if (again) return again;
			const result = await decoder.decode({ frameIndex: index });
			try {
				if (disposed) return null;
				const bitmap = await createImageBitmap(result.image);
				if (disposed) {
					bitmap.close();
					return null;
				}
				return remember(index, bitmap);
			} finally {
				result.image.close();
			}
		});
		decodeChain = job.then(
			() => undefined,
			() => undefined,
		);
		inflight.set(index, job);
		try {
			return await job;
		} finally {
			inflight.delete(index);
		}
	};

	const peekAt = (time: number): ImageBitmap | null => {
		const index = frameIndex(timing, time);
		if (index >= baseCount) return extra[index - baseCount]?.bitmap ?? null;
		const hit = cache.get(index);
		if (!hit) return null;
		cache.delete(index);
		cache.set(index, hit);
		return hit;
	};

	const source: FrameSource = {
		width,
		height,
		duration,
		timing,
		fps: null,
		peek: peekAt,
		fetch: async (time) => decodeIndex(frameIndex(timing, time)),
		prefetch(times) {
			prefetchRun += 1;
			const run = prefetchRun;
			const indices = [...new Set(times.slice(0, limit).map((time) => frameIndex(timing, time)))].filter(
				(index) => index < baseCount && !cache.has(index),
			);
			if (indices.length === 0) return;
			void (async () => {
				for (const index of indices) {
					if (disposed || run !== prefetchRun) return;
					await decodeIndex(index);
				}
			})().catch(() => undefined);
		},
		async *render(times) {
			for (const time of times) {
				const index = frameIndex(timing, time);
				if (index >= baseCount) {
					const bitmap = extra[index - baseCount]?.bitmap;
					if (bitmap) yield bitmap;
					continue;
				}
				const cached = cache.get(index);
				if (cached) {
					yield cached;
					continue;
				}
				// Stream uncached frames without keeping them all in memory during export.
				const result = await decoder.decode({ frameIndex: index });
				try {
					yield result.image;
				} finally {
					result.image.close();
				}
			}
		},
		async addImages(images) {
			const added: Frame[] = [];
			let clock = duration;
			for (const image of images) {
				const bitmap = await fitImage(image, width, height);
				if (!bitmap) continue;
				added.push({ bitmap, start: clock, duration: IMAGE_DELAY });
				clock += IMAGE_DELAY;
			}
			// Ownership of decoder, cache and existing extra frames moves to the new source.
			source.dispose = () => {
				prefetchRun += 1;
			};
			return nativeAnimationSource(decoder, cache, baseTiming, [...extra, ...added], width, height, limit);
		},
		dispose() {
			disposed = true;
			prefetchRun += 1;
			for (const bitmap of cache.values()) bitmap.close();
			cache.clear();
			for (const frame of extra) frame.bitmap.close();
			decoder.close();
		},
	};
	return source;
}

/**
 * Decodes a GIF, APNG or animated WebP. Prefers the browser's native `ImageDecoder` with a
 * bounded LRU cache, falling back to `vixely-gif` in WebAssembly where unavailable. On large
 * animations in the WASM fallback, preview bitmaps are downscaled to stay inside `cacheBudget()`
 * while `render()` still streams full-resolution frames on export.
 */
export async function openAnimation(
	file: File,
	format: string,
	onProgress: (frames: number) => void,
	signal: AbortSignal,
): Promise<FrameSource> {
	const kind = format === 'gif' ? 'gif' : format === 'webp' ? 'webp' : 'apng';
	const native = await openNativeAnimation(file, kind, onProgress, signal);
	if (native) return native;
	const budget = cacheBudget();
	const frames: Frame[] = [];
	const resizeQueue: Promise<void>[] = [];
	let clock = 0;
	let bytesUsed = 0;
	let downscaled = false;
	const { width, height } = await decodeAnimation(
		file,
		kind,
		(bitmap, delay) => {
			const duration = effectiveDelay(delay, kind);
			const fullBytes = bitmap.width * bitmap.height * 4;
			const entry: Frame = { bitmap, start: clock, duration };
			frames.push(entry);
			clock += duration;
			if (!downscaled && bytesUsed + fullBytes > budget) {
				downscaled = true;
				// Shrink already-buffered frames too so total VRAM stays bounded.
				for (const existing of frames) {
					const scale = Math.min(0.5, PREVIEW_SIZE / Math.max(existing.bitmap.width, existing.bitmap.height));
					if (scale >= 1) continue;
					const rw = Math.max(1, Math.round(existing.bitmap.width * scale));
					const rh = Math.max(1, Math.round(existing.bitmap.height * scale));
					const original = existing.bitmap;
					resizeQueue.push(
						createImageBitmap(original, { resizeWidth: rw, resizeHeight: rh, resizeQuality: 'high' })
							.then((small) => {
								existing.bitmap = small;
								original.close();
							})
							.catch(() => undefined),
					);
				}
			} else if (downscaled) {
				const scale = Math.min(0.5, PREVIEW_SIZE / Math.max(bitmap.width, bitmap.height));
				if (scale < 1) {
					const rw = Math.max(1, Math.round(bitmap.width * scale));
					const rh = Math.max(1, Math.round(bitmap.height * scale));
					resizeQueue.push(
						createImageBitmap(bitmap, { resizeWidth: rw, resizeHeight: rh, resizeQuality: 'high' })
							.then((small) => {
								entry.bitmap = small;
								bitmap.close();
							})
							.catch(() => undefined),
					);
				}
			} else {
				bytesUsed += fullBytes;
			}
			onProgress(frames.length);
		},
		signal,
	);
	await Promise.all(resizeQueue);
	const source = framesSource(frames, width, height);
	if (!downscaled) return source;
	// Preview bitmaps were downscaled to fit VRAM: stream full-resolution frames on export.
	return {
		...source,
		async *render(times, scale) {
			if (scale <= 0.5) {
				yield* source.render(times, scale);
				return;
			}
			const fullFrames: ImageBitmap[] = [];
			try {
				await decodeAnimation(file, kind, (bitmap) => {
					fullFrames.push(bitmap);
				});
				for (const time of times) {
					const index = frameIndex(frames, time);
					const bitmap = fullFrames[index] ?? frames[index]?.bitmap;
					if (bitmap) yield bitmap;
				}
			} finally {
				for (const bitmap of fullFrames) bitmap.close();
			}
		},
	};
}

/** Pictures decoded forward at a time when a video is read backwards: a few seconds of it. */
const REVERSE_BLOCK = 48;

/** Longest side of the pictures kept for the preview of a video. The export reads at full size. */
const PREVIEW_SIZE = 960;
/** Preview pictures kept in memory, at most: about 20 seconds at 30 fps. */
const CACHE_LIMIT = 600;

/**
 * Bytes the preview pictures may take: a share of the device's memory where the browser tells it
 * (Chromium), between 256 and 512 MB. At 960 × 540 that is 120 to 240 pictures.
 */
function cacheBudget(): number {
	const gigabytes = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
	return Math.min(512, Math.max(256, gigabytes * 64)) * 1024 * 1024;
}

function key(time: number): number {
	return Math.round(time * 1000);
}

/** Opens the video track of a file. Pictures are read on demand and the preview's are kept. */
export async function openVideo(file: File, fps: number | null): Promise<FrameSource> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	let track: InputVideoTrack | null;
	let duration: number;
	let start: number;
	let width: number;
	let height: number;
	try {
		track = await input.getPrimaryVideoTrack();
		if (!track || !(await canDecode(track))) throw new Error('No video track.');
		[duration, start, width, height] = await Promise.all([
			input.computeDuration(),
			track.getFirstTimestamp(),
			track.getDisplayWidth(),
			track.getDisplayHeight(),
		]);
	} catch (error) {
		input.dispose();
		throw error;
	}
	const scale = Math.min(1, PREVIEW_SIZE / Math.max(width, height));
	const preview = new CanvasSink(track, { width: Math.round(width * scale), poolSize: 0 });
	const cache = new Map<number, ImageBitmap>();
	const pictureBytes = Math.max(1, Math.round(width * scale) * Math.round(height * scale) * 4);
	const limit = Math.max(30, Math.min(CACHE_LIMIT, Math.floor(cacheBudget() / pictureBytes)));
	let prefetchRun = 0;
	let disposed = false;

	const remember = async (time: number, canvas: HTMLCanvasElement | OffscreenCanvas) => {
		const bitmap = await createImageBitmap(canvas);
		if (disposed) {
			bitmap.close();
			return null;
		}
		cache.get(key(time))?.close();
		cache.set(key(time), bitmap);
		// Oldest pictures go first when the cache is full.
		while (cache.size > limit) {
			const [oldest, picture] = cache.entries().next().value ?? [];
			if (oldest === undefined) break;
			picture?.close();
			cache.delete(oldest);
		}
		return bitmap;
	};

	const source: FrameSource = {
		width,
		height,
		duration,
		timing: null,
		fps,
		peek: (time) => cache.get(key(time)) ?? null,
		async fetch(time) {
			const cached = cache.get(key(time));
			if (cached) return cached;
			const frame = await preview.getCanvas(Math.max(start, time));
			return frame ? remember(time, frame.canvas) : null;
		},
		prefetch(times) {
			prefetchRun += 1;
			const run = prefetchRun;
			// No more than the cache holds: reading further would push out the first ones before they show.
			const missing = [...new Set(times.slice(0, limit).map(key))]
				.filter((time) => !cache.has(time))
				.toSorted((a, b) => a - b);
			if (missing.length === 0) return;
			void (async () => {
				const wanted = missing.map((time) => Math.max(start, time / 1000));
				let index = 0;
				for await (const frame of preview.canvasesAtTimestamps(wanted)) {
					if (run !== prefetchRun) return;
					const time = missing[index] ?? 0;
					index += 1;
					if (frame) await remember(time / 1000, frame.canvas);
				}
			})().catch(() => undefined);
		},
		async *render(times, scale) {
			// Decoded no larger than the output needs: a 4K video made into a small GIF stays light.
			const factor = Math.min(1, scale);
			const sink = new CanvasSink(track, {
				width: Math.max(2, Math.round(width * factor)),
				height: Math.max(2, Math.round(height * factor)),
				fit: 'fill',
				poolSize: 2,
			});
			const wanted = times.map((time) => Math.max(start, time));
			if (wanted.every((time, index) => index === 0 || time >= (wanted[index - 1] ?? 0))) {
				for await (const frame of sink.canvasesAtTimestamps(wanted)) {
					if (frame) yield frame.canvas;
				}
				return;
			}
			// Backwards (reverse, back and forth): each time going back would decode again from the
			// key frame before it. Blocks of pictures are decoded forward, then given in the order asked.
			for (let from = 0; from < wanted.length; from += REVERSE_BLOCK) {
				const block = wanted.slice(from, from + REVERSE_BLOCK);
				const forward = [...new Set(block)].toSorted((a, b) => a - b);
				const pictures = new Map<number, ImageBitmap>();
				try {
					let index = 0;
					// one block after the other, in order
					for await (const frame of sink.canvasesAtTimestamps(forward)) {
						const time = forward[index] ?? 0;
						index += 1;
						// the sink reuses its canvases
						if (frame) pictures.set(time, await createImageBitmap(frame.canvas));
					}
					for (const time of block) {
						const picture = pictures.get(time);
						if (picture) yield picture;
					}
				} finally {
					for (const picture of pictures.values()) picture.close();
				}
			}
		},
		dispose() {
			disposed = true;
			prefetchRun += 1;
			for (const bitmap of cache.values()) bitmap.close();
			cache.clear();
			input.dispose();
		},
	};
	return source;
}

/** How long each image of an animation made from images shows at first, in seconds. */
const IMAGE_DELAY = 0.5;
/** Longest side of an animation made from images: larger photos are scaled down to it. */
const IMAGES_SIZE = 1920;

/** Fits an already-decoded bitmap into a frame of `width × height` and closes `decoded`. */
async function fitBitmap(decoded: ImageBitmap, width: number, height: number): Promise<ImageBitmap | null> {
	try {
		if (decoded.width === width && decoded.height === height) return decoded;
		const canvas = new OffscreenCanvas(width, height);
		const context = canvas.getContext('2d');
		if (!context) {
			decoded.close();
			return null;
		}
		const scale = Math.min(width / decoded.width, height / decoded.height);
		const drawn = { width: decoded.width * scale, height: decoded.height * scale };
		context.imageSmoothingQuality = 'high';
		context.drawImage(decoded, (width - drawn.width) / 2, (height - drawn.height) / 2, drawn.width, drawn.height);
		decoded.close();
		return await createImageBitmap(canvas);
	} catch {
		decoded.close();
		return null;
	}
}

/** A still image drawn whole and centred in a frame of the given size; transparent around it. */
async function fitImage(image: StillImage, width: number, height: number): Promise<ImageBitmap | null> {
	const decoded = await decodeStill(image.file, image.format).catch(() => null);
	if (!decoded) return null;
	return fitBitmap(decoded, width, height);
}

/** Concurrent decodes when opening a sequence of still images: fast without blowing up RAM. */
const IMAGE_DECODE_CONCURRENCY = 4;

/**
 * Makes an animation from still images, one frame each, in the given order. The frame takes the
 * first image's shape; the others are fitted whole inside it.
 */
export async function openImages(
	images: readonly StillImage[],
	onProgress: (count: number) => void,
): Promise<FrameSource> {
	const [first, ...rest] = images;
	const lead = first ? await decodeStill(first.file, first.format).catch(() => null) : null;
	if (!lead) throw new Error('No image could be read.');
	const scale = Math.min(1, IMAGES_SIZE / Math.max(lead.width, lead.height));
	const width = Math.max(1, Math.round(lead.width * scale));
	const height = Math.max(1, Math.round(lead.height * scale));
	const firstBitmap = await fitBitmap(lead, width, height);
	const slots: (ImageBitmap | null)[] = Array.from({ length: images.length }, () => null);
	slots[0] = firstBitmap;
	let done = firstBitmap ? 1 : 0;
	onProgress(done);

	let cursor = 0;
	const worker = async () => {
		while (cursor < rest.length) {
			const index = cursor++;
			const image = rest[index];
			if (!image) continue;
			const bitmap = await fitImage(image, width, height);
			slots[index + 1] = bitmap;
			if (bitmap) {
				done += 1;
				onProgress(done);
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(IMAGE_DECODE_CONCURRENCY, rest.length) }, worker));
	const bitmaps = slots.filter((bitmap): bitmap is ImageBitmap => bitmap !== null);
	return framesSource(
		bitmaps.map((bitmap, index) => ({ bitmap, start: index * IMAGE_DELAY, duration: IMAGE_DELAY })),
		width,
		height,
	);
}

/** Frames held in memory, played at their own times. Images added follow the last one. */
function framesSource(frames: Frame[], width: number, height: number): FrameSource {
	const at = (time: number) => frames[frameIndex(frames, time)]?.bitmap ?? null;
	const last = frames.at(-1);
	const duration = last ? last.start + last.duration : 0;
	const source: FrameSource = {
		width,
		height,
		duration,
		timing: frames.map(({ start, duration }) => ({ start, duration })),
		fps: null,
		peek: at,
		fetch: async (time) => Promise.resolve(at(time)),
		prefetch: () => {},
		// The frames are already in memory; the method is asynchronous for video sources.
		// oxlint-disable-next-line require-await
		async *render(times) {
			for (const time of times) {
				const picture = at(time);
				if (picture) yield picture;
			}
		},
		async addImages(images) {
			const added: Frame[] = [];
			let clock = duration;
			for (const image of images) {
				const bitmap = await fitImage(image, width, height);
				if (!bitmap) continue;
				added.push({ bitmap, start: clock, duration: IMAGE_DELAY });
				clock += IMAGE_DELAY;
			}
			// The pictures move to the new source, which frees them: this one no longer does.
			source.dispose = () => {};
			return framesSource([...frames, ...added], width, height);
		},
		dispose: () => {
			for (const frame of frames) frame.bitmap.close();
		},
	};
	return source;
}
