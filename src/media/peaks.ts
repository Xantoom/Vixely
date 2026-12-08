import type { Range } from '@/document/timemap';
import { Loudness } from './loudness';
import { PEAK_FRAMES, type PeaksLimit, type PeaksMessage, type PeaksOrigin, type PeaksRequest } from './peaks-protocol';
import { onFilesClosed } from './session';

/** Each summary level groups this many peaks of the level below. */
const LEVEL_FACTOR = 16;

interface Level {
	/** Base peaks per value of this level. */
	factor: number;
	data: Int8Array;
}

/** A part of the track read by one worker, in peak indices. `read` grows as peaks arrive. */
interface Segment {
	from: number;
	to: number;
	read: number;
}

/**
 * The waveform of an audio track: the minimum and maximum of every few milliseconds, as signed
 * bytes. Three hours of audio take about 7 MB. Summary levels, updated as peaks arrive, keep
 * drawing a zoomed-out view as fast as drawing a few seconds.
 */
export class Peaks {
	/** Source time of the first peak, in seconds. */
	start = 0;
	/** Duration of one peak, in seconds. Zero until decoding starts. */
	bucketDuration = 0;
	complete = false;
	private data: Int8Array = new Int8Array(0);
	private levels: Level[] = [];
	private segments: Segment[] = [];

	/** Sets where peaks start and reserves room for the whole track at once. */
	setOrigin(origin: PeaksOrigin, duration: number) {
		this.start = origin.start;
		this.bucketDuration = PEAK_FRAMES / origin.rate;
		this.resize(Math.ceil(((duration - origin.start) / this.bucketDuration) * 1.01) + 1);
	}

	/** Peaks the track holds, as far as known. */
	get capacity(): number {
		return this.data.length / 2;
	}

	/** Declares a part of the track as being read, so progress and gaps can be told apart. */
	addSegment(from: number, to: number): Segment {
		const segment = { from, to, read: from };
		this.segments.push(segment);
		return segment;
	}

	/** Share of the track already read, from 0 to 1. */
	progress(): number {
		if (this.complete) return 1;
		const total = this.capacity;
		if (total === 0) return 0;
		const read = this.segments.reduce((sum, segment) => sum + (segment.read - segment.from), 0);
		return Math.min(1, read / total);
	}

	private resize(peaks: number) {
		if (peaks * 2 <= this.data.length) return;
		const grown = new Int8Array(peaks * 2);
		grown.set(this.data);
		this.data = grown;
		let size = peaks;
		for (let k = 0; ; k++) {
			size = Math.ceil(size / LEVEL_FACTOR);
			if (size < 2) {
				this.levels.length = k;
				break;
			}
			const level = this.levels[k];
			const data = new Int8Array(size * 2);
			if (level) data.set(level.data.subarray(0, Math.min(level.data.length, data.length)));
			this.levels[k] = { factor: LEVEL_FACTOR ** (k + 1), data };
		}
	}

	append(segment: Segment, offset: number, chunk: Int8Array) {
		const end = offset + chunk.length / 2;
		if (end > this.capacity) this.resize(Math.ceil(end * 1.2));
		this.data.set(chunk, offset * 2);
		segment.read = Math.max(segment.read, end);
		this.updateLevels(offset, end);
	}

	/** Recomputes the summary values that cover peaks `from` to `to`. */
	private updateLevels(from: number, to: number) {
		let below: Int8Array = this.data;
		let first = from;
		let last = to;
		for (const level of this.levels) {
			first = Math.floor(first / LEVEL_FACTOR);
			last = Math.ceil(last / LEVEL_FACTOR);
			for (let g = first; g < last && g * 2 < level.data.length; g++) {
				let min = 127;
				let max = -127;
				for (let i = g * LEVEL_FACTOR; i < (g + 1) * LEVEL_FACTOR && i * 2 < below.length; i++) {
					min = Math.min(min, below[i * 2] ?? 0);
					max = Math.max(max, below[i * 2 + 1] ?? 0);
				}
				level.data[g * 2] = min;
				level.data[g * 2 + 1] = max;
			}
			below = level.data;
		}
	}

	private isRead(index: number): boolean {
		return this.segments.some((segment) => index >= segment.from && index < segment.read);
	}

	/** Requests priority decoding for the visible timeline window when the track isn't fully read yet. */
	onPrioritize: ((start: number, end: number) => void) | null = null;

	prioritize(start: number, end: number) {
		if (!this.complete) this.onPrioritize?.(start, end);
	}

	/** Whether peaks at both edges and the middle of `[from, to]` are already decoded. */
	hasRange(from: number, to: number): boolean {
		if (this.complete) return true;
		if (this.bucketDuration === 0) return false;
		const first = Math.max(0, Math.floor((from - this.start) / this.bucketDuration));
		const last = Math.min(this.capacity - 1, Math.ceil((to - this.start) / this.bucketDuration));
		if (last < first) return true;
		return this.isRead(first) && this.isRead(Math.floor((first + last) / 2)) && this.isRead(last);
	}

	/**
	 * Minimum and maximum between two source times, from −1 to 1, written into `out`. Returns false
	 * when that part hasn't been read yet. Reads the coarsest level that still has several values
	 * in the span, so the cost doesn't grow with the length of the file.
	 */
	range(from: number, to: number, out: { min: number; max: number }): boolean {
		if (this.bucketDuration === 0) return false;
		const first = Math.max(0, Math.floor((from - this.start) / this.bucketDuration));
		const last = Math.min(this.capacity, Math.ceil((to - this.start) / this.bucketDuration));
		if (last <= first || !this.isRead(Math.floor((first + last) / 2))) return false;
		let data: Int8Array = this.data;
		let factor = 1;
		for (const level of this.levels) {
			if (level.factor * 4 > last - first) break;
			data = level.data;
			factor = level.factor;
		}
		let min = 127;
		let max = -127;
		const end = Math.min(data.length / 2, Math.ceil(last / factor));
		for (let i = Math.floor(first / factor); i < end; i++) {
			min = Math.min(min, data[i * 2] ?? 0);
			max = Math.max(max, data[i * 2 + 1] ?? 0);
		}
		out.min = min / 127;
		out.max = max / 127;
		return true;
	}

	/** Highest absolute level within the given source ranges, from 0 to 1. */
	peak(ranges: readonly Range[]): number {
		let peak = 0;
		for (const range of ranges) {
			const first = Math.max(0, Math.floor((range.start - this.start) / this.bucketDuration));
			const last = Math.min(this.capacity, Math.ceil((range.end - this.start) / this.bucketDuration));
			for (let i = first; i < last; i++) {
				peak = Math.max(peak, -(this.data[i * 2] ?? 0), this.data[i * 2 + 1] ?? 0);
			}
		}
		return peak / 127;
	}
}

export interface PeaksReader {
	peaks: Peaks;
	/** Measured during the same pass, block by block. */
	loudness: Loudness;
	/** Resolves once the whole track is read, or rejects when it can't be decoded. */
	done: Promise<void>;
	cancel: () => void;
}

/** Below this length, one worker reads the track faster than several would start. */
const PARALLEL_FROM = 60;

/** Workers sharing a long track: half the cores, at most four. */
function workerCount(duration: number): number {
	if (duration < PARALLEL_FROM) return 1;
	return Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
}

/**
 * Reads the waveform of a file in workers. The first worker finds where the track starts and at
 * which rate it decodes; a long track is then shared out between several workers, each decoding
 * its own part. `onUpdate` is called as peaks arrive, so the waveform draws while it is read.
 * `track` is the ID of the audio track to read; null reads the file's main one.
 */
export function readPeaks(
	file: File,
	duration: number,
	onUpdate: () => void,
	track: number | null = null,
	measureLoudness = true,
): PeaksReader {
	const peaks = new Peaks();
	const loudness = new Loudness();
	const workers: Worker[] = [];
	let priorityWorker: Worker | null = null;
	let priorityTimer: ReturnType<typeof setTimeout> | null = null;
	let knownOrigin: PeaksOrigin | null = null;
	let cancelled = false;
	let running = 0;
	let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
	const done = new Promise<void>((resolve, reject) => {
		settle = { resolve, reject };
	});

	let updateFrame = 0;
	const scheduleUpdate = () => {
		if (updateFrame) return;
		updateFrame = requestAnimationFrame(() => {
			updateFrame = 0;
			onUpdate();
		});
	};

	const stopPriority = () => {
		if (priorityTimer !== null) {
			clearTimeout(priorityTimer);
			priorityTimer = null;
		}
		if (priorityWorker) {
			priorityWorker.terminate();
			priorityWorker = null;
		}
	};

	const fail = () => {
		cancelled = true;
		stopPriority();
		if (updateFrame) {
			cancelAnimationFrame(updateFrame);
			updateFrame = 0;
		}
		for (const worker of workers) worker.terminate();
		settle?.reject(new Error('The audio track could not be decoded.'));
	};

	const launch = (request: PeaksRequest, segment: Segment | null, onStart?: (origin: PeaksOrigin) => Segment) => {
		const worker = new Worker(new URL('../workers/media.worker.ts', import.meta.url), {
			type: 'module',
			name: 'peaks',
		});
		workers.push(worker);
		running += 1;
		let part = segment;
		worker.onmessage = (event: MessageEvent<PeaksMessage>) => {
			const message = event.data;
			if (message.type === 'start') {
				part = onStart?.(message) ?? part;
			} else if (message.type === 'chunk') {
				if (part) peaks.append(part, message.offset, message.data);
			} else if (message.type === 'loudness') {
				loudness.append(message.index, message.momentary, message.peak);
			} else if (message.type === 'done') {
				if (part) part.read = Math.max(part.read, Math.min(part.to, peaks.capacity));
				worker.terminate();
				running -= 1;
				if (running === 0) {
					peaks.complete = true;
					settle?.resolve();
				}
			} else {
				fail();
			}
			scheduleUpdate();
		};
		worker.onerror = fail;
		worker.postMessage(request);
		return worker;
	};

	const first = launch(
		{ file, track, origin: null, fromFrame: 0, toFrame: null, measureLoudness },
		null,
		(origin) => {
			knownOrigin = origin;
			peaks.setOrigin(origin, duration);
			if (measureLoudness) loudness.reserve(origin.start, duration);
			const frames = Math.ceil((duration - origin.start) * origin.rate);
			const parts = workerCount(duration);
			// Boundaries fall on whole peaks, so no peak is shared by two workers.
			const bounds = Array.from(
				{ length: parts + 1 },
				(_, k) => Math.round((k * frames) / parts / PEAK_FRAMES) * PEAK_FRAMES,
			);
			const lastPeak = Number.MAX_SAFE_INTEGER;
			for (let k = 1; k < parts; k++) {
				const from = bounds[k] ?? 0;
				const to = k === parts - 1 ? null : (bounds[k + 1] ?? null);
				const segment = peaks.addSegment(from / PEAK_FRAMES, to === null ? lastPeak : to / PEAK_FRAMES);
				launch({ file, track, origin, fromFrame: from, toFrame: to, measureLoudness }, segment);
			}
			const firstEnd = parts > 1 ? (bounds[1] ?? frames) : null;
			if (firstEnd !== null) {
				const limit: PeaksLimit = { type: 'limit', toFrame: firstEnd };
				first.postMessage(limit);
			}
			return peaks.addSegment(0, firstEnd === null ? lastPeak : firstEnd / PEAK_FRAMES);
		},
	);

	peaks.onPrioritize = (startTime, endTime) => {
		if (cancelled || peaks.complete || !knownOrigin || peaks.hasRange(startTime, endTime)) return;
		if (priorityTimer !== null) clearTimeout(priorityTimer);
		priorityTimer = setTimeout(() => {
			priorityTimer = null;
			if (cancelled || peaks.complete || !knownOrigin || peaks.hasRange(startTime, endTime)) return;
			const origin = knownOrigin;
			// Clamp priority slice to at most 60s around the visible window so panning stays snappy.
			const from = Math.max(origin.start, startTime);
			const to = Math.min(duration, Math.max(from + 1, Math.min(endTime, from + 60)));
			const fromFrame = Math.floor(((from - origin.start) * origin.rate) / PEAK_FRAMES) * PEAK_FRAMES;
			const toFrame = Math.ceil(((to - origin.start) * origin.rate) / PEAK_FRAMES) * PEAK_FRAMES;
			if (toFrame <= fromFrame) return;
			if (priorityWorker) {
				priorityWorker.terminate();
				priorityWorker = null;
			}
			const segment = peaks.addSegment(fromFrame / PEAK_FRAMES, toFrame / PEAK_FRAMES);
			const worker = new Worker(new URL('../workers/media.worker.ts', import.meta.url), {
				type: 'module',
				name: 'peaks',
			});
			priorityWorker = worker;
			worker.onmessage = (event: MessageEvent<PeaksMessage>) => {
				const message = event.data;
				if (message.type === 'chunk') {
					peaks.append(segment, message.offset, message.data);
					scheduleUpdate();
				} else if (message.type === 'done' || message.type === 'error') {
					if (message.type === 'done')
						segment.read = Math.max(segment.read, Math.min(segment.to, peaks.capacity));
					worker.terminate();
					if (priorityWorker === worker) priorityWorker = null;
					scheduleUpdate();
				}
			};
			worker.onerror = () => {
				worker.terminate();
				if (priorityWorker === worker) priorityWorker = null;
			};
			worker.postMessage({
				file,
				track,
				origin,
				fromFrame,
				toFrame,
				measureLoudness: false,
			} satisfies PeaksRequest);
		}, 120);
	};

	return {
		peaks,
		loudness,
		done,
		cancel: () => {
			cancelled = true;
			stopPriority();
			if (updateFrame) {
				cancelAnimationFrame(updateFrame);
				updateFrame = 0;
			}
			for (const worker of workers) worker.terminate();
			// Whoever waits for the end hears of the stop, rather than waiting forever.
			if (!peaks.complete) settle?.reject(new DOMException('The reading was stopped.', 'AbortError'));
		},
	};
}

interface SharedPeaks {
	file: File;
	track: number | null;
	measureLoudness: boolean;
	reader: PeaksReader;
	listeners: Set<() => void>;
}

/** Waveforms kept, the most recent last: going to another editor and back reads nothing again. */
const shared: SharedPeaks[] = [];
const KEPT_WAVEFORMS = 4;

// A file closed stops being read, and its waveform goes, unless a view still shows it.
onFilesClosed((isGone) => {
	for (const entry of shared.filter((candidate) => candidate.listeners.size === 0 && isGone(candidate.file))) {
		entry.reader.cancel();
		shared.splice(shared.indexOf(entry), 1);
	}
});

/**
 * The waveform of a file's sound track, read once and shared by every editor that shows it:
 * `onUpdate` hears of what is read until `release` is called. The reading goes on, and stays,
 * for the next to show it.
 */
export function sharedPeaks(
	file: File,
	duration: number,
	track: number | null,
	onUpdate: () => void,
	measureLoudness = true,
): { reader: PeaksReader; release: () => void } {
	let entry = shared.find(
		(candidate) =>
			candidate.file === file && candidate.track === track && (!measureLoudness || candidate.measureLoudness),
	);
	if (entry) {
		shared.splice(shared.indexOf(entry), 1);
	} else {
		const listeners = new Set<() => void>();
		const reader = readPeaks(
			file,
			duration,
			() => {
				for (const listener of listeners) listener();
			},
			track,
			measureLoudness,
		);
		reader.done.catch(() => undefined);
		entry = { file, track, measureLoudness, reader, listeners };
		while (shared.length >= KEPT_WAVEFORMS) shared.shift()?.reader.cancel();
	}
	shared.push(entry);
	const { listeners } = entry;
	listeners.add(onUpdate);
	return {
		reader: entry.reader,
		release: () => {
			listeners.delete(onUpdate);
		},
	};
}
