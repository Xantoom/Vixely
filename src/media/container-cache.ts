import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { onFilesClosed } from './session';

interface Entry {
	input: Input;
	active: number;
	timer: ReturnType<typeof setTimeout> | null;
}

/** How long a parsed container index stays cached after the last metadata reader finishes. */
const IDLE_MS = 5_000;

const cache = new WeakMap<File, Entry>();
const live = new Set<Entry>();

function drop(file: File, entry: Entry) {
	if (entry.timer !== null) {
		clearTimeout(entry.timer);
		entry.timer = null;
	}
	if (cache.get(file) === entry) cache.delete(file);
	live.delete(entry);
	entry.input.dispose();
}

onFilesClosed(() => {
	for (const entry of live) {
		if (entry.active > 0) continue;
		if (entry.timer !== null) {
			clearTimeout(entry.timer);
			entry.timer = null;
		}
		live.delete(entry);
		entry.input.dispose();
	}
});

/**
 * Acquires a shared Mediabunny `Input` for `file` for long-lived callers such as `MediaPlayer`.
 * Callers must invoke `release()` when done; the underlying `Input` stays alive while any caller
 * holds it and is disposed automatically after a short idle period or when files are closed.
 */
export function acquireSharedInput(file: File): { input: Input; release: () => void } {
	let entry = cache.get(file);
	if (!entry || !live.has(entry)) {
		entry = { input: new Input({ source: new BlobSource(file), formats: ALL_FORMATS }), active: 0, timer: null };
		cache.set(file, entry);
		live.add(entry);
	}
	if (entry.timer !== null) {
		clearTimeout(entry.timer);
		entry.timer = null;
	}
	entry.active += 1;
	let released = false;
	const current = entry;
	return {
		input: current.input,
		release() {
			if (released) return;
			released = true;
			current.active = Math.max(0, current.active - 1);
			if (current.active === 0 && live.has(current)) {
				current.timer = setTimeout(() => {
					if (current.active === 0) drop(file, current);
				}, IDLE_MS);
			}
		},
	};
}

/**
 * Runs `fn` with a shared Mediabunny `Input` for `file` so opening a large MKV/MP4 doesn't
 * re-parse its container index (`moov` / `Cues`) separately for probing, track listing, source
 * format detection, bitrate sampling and the info report. Disposed automatically when idle or
 * when files are closed.
 */
export async function withSharedInput<T>(file: File, fn: (input: Input) => Promise<T>): Promise<T> {
	const { input, release } = acquireSharedInput(file);
	try {
		return await fn(input);
	} finally {
		release();
	}
}
