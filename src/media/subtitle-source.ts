/**
 * The subtitle tracks of a video file (Matroska, WebM, MP4, QuickTime), read in a worker. The
 * worker reads only the parts of the file it needs, so a film of several gigabytes lists its
 * tracks at once. A track is read a batch of lines at a time: the file's index says where each
 * line is, and the lines of a batch are read all at once.
 */

export interface SubtitleTrackInfo {
	/** Track number in the file. */
	id: number;
	/** Matroska codec ID (`S_TEXT/ASS`) or MP4 sample entry (`tx3g`). */
	codec: string;
	/** ISO 639-2 (`fre`) or BCP 47 (`fr-FR`), `und` when unknown. */
	language: string;
	name: string;
	default: boolean;
	forced: boolean;
	/** False for compressed tracks this reader can't unpack, and fragmented MP4 files. */
	readable: boolean;
}

/** A video or audio track of a Matroska file, listed with the subtitles for remuxing. */
export interface MediaTrackInfo {
	/** Track number in the file. */
	id: number;
	kind: 'video' | 'audio';
	codec: string;
	language: string;
	name: string;
	default: boolean;
}

export interface AttachmentInfo {
	name: string;
	mime: string;
	size: number;
}

/** Packets of a track: times in milliseconds, data of packet `k` at `offsets[k]..offsets[k + 1]`. */
export interface ExtractedTrack {
	starts: Float64Array;
	/** NaN when the file doesn't say. */
	durations: Float64Array;
	offsets: Uint32Array;
	data: Uint8Array;
	/** Setup data, such as the ASS header of ASS tracks. */
	codecPrivate: Uint8Array;
}

/** Lines `from..from + count` of a track, and how many it has. */
export interface TrackBatch {
	packets: ExtractedTrack;
	/** Lines of the whole track. */
	total: number;
	/** Start of the line after the batch, in milliseconds; NaN when unknown or none. */
	next: number;
}

export type SubtitleSourceRequest =
	| { type: 'open'; file: File }
	| { type: 'extract'; tracks: number[] }
	| { type: 'batch'; track: number; from: number; count: number }
	| { type: 'attachments'; indices: number[] };

export type SubtitleSourceResponse =
	| { type: 'opened'; tracks: SubtitleTrackInfo[]; media: MediaTrackInfo[]; attachments: AttachmentInfo[] }
	| { type: 'progress'; share: number }
	| { type: 'extracted'; tracks: ExtractedTrack[] }
	| ({ type: 'batch' } & TrackBatch)
	| { type: 'attachments'; files: Uint8Array[] }
	| { type: 'error'; message: string };

/** Font files among attachments, by MIME type or extension (muxers write both kinds of types). */
function isFont(attachment: AttachmentInfo): boolean {
	return /font|truetype|opentype|sfnt/i.test(attachment.mime) || /\.(ttf|otf|ttc|woff2?)$/i.test(attachment.name);
}

/** Header metadata cached per File so `mediaReport` never spawns a second `subs.worker.ts`. */
const headerCache = new WeakMap<
	File,
	{ tracks: SubtitleTrackInfo[]; media: MediaTrackInfo[]; attachments: AttachmentInfo[] }
>();

export function cachedSubtitleHeader(
	file: File,
): { tracks: SubtitleTrackInfo[]; media: MediaTrackInfo[]; attachments: AttachmentInfo[] } | null {
	return headerCache.get(file) ?? null;
}

export class SubtitleSource {
	readonly tracks: SubtitleTrackInfo[];
	/** Video and audio tracks of Matroska files; empty for MP4. */
	readonly media: MediaTrackInfo[];
	readonly attachments: AttachmentInfo[];
	private worker: Worker;
	/** One request at a time: each waits for the previous one. */
	private queue: Promise<unknown> = Promise.resolve();
	/** Answers asked ahead by `readAhead`, taken by the first request that matches. */
	private batchesAhead = new Map<string, Promise<TrackBatch>>();
	private fontsAhead: Promise<Uint8Array[]> | null = null;

	private constructor(
		worker: Worker,
		tracks: SubtitleTrackInfo[],
		media: MediaTrackInfo[],
		attachments: AttachmentInfo[],
	) {
		this.worker = worker;
		this.tracks = tracks;
		this.media = media;
		this.attachments = attachments;
	}

	static async open(file: File): Promise<SubtitleSource> {
		const worker = new Worker(new URL('../workers/subs.worker.ts', import.meta.url), { type: 'module' });
		try {
			const opened = await request(worker, { type: 'open', file });
			if (opened.type !== 'opened') throw new Error('Unexpected answer.');
			headerCache.set(file, { tracks: opened.tracks, media: opened.media, attachments: opened.attachments });
			return new SubtitleSource(worker, opened.tracks, opened.media, opened.attachments);
		} catch (error) {
			worker.terminate();
			throw error;
		}
	}

	/** Reads several tracks in one pass over the file; results come in the order asked. */
	async extract(tracks: number[], onProgress: (share: number) => void): Promise<ExtractedTrack[]> {
		const answer = await this.enqueue(async () =>
			request(this.worker, { type: 'extract', tracks }, onProgress, (reject) => {
				this.rejectInFlight = reject;
			}),
		);
		if (answer.type !== 'extracted') throw new Error('Unexpected answer.');
		return answer.tracks;
	}

	/**
	 * Lines `from..from + count` of a track. A track the file's index doesn't cover is read whole
	 * the first time, then handed out a batch at a time: `onProgress` follows that reading.
	 */
	async batch(track: number, from: number, count: number, onProgress?: (share: number) => void): Promise<TrackBatch> {
		const key = `${track}:${from}:${count}`;
		const early = this.batchesAhead.get(key);
		this.batchesAhead.delete(key);
		if (early) return early;
		const answer = await this.enqueue(async () =>
			request(this.worker, { type: 'batch', track, from, count }, onProgress, (reject) => {
				this.rejectInFlight = reject;
			}),
		);
		if (answer.type !== 'batch') throw new Error('Unexpected answer.');
		return answer;
	}

	/** The attached fonts, for the subtitle renderer. */
	async fonts(): Promise<Uint8Array[]> {
		const early = this.fontsAhead;
		this.fontsAhead = null;
		if (early) return early;
		const indices = this.attachments.flatMap((attachment, index) => (isFont(attachment) ? [index] : []));
		if (indices.length === 0) return [];
		const answer = await this.enqueue(async () =>
			request(this.worker, { type: 'attachments', indices }, undefined, (reject) => {
				this.rejectInFlight = reject;
			}),
		);
		return answer.type === 'attachments' ? answer.files : [];
	}

	/**
	 * Starts reading what will be asked first, while the rest of the page gets ready: the first
	 * `count` lines of a track, and the attached fonts.
	 */
	readAhead(track: number | null, count: number) {
		if (track !== null) {
			const batch = this.batch(track, 0, count);
			batch.catch(() => undefined);
			this.batchesAhead.set(`${track}:0:${count}`, batch);
		}
		if (this.attachments.some(isFont)) {
			const fonts = this.fonts();
			fonts.catch(() => undefined);
			this.fontsAhead = fonts;
		}
	}

	close() {
		this.closed = true;
		this.worker.terminate();
		this.rejectInFlight?.(new DOMException('The subtitle reader was closed.', 'AbortError'));
		this.rejectInFlight = null;
	}

	private closed = false;
	private rejectInFlight: ((error: Error) => void) | null = null;

	private async enqueue<T>(task: () => Promise<T>): Promise<T> {
		const run = async () => {
			if (this.closed) throw new DOMException('The subtitle reader was closed.', 'AbortError');
			return task();
		};
		const next = this.queue.then(run, run);
		this.queue = next.catch(() => undefined);
		return next;
	}
}

async function request(
	worker: Worker,
	message: SubtitleSourceRequest,
	onProgress?: (share: number) => void,
	onReject?: (reject: ((error: Error) => void) | null) => void,
): Promise<SubtitleSourceResponse> {
	return new Promise((resolve, reject) => {
		onReject?.(reject);
		const finish = (cb: () => void) => {
			onReject?.(null);
			cb();
		};
		worker.onmessage = (event: MessageEvent<SubtitleSourceResponse>) => {
			const answer = event.data;
			if (answer.type === 'progress') {
				onProgress?.(answer.share);
				return;
			}
			if (answer.type === 'error') {
				finish(() => {
					reject(new Error(answer.message));
				});
			} else {
				finish(() => {
					resolve(answer);
				});
			}
		};
		worker.onerror = () => {
			finish(() => {
				reject(new Error('The subtitle reader stopped.'));
			});
		};
		worker.postMessage(message);
	});
}
