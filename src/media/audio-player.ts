import { type GainPoint, gainAt } from '@/document/gain-curve';
import { type Range, sameRanges, toOutput, toSource, totalLength } from '@/document/timemap';
import type { AudioPlayRequest, AudioPlayResponse } from '@/workers/audio-play.worker';
import { sameCompressor } from './dynamics';
import { listeningGain, useListening } from './listening';
import { EQ_BANDS, EQ_Q, type SoundChanges } from './sound';

/** What to play: the source ranges in order, the volume curve over output time, and the sound changes. */
export interface PlaybackPlan {
	ranges: readonly Range[];
	envelope: readonly GainPoint[];
	/** Equalizer gains and noise reduction; absent plays the sound as it is. */
	sound?: SoundChanges;
	/** How fast it plays, pitch kept; absent plays at normal speed. */
	speed?: number;
	/** Pitch shift in semitones; absent plays at normal pitch. */
	pitch?: number;
}

const NO_CHANGES: SoundChanges = { eq: [], denoise: 0, compressor: null };

/** Delay before the first scheduled buffer starts, so decoding isn't already behind the clock. */
const START_DELAY = 0.06;
/** How far ahead of the clock decoded audio is scheduled, in seconds. */
const LOOKAHEAD = 1.5;
/** Milliseconds to wait for an audio output before deciding there is none (headless environments). */
const OUTPUT_WAIT = 400;

/**
 * Plays an audio track (standalone file or track of a video) through Web Audio, with real-time
 * equalizer, volume curve, cuts, speed/pitch and noise reduction. Demuxing, decoding (including
 * WASM E-AC-3, DTS, TrueHD and ALAC) and DSP all run in `media.worker.ts` (`'audio-play'`),
 * streaming planar Float32Array chunks with zero-copy transfer so the main thread stays at 120 fps.
 */
export class AudioPlayer {
	/** Called on every animation frame while playing, and when playback stops by itself. */
	onTime: (source: number) => void = () => {};
	onStateChange: (playing: boolean) => void = () => {};

	private worker: Worker;
	private ready: Promise<boolean>;
	private context: AudioContext | null = null;
	private gain: GainNode | null = null;
	/** How loud the person listening wants it, after the edits' volume. */
	private output: GainNode | null = null;
	private stopListening: (() => void) | null = null;
	/** The equalizer's filters, one per band, before the gain. */
	private filters: BiquadFilterNode[] = [];
	private plan: PlaybackPlan = { ranges: [], envelope: [] };
	private nodes = new Set<AudioBufferSourceNode>();
	/** Incremented on every start and stop: chunks from an older run are ignored. */
	private run = 0;
	/** Web Audio time at which the given output time plays. */
	private anchor = { context: 0, output: 0 };
	private position = 0;
	private frame = 0;
	private disposed = false;
	/** Sequential frame counter for DSP-processed runs. */
	private emitted = 0;
	/** Pending timers waiting to ack chunks once within LOOKAHEAD. */
	private ackTimers = new Set<ReturnType<typeof setTimeout>>();

	constructor(file: File, track: number | null = null) {
		this.worker = new Worker(new URL('../workers/media.worker.ts', import.meta.url), {
			type: 'module',
			name: 'audio-play',
		});
		let resolveReady: (playable: boolean) => void = () => undefined;
		this.ready = new Promise<boolean>((resolve) => {
			resolveReady = resolve;
		});
		this.worker.addEventListener('message', (event: MessageEvent<AudioPlayResponse>) => {
			const message = event.data;
			if (message.type === 'opened') {
				resolveReady(message.playable);
			} else if (message.type === 'chunk') {
				this.handleChunk(message);
			}
		});
		this.worker.addEventListener('error', () => {
			resolveReady(false);
		});
		this.post({ type: 'open', file, track });
	}

	private post(message: AudioPlayRequest) {
		if (!this.disposed) this.worker.postMessage(message);
	}

	/** Whether this browser (or Vixely's WASM decoders) can decode the track. */
	async playable(): Promise<boolean> {
		return this.ready;
	}

	get playing(): boolean {
		return this.frame !== 0;
	}

	private get speed(): number {
		return this.plan.speed ?? 1;
	}

	/** Output time, on the kept ranges before the speed change, at a time of the sound clock. */
	private outputAt(contextTime: number): number {
		return this.anchor.output + Math.max(0, contextTime - this.anchor.context) * this.speed;
	}

	/** Current source time. */
	time(): number {
		if (!this.playing || !this.context) return this.position;
		return toSource(this.plan.ranges, this.outputAt(this.context.currentTime));
	}

	/**
	 * Updates what is played. A new volume curve applies at once; new ranges restart playback from
	 * the same moment, so a cut made while listening is heard right away.
	 */
	setPlan(plan: PlaybackPlan) {
		const sound = plan.sound ?? NO_CHANGES;
		const before = this.plan.sound ?? NO_CHANGES;
		const restart =
			!sameRanges(plan.ranges, this.plan.ranges) ||
			(plan.speed ?? 1) !== this.speed ||
			(plan.pitch ?? 0) !== (this.plan.pitch ?? 0) ||
			sound.denoise !== before.denoise ||
			!sameCompressor(sound.compressor ?? null, before.compressor ?? null);
		const time = this.time();
		this.plan = plan;
		this.setFilters();
		if (!this.playing) return;
		if (restart) void this.start(time).catch(() => undefined);
		else this.scheduleEnvelope();
	}

	seek(source: number) {
		if (this.playing) void this.start(source).catch(() => undefined);
		else this.position = source;
	}

	/** Starts playing; false when the sound can't be heard, as on a device without any output. */
	async play(): Promise<boolean> {
		const end = totalLength(this.plan.ranges);
		const output = toOutput(this.plan.ranges, this.position);
		return this.start(output >= end - 0.01 ? (this.plan.ranges[0]?.start ?? 0) : this.position);
	}

	pause() {
		if (!this.playing) return;
		this.position = this.time();
		this.stop();
		this.onStateChange(false);
	}

	dispose() {
		this.disposed = true;
		this.stopListening?.();
		this.stop();
		this.worker.terminate();
		void this.context?.close();
	}

	private stop() {
		this.run += 1;
		this.emitted = 0;
		for (const timer of this.ackTimers) clearTimeout(timer);
		this.ackTimers.clear();
		this.post({ type: 'stop' });
		cancelAnimationFrame(this.frame);
		this.frame = 0;
		for (const node of this.nodes) {
			node.onended = null;
			node.stop();
			node.disconnect();
		}
		this.nodes.clear();
	}

	private ensureContext(): { context: AudioContext; gain: GainNode } {
		if (!this.context || !this.gain) {
			const context = new AudioContext({ latencyHint: 'playback' });
			this.context = context;
			this.gain = context.createGain();
			this.filters = EQ_BANDS.map((band) => {
				const filter = context.createBiquadFilter();
				filter.type = band.kind;
				filter.frequency.value = band.frequency;
				filter.Q.value = EQ_Q;
				return filter;
			});
			// Sources → equalizer → volume → speakers.
			[...this.filters, this.gain].reduce((from, to) => {
				from.connect(to);
				return to;
			});
			const output = context.createGain();
			output.gain.value = listeningGain(useListening.getState());
			this.output = output;
			this.stopListening = useListening.subscribe((state) => {
				output.gain.setTargetAtTime(listeningGain(state), context.currentTime, 0.015);
			});
			this.gain.connect(output);
			output.connect(context.destination);
			this.setFilters();
		}
		return { context: this.context, gain: this.gain };
	}

	private get inlet(): AudioNode | null {
		return this.filters[0] ?? this.gain;
	}

	private setFilters() {
		const eq = this.plan.sound?.eq ?? [];
		this.filters.forEach((filter, index) => {
			filter.gain.value = eq[index] ?? 0;
		});
	}

	private async start(source: number): Promise<boolean> {
		if (!(await this.ready) || this.disposed) return false;
		const wasPlaying = this.playing;
		this.stop();
		const run = this.run;
		const { context } = this.ensureContext();
		if (context.state !== 'running') {
			const started = await Promise.race([
				context.resume().then(
					() => true,
					() => false,
				),
				new Promise<false>((resolve) => {
					setTimeout(() => {
						resolve(false);
					}, OUTPUT_WAIT);
				}),
			]);
			if (!started) {
				if (wasPlaying) this.onStateChange(false);
				return false;
			}
		}
		if (run !== this.run) return true;

		const ranges = this.plan.ranges;
		const output = toOutput(ranges, source);
		this.position = toSource(ranges, output);
		this.anchor = { context: context.currentTime + START_DELAY, output };
		this.emitted = 0;
		this.scheduleEnvelope();
		this.frame = requestAnimationFrame(this.tick);
		if (!wasPlaying) this.onStateChange(true);

		this.post({
			type: 'start',
			run,
			from: this.position,
			ranges,
			denoise: this.plan.sound?.denoise ?? 0,
			compressor: this.plan.sound?.compressor ?? null,
			speed: this.speed,
			pitch: this.plan.pitch ?? 0,
		});
		return true;
	}

	private handleChunk(chunk: Extract<AudioPlayResponse, { type: 'chunk' }>) {
		if (chunk.run !== this.run || !this.context || !this.inlet) return;
		const context = this.context;
		const inlet = this.inlet;
		const buffer = context.createBuffer(chunk.channels, chunk.frames, chunk.sampleRate);
		for (let c = 0; c < chunk.channels; c++) {
			buffer.getChannelData(c).set(chunk.data.subarray(c * chunk.frames, (c + 1) * chunk.frames));
		}
		const when =
			chunk.outputOffset === null
				? this.anchor.context + this.emitted / chunk.sampleRate
				: this.anchor.context + (chunk.outputOffset - this.anchor.output) / this.speed;
		if (chunk.outputOffset === null) this.emitted += chunk.frames;

		const late = Math.max(0, context.currentTime - when);
		if (buffer.duration > late) {
			const node = context.createBufferSource();
			node.buffer = buffer;
			node.connect(inlet);
			node.onended = () => {
				node.disconnect();
				this.nodes.delete(node);
			};
			node.start(when + late, late, buffer.duration - late);
			this.nodes.add(node);
		}

		// Delay ack if we are already scheduled well ahead of the clock, keeping worker RAM flat.
		const aheadMs = (when - context.currentTime - LOOKAHEAD) * 1000;
		const run = chunk.run;
		if (aheadMs > 20) {
			const timer = setTimeout(() => {
				this.ackTimers.delete(timer);
				if (run === this.run) this.post({ type: 'ack', run });
			}, aheadMs);
			this.ackTimers.add(timer);
		} else {
			this.post({ type: 'ack', run });
		}
	}

	private tick = () => {
		if (!this.context) return;
		const output = this.outputAt(this.context.currentTime);
		const end = totalLength(this.plan.ranges);
		if (output >= end) {
			this.position = this.plan.ranges.at(-1)?.end ?? 0;
			this.stop();
			this.onTime(this.position);
			this.onStateChange(false);
			return;
		}
		const run = this.run;
		this.onTime(toSource(this.plan.ranges, output));
		if (run === this.run) this.frame = requestAnimationFrame(this.tick);
	};

	/** Schedules the volume curve from now on, on the output timeline of the current run. */
	private scheduleEnvelope() {
		const context = this.context;
		const param = this.gain?.gain;
		if (!context || !param) return;
		const points = this.plan.envelope;
		const now = Math.max(context.currentTime, this.anchor.context);
		const output = this.outputAt(now);
		param.cancelScheduledValues(0);
		param.setValueAtTime(gainAt(points, output), now);
		for (const point of points) {
			if (point.time <= output) continue;
			param.linearRampToValueAtTime(
				point.gain,
				this.anchor.context + (point.time - this.anchor.output) / this.speed,
			);
		}
	}
}
