import { onFilesClosed } from './session';
import type { ThumbnailMessage, ThumbnailRequest } from './thumbnails-protocol';

/** Maximum decoded timeline thumbnails kept per filmstrip to bound GPU VRAM on long videos. */
const THUMBNAIL_CACHE_LIMIT = 200;

/**
 * Pictures along a video, for its timeline. Asked for by time, answered with the key frame at or
 * before each time; pictures are kept, so zooming out and back in shows them at once.
 */
export class Thumbnails {
	/** Told when pictures or key frames arrive: views draw again. */
	readonly listeners = new Set<() => void>();
	failed = false;

	private worker: Worker;
	private pictures = new Map<number, ImageBitmap>();
	/** Key frame shown at each time asked for. */
	private keyOf = new Map<number, number>();
	private generation = 0;
	private asked = '';
	private notifyFrame = 0;

	constructor(file: File, height: number) {
		this.worker = new Worker(new URL('../workers/media.worker.ts', import.meta.url), {
			type: 'module',
			name: 'thumbnails',
		});
		this.worker.onmessage = (event: MessageEvent<ThumbnailMessage>) => {
			const message = event.data;
			if (message.type === 'failed') this.failed = true;
			else if (message.type === 'keys') {
				message.times.forEach((time, index) => {
					const key = message.keys[index];
					if (key !== undefined) this.keyOf.set(time, key);
				});
			} else {
				const existing = this.pictures.get(message.key);
				if (existing && existing !== message.bitmap) existing.close();
				this.pictures.delete(message.key);
				this.pictures.set(message.key, message.bitmap);
				const evicted: number[] = [];
				while (this.pictures.size > THUMBNAIL_CACHE_LIMIT) {
					const oldestKey = this.pictures.keys().next().value;
					if (oldestKey === undefined) break;
					this.pictures.get(oldestKey)?.close();
					this.pictures.delete(oldestKey);
					evicted.push(oldestKey);
				}
				if (evicted.length > 0) this.post({ type: 'evicted', keys: evicted });
			}
			this.scheduleNotify();
		};
		this.worker.onerror = () => {
			this.failed = true;
			this.scheduleNotify();
		};
		this.post({ type: 'open', file, height });
	}

	private scheduleNotify() {
		if (this.notifyFrame) return;
		this.notifyFrame = requestAnimationFrame(() => {
			this.notifyFrame = 0;
			for (const listener of this.listeners) listener();
		});
	}

	/** Asks for pictures at these times; times already answered cost nothing. */
	want(times: number[]) {
		const missing = times.filter((time) => !this.keyOf.has(time) || !this.picture(time));
		const asked = missing.join();
		if (missing.length === 0 || asked === this.asked) return;
		this.asked = asked;
		this.generation += 1;
		this.post({ type: 'want', generation: this.generation, times: missing });
	}

	/** The picture shown at a time asked for, once it arrived. */
	picture(time: number): ImageBitmap | null {
		const key = this.keyOf.get(time);
		if (key === undefined) return null;
		const bitmap = this.pictures.get(key);
		if (!bitmap) return null;
		// Refresh LRU order on hit.
		this.pictures.delete(key);
		this.pictures.set(key, bitmap);
		return bitmap;
	}

	dispose() {
		if (this.notifyFrame) {
			cancelAnimationFrame(this.notifyFrame);
			this.notifyFrame = 0;
		}
		this.worker.terminate();
		for (const bitmap of this.pictures.values()) bitmap.close();
		this.pictures.clear();
	}

	private post(message: ThumbnailRequest) {
		this.worker.postMessage(message);
	}
}

/** Filmstrips kept, the most recent last: going to another editor and back decodes nothing again. */
const kept: { file: File; height: number; thumbnails: Thumbnails }[] = [];
const KEPT_FILMSTRIPS = 3;

// A file closed takes its pictures with it, unless a timeline still shows them.
onFilesClosed((isGone) => {
	for (const entry of kept.filter(
		(candidate) => candidate.thumbnails.listeners.size === 0 && isGone(candidate.file),
	)) {
		entry.thumbnails.dispose();
		kept.splice(kept.indexOf(entry), 1);
	}
});

/**
 * The pictures of a video at this height, made once and shared: `onChange` hears of new ones
 * until `release` is called. They stay for the next timeline to show them.
 */
export function sharedThumbnails(
	file: File,
	height: number,
	onChange: () => void,
): { thumbnails: Thumbnails; release: () => void } {
	let entry = kept.find((candidate) => candidate.file === file && candidate.height === height);
	if (entry) kept.splice(kept.indexOf(entry), 1);
	else {
		entry = { file, height, thumbnails: new Thumbnails(file, height) };
		while (kept.length >= KEPT_FILMSTRIPS) kept.shift()?.thumbnails.dispose();
	}
	kept.push(entry);
	const { thumbnails } = entry;
	thumbnails.listeners.add(onChange);
	return {
		thumbnails,
		release: () => {
			thumbnails.listeners.delete(onChange);
		},
	};
}
