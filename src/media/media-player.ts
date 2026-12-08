import type { GainPoint } from '@/document/gain-curve';
import { type Range, toOutput, toSource, totalLength } from '@/document/timemap';
import type { TransferredFrame, VideoPlayRequest, VideoPlayResponse } from '@/workers/video-play.worker';
import { AudioPlayer } from './audio-player';
import { type AudioTrackInfo, listAudioTracks } from './audio-tracks';
import { withSharedInput } from './container-cache';
import type { HeardSound } from './sound';

export type { TransferredFrame };

export interface MediaDetails {
	/** Seconds. */
	duration: number;
	/** Displayed size of the picture, rotation applied; null for audio files. */
	video: { width: number; height: number } | null;
	/** Every audio track of the file, playable or not. */
	audioTracks: AudioTrackInfo[];
}

/** Draws one picture; the underlying `VideoFrame` is closed right after. */
export type Painter = (picture: TransferredFrame) => void;

/** How far pictures may lag behind the clock before decoding jumps ahead, in seconds. */
const CATCH_UP = 0.5;
/** Seeks closer than this apart (ms) are treated as scrubbing and show the nearest keyframe first. */
const SCRUB_WINDOW_MS = 180;
/** Delay after scrubbing stops (ms) before refining from the keyframe to the exact target frame. */
const SCRUB_REFINE_MS = 110;

async function nextFrame(): Promise<void> {
	await new Promise((resolve) => requestAnimationFrame(resolve));
}

/** The track players start with: the default one this browser can play, else the first it can. */
function firstAudioTrack(tracks: AudioTrackInfo[]): AudioTrackInfo | null {
	const playable = tracks.filter((track) => track.playable);
	return playable.find((track) => track.default && !track.commentary) ?? playable[0] ?? null;
}

/**
 * Plays a video file into a canvas, with one of its audio tracks. Both video demuxing/decoding
 * (`video-play`) and audio demuxing/decoding/DSP (`audio-play`) run off the main thread in
 * `media.worker.ts`; zero-copy `VideoFrame` handles are transferred to the main thread for WebGL2
 * or 2D canvas presentation, keeping the UI at 120 fps even on 4K HEVC + E-AC-3/TrueHD files.
 */
export class MediaPlayer {
	/** Called on every animation frame while playing, and when playback stops by itself. */
	onTime: (time: number) => void = () => {};
	onStateChange: (playing: boolean) => void = () => {};
	/** Called when another audio track starts playing. */
	onAudioTrack: (track: number | null) => void = () => {};
	readonly ready: Promise<MediaDetails>;

	private file: File;
	private worker: Worker;
	private videoReady: Promise<{ video: { width: number; height: number } | null; firstPicture: number }>;
	private audio: AudioPlayer | null = null;
	private audioTrackId: number | null = null;
	private audioRun = 0;
	private audioReady: Promise<void> = Promise.resolve();
	/** The file's own audio tracks. */
	private ownTracks: AudioTrackInfo[] = [];
	/** Sound from other files heard over the pictures, by negative ID, as tracks of the video. */
	private added: ReadonlyMap<number, File> = new Map();
	/** A track from another file asked for before it was given. */
	private wanted: number | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private duration = 0;
	/** Parts of the file played, in order; the whole file unless an editor removed passages. */
	private ranges: Range[] | null = null;
	/** How fast it plays, pitch kept. */
	private speed = 1;
	/** Fades in and out of the sound, in seconds of what is heard. */
	private fade = { in: 0, out: 0 };
	/** How each audio track is heard, by ID: its level and sound changes as the editor sets them. */
	private sounds: ReadonlyMap<number, HeardSound> = new Map();
	/** Draws a picture on the canvas; the default fits it in, as it comes. */
	private painter: Painter | null = null;
	/** Canvases attached, the last one drawn on. */
	private views: { canvas: HTMLCanvasElement; painter: Painter | null }[] = [];
	/** Page clock, for files without sound: page time at which an output time played. */
	private anchor = { page: 0, output: 0 };
	private position = 0;
	private clockPlaying = false;
	/** Incremented on every start and stop: frames from an older run are closed and ignored. */
	private run = 0;
	private frameQueue: TransferredFrame[] = [];
	private frameWake: (() => void) | null = null;
	private frameEnded = false;
	private lastSeekAt = 0;
	private refineTimer: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;

	constructor(file: File) {
		this.file = file;
		this.worker = new Worker(new URL('../workers/media.worker.ts', import.meta.url), {
			type: 'module',
			name: 'video-play',
		});
		let resolveVideo: (info: {
			video: { width: number; height: number } | null;
			firstPicture: number;
		}) => void = () => undefined;
		this.videoReady = new Promise((resolve) => {
			resolveVideo = resolve;
		});
		this.worker.addEventListener('message', (event: MessageEvent<VideoPlayResponse>) => {
			const message = event.data;
			if (message.type === 'opened') {
				resolveVideo({ video: message.video, firstPicture: message.firstPicture });
			} else if (message.type === 'still') {
				try {
					if (!this.disposed && !this.playing) this.draw(message);
				} finally {
					message.frame.close();
				}
			} else if (message.type === 'frame') {
				if (this.disposed || message.run !== this.run) {
					message.frame.close();
					return;
				}
				this.frameQueue.push(message);
				this.frameWake?.();
				this.frameWake = null;
			} else if (message.type === 'end') {
				if (message.run === this.run) {
					this.frameEnded = true;
					this.frameWake?.();
					this.frameWake = null;
				}
			}
		});
		this.worker.addEventListener('error', () => {
			resolveVideo({ video: null, firstPicture: 0 });
		});
		this.post({ type: 'open', file });
		this.ready = this.open();
	}

	private post(message: VideoPlayRequest) {
		if (!this.disposed) this.worker.postMessage(message);
	}

	private async open(): Promise<MediaDetails> {
		const [{ duration, audioTracks }, { video }] = await Promise.all([
			withSharedInput(this.file, async (input) => {
				const [tracks, dur] = await Promise.all([listAudioTracks(input), input.computeDuration()]);
				return { duration: dur, audioTracks: tracks };
			}),
			this.videoReady,
		]);
		this.duration = duration;
		this.ownTracks = audioTracks;
		const first = firstAudioTrack(audioTracks);
		// Initialize audio in the background so the first video frame renders without waiting for
		// extension WASM decoders (AC-3/DTS/TrueHD) to download.
		if (first) {
			this.audioReady = this.useAudio(first.id).catch(() => undefined);
		}
		return { duration, video, audioTracks };
	}

	get playing(): boolean {
		return this.audio ? this.audio.playing : this.clockPlaying;
	}

	/** ID of the audio track heard, null when none plays. */
	get audioTrack(): number | null {
		return this.audioTrackId;
	}

	time(): number {
		if (this.audio) return this.audio.time();
		if (!this.clockPlaying) return this.position;
		const ranges = this.played();
		const output = this.anchor.output + ((performance.now() - this.anchor.page) / 1000) * this.speed;
		return toSource(ranges, Math.min(totalLength(ranges), output));
	}

	/** Plays another audio track from the same moment, or none (null). */
	async setAudioTrack(id: number | null) {
		await this.ready;
		this.wanted = id !== null && id < 0 && !this.added.has(id) ? id : null;
		if (this.disposed || id === this.audioTrackId || this.wanted !== null) return;
		const wasPlaying = this.playing;
		const time = this.time();
		if (wasPlaying) this.pause();
		this.position = time;
		await this.useAudio(id);
		this.audio?.seek(time);
		if (wasPlaying) await this.play();
	}

	/**
	 * Sound from other files, by negative ID, offered as tracks of the video: they play from its
	 * start, over the same passages. One no longer given gives way to the file's own sound.
	 */
	async setAddedAudio(files: ReadonlyMap<number, File>) {
		this.added = files;
		await this.ready;
		const current = this.audioTrackId;
		if (this.wanted !== null && files.has(this.wanted)) await this.setAudioTrack(this.wanted);
		else if (current !== null && current < 0 && !files.has(current))
			await this.setAudioTrack(firstAudioTrack(this.ownTracks)?.id ?? null);
	}

	private async useAudio(id: number | null) {
		const run = (this.audioRun += 1);
		this.audio?.dispose();
		this.audio = null;
		this.audioTrackId = null;
		const added = id !== null && id < 0 ? this.added.get(id) : undefined;
		if (id !== null && (id >= 0 || added)) {
			const audio = added ? new AudioPlayer(added) : new AudioPlayer(this.file, id);
			if (await audio.playable()) {
				if (this.disposed || run !== this.audioRun) {
					audio.dispose();
					return;
				}
				audio.setPlan(this.plan(id));
				audio.onTime = (time) => {
					this.onTime(time);
				};
				audio.onStateChange = (playing) => {
					if (!playing) this.stopPictures();
					this.onStateChange(playing);
				};
				audio.seek(this.position);
				this.audio = audio;
				this.audioTrackId = id;
			} else {
				audio.dispose();
			}
		}
		if (run === this.audioRun) this.onAudioTrack(this.audioTrackId);
	}

	/**
	 * Where pictures are drawn. The caller sizes it; `redraw` shows the current frame again. A
	 * painter draws each picture its own way (the video editor's, with its edits); by default a
	 * picture is fitted in the canvas as it comes. Returns a function that detaches it.
	 */
	attach(canvas: HTMLCanvasElement | null, painter: Painter | null = null): () => void {
		if (!canvas) {
			this.views = [];
			this.show(null);
			return () => undefined;
		}
		const view = { canvas, painter };
		this.views.push(view);
		this.show(view);
		return () => {
			const top = this.views.at(-1) === view;
			this.views = this.views.filter((entry) => entry !== view);
			if (top) this.show(this.views.at(-1) ?? null);
		};
	}

	private show(view: { canvas: HTMLCanvasElement; painter: Painter | null } | null) {
		this.canvas = view?.canvas ?? null;
		this.painter = view?.painter ?? null;
		this.redraw();
	}

	redraw() {
		if (!this.playing) this.post({ type: 'still', time: this.time(), fast: false });
	}

	async play() {
		this.clearRefine();
		await this.ready;
		await this.audioReady;
		if (this.disposed || this.playing) return;
		if (this.audio && !(await this.audio.play())) {
			this.audio.dispose();
			this.audio = null;
		}
		if (this.disposed) return;
		if (!this.audio) {
			const ranges = this.played();
			const output = toOutput(ranges, this.position);
			this.anchor = { page: performance.now(), output: output >= totalLength(ranges) - 0.01 ? 0 : output };
			this.clockPlaying = true;
			this.onStateChange(true);
			void this.tick(this.run);
		}
		void this.playPictures(this.run, this.time());
	}

	pause() {
		if (!this.playing) return;
		this.position = this.time();
		this.stopPictures();
		if (this.audio) {
			this.audio.pause();
		} else {
			this.clockPlaying = false;
			this.onStateChange(false);
		}
		if (!this.hasDrawnFrame) this.post({ type: 'still', time: this.position, fast: false });
	}

	seek(time: number) {
		const target = Math.min(this.duration || Infinity, Math.max(0, time));
		this.position = target;
		if (this.audio) this.audio.seek(target);
		if (!this.playing) {
			const now = performance.now();
			const scrubbing = now - this.lastSeekAt < SCRUB_WINDOW_MS;
			this.lastSeekAt = now;
			this.clearRefine();
			this.post({ type: 'still', time: target, fast: scrubbing });
			if (scrubbing) {
				this.refineTimer = setTimeout(() => {
					this.refineTimer = null;
					if (!this.disposed && !this.playing) this.post({ type: 'still', time: this.position, fast: false });
				}, SCRUB_REFINE_MS);
			}
			return;
		}
		this.clearRefine();
		this.stopPictures();
		if (!this.audio) {
			this.anchor = { page: performance.now(), output: toOutput(this.played(), target) };
			if (this.clockPlaying) void this.tick(this.run);
		}
		void this.playPictures(this.run, target);
	}

	dispose() {
		this.disposed = true;
		this.clearRefine();
		this.stopPictures();
		this.audio?.dispose();
		this.worker.terminate();
	}

	private clearRefine() {
		if (this.refineTimer !== null) {
			clearTimeout(this.refineTimer);
			this.refineTimer = null;
		}
	}

	private drainQueue() {
		for (const item of this.frameQueue) item.frame.close();
		this.frameQueue.length = 0;
		this.frameEnded = false;
		this.frameWake?.();
		this.frameWake = null;
	}

	private stopPictures() {
		this.run += 1;
		this.drainQueue();
		this.post({ type: 'stop' });
	}

	/** The page clock of files without sound: reports time and stops at the end. */
	private async tick(run: number) {
		while (run === this.run && this.clockPlaying) {
			const time = this.time();
			this.onTime(time);
			const ranges = this.played();
			if (toOutput(ranges, time) >= totalLength(ranges)) {
				this.position = ranges.at(-1)?.end ?? this.duration;
				this.clockPlaying = false;
				this.stopPictures();
				this.onStateChange(false);
				return;
			}
			await nextFrame();
		}
	}

	setRanges(ranges: Range[] | null) {
		const time = this.time();
		this.ranges = ranges;
		this.audio?.setPlan(this.plan());
		if (this.clockPlaying) this.anchor = { page: performance.now(), output: toOutput(this.played(), time) };
	}

	setShaping(speed: number, fade: { in: number; out: number }) {
		const time = this.time();
		this.speed = speed;
		this.fade = fade;
		this.audio?.setPlan(this.plan());
		if (this.clockPlaying) this.anchor = { page: performance.now(), output: toOutput(this.played(), time) };
	}

	setSounds(sounds: ReadonlyMap<number, HeardSound>) {
		this.sounds = sounds;
		this.audio?.setPlan(this.plan());
	}

	private plan(id = this.audioTrackId) {
		const ranges = this.played();
		const heard = id === null ? undefined : this.sounds.get(id);
		const gain = heard?.gain ?? 1;
		const fades = this.fadeEnvelope(totalLength(ranges));
		const envelope =
			gain === 1
				? fades
				: fades.length > 0
					? fades.map((point) => ({ time: point.time, gain: point.gain * gain }))
					: [{ time: 0, gain }];
		return { ranges, envelope, speed: this.speed, sound: heard?.sound ?? undefined };
	}

	private fadeEnvelope(length: number): GainPoint[] {
		const fadeIn = this.fade.in * this.speed;
		const fadeOut = this.fade.out * this.speed;
		if (fadeIn <= 0 && fadeOut <= 0) return [];
		const points: GainPoint[] = [];
		if (fadeIn > 0) points.push({ time: 0, gain: 0 }, { time: fadeIn, gain: 1 });
		if (fadeOut > 0) points.push({ time: Math.max(fadeIn, length - fadeOut), gain: 1 }, { time: length, gain: 0 });
		return points;
	}

	private played(): Range[] {
		return this.ranges ?? [{ start: 0, end: this.duration }];
	}

	private hasDrawnFrame = false;

	private draw(picture: TransferredFrame) {
		this.hasDrawnFrame = true;
		if (this.painter) {
			this.painter(picture);
			return;
		}
		const context = this.canvas?.getContext('2d');
		if (!context || !this.canvas) return;
		const cw = this.canvas.width;
		const ch = this.canvas.height;
		context.clearRect(0, 0, cw, ch);
		const rotated = picture.rotation === 90 || picture.rotation === 270;
		const sw = rotated ? picture.height : picture.width;
		const sh = rotated ? picture.width : picture.height;
		const scale = Math.min(cw / sw, ch / sh);
		const dw = picture.width * scale;
		const dh = picture.height * scale;
		context.save();
		context.translate(cw / 2, ch / 2);
		if (picture.rotation) context.rotate((picture.rotation * Math.PI) / 180);
		context.drawImage(picture.frame, -dw / 2, -dh / 2, dw, dh);
		context.restore();
	}

	/** Waits for the next decoded frame from the worker, or null when the run stops or ends. */
	private async nextDecoded(run: number): Promise<TransferredFrame | null> {
		while (run === this.run && this.frameQueue.length === 0 && !this.frameEnded) {
			await new Promise<void>((resolve) => {
				this.frameWake = resolve;
			});
		}
		if (run !== this.run) return null;
		const item = this.frameQueue.shift() ?? null;
		if (item) this.post({ type: 'ack', run });
		return item;
	}

	/** Consumes decoded `VideoFrame`s from the worker and draws each when the clock reaches it. */
	private async playPictures(run: number, from: number) {
		this.drainQueue();
		this.post({ type: 'play', run, from });
		let next: TransferredFrame | null = null;
		let behind = false;
		try {
			while (run === this.run && (next = await this.nextDecoded(run))) {
				if (next.timestamp + next.duration < this.time() - CATCH_UP) {
					behind = true;
					break;
				}
				while (run === this.run && next.timestamp > this.time() + 0.004) {
					await nextFrame();
				}
				if (run !== this.run) break;
				if (next.timestamp + next.duration >= this.time()) this.draw(next);
				next.frame.close();
				next = null;
			}
		} finally {
			next?.frame.close();
		}
		if (behind && run === this.run) void this.playPictures(run, this.time());
	}
}
