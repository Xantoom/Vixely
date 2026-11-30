/**
 * What changes the sound itself, rather than its volume: the equalizer, the compressor and the
 * noise reduction. Playback runs the equalizer on Web Audio filters and exports run the full
 * chain in a single `vixely-audio` WebAssembly pass (`SoundChain`), using the same RBJ formulas
 * so both sound alike.
 */
import { audioModule, loadAudio } from '@/wasm/audio';
import type { SoundChain } from '@/wasm/vixely-audio/vixely_audio.js';
import type { CompressorSettings } from './dynamics';
import type { Planar } from './planar';

export type { Planar };

type BandKind = 'lowshelf' | 'peaking' | 'highshelf';

export interface EqBand {
	kind: BandKind;
	/** Centre or corner frequency, in hertz. */
	frequency: number;
}

/** The equalizer's bands: rumble and bass, body, voice, presence, air. */
export const EQ_BANDS: readonly EqBand[] = [
	{ kind: 'lowshelf', frequency: 80 },
	{ kind: 'peaking', frequency: 250 },
	{ kind: 'peaking', frequency: 1000 },
	{ kind: 'peaking', frequency: 4000 },
	{ kind: 'highshelf', frequency: 12_000 },
];

/** Width of the peaking bands: about an octave and a half. */
export const EQ_Q = 1;

export const EQ_RANGE = { min: -12, max: 12 } as const;

export const FLAT_EQ: readonly number[] = EQ_BANDS.map(() => 0);

export type EqPresetId = 'flat' | 'voice' | 'bass' | 'bass-cut' | 'treble' | 'warm' | 'bright';

/** Gains of each band, in dB, for the usual needs. */
export const EQ_PRESETS: Record<EqPresetId, readonly number[]> = {
	flat: FLAT_EQ,
	voice: [-6, -2, 1, 4, 2],
	bass: [6, 3, 0, 0, 0],
	'bass-cut': [-12, -3, 0, 0, 0],
	treble: [0, 0, 0, 3, 6],
	warm: [3, 2, 0, -2, -3],
	bright: [-2, 0, 0, 3, 4],
};

export const EQ_PRESET_IDS: EqPresetId[] = ['flat', 'voice', 'bass', 'bass-cut', 'treble', 'warm', 'bright'];

function isFlat(eq: readonly number[]): boolean {
	return eq.every((gain) => gain === 0);
}

/** Normalized coefficients [b0, b1, b2, a1, a2] of one band, as a Web Audio BiquadFilterNode computes them. */
function coefficients(band: EqBand, gain: number, rate: number): [number, number, number, number, number] {
	const a = 10 ** (gain / 40);
	const w0 = (2 * Math.PI * Math.min(band.frequency, rate / 2 - 1)) / rate;
	const cos = Math.cos(w0);
	const sin = Math.sin(w0);
	let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
	if (band.kind === 'peaking') {
		const alpha = sin / (2 * EQ_Q);
		b0 = 1 + alpha * a;
		b1 = -2 * cos;
		b2 = 1 - alpha * a;
		a0 = 1 + alpha / a;
		a1 = -2 * cos;
		a2 = 1 - alpha / a;
	} else {
		// Shelves with a slope of 1, as Web Audio draws them.
		const alpha = (sin / 2) * Math.SQRT2;
		const root = 2 * Math.sqrt(a) * alpha;
		if (band.kind === 'lowshelf') {
			b0 = a * (a + 1 - (a - 1) * cos + root);
			b1 = 2 * a * (a - 1 - (a + 1) * cos);
			b2 = a * (a + 1 - (a - 1) * cos - root);
			a0 = a + 1 + (a - 1) * cos + root;
			a1 = -2 * (a - 1 + (a + 1) * cos);
			a2 = a + 1 + (a - 1) * cos - root;
		} else {
			b0 = a * (a + 1 + (a - 1) * cos + root);
			b1 = -2 * a * (a - 1 + (a + 1) * cos);
			b2 = a * (a + 1 + (a - 1) * cos - root);
			a0 = a + 1 - (a - 1) * cos + root;
			a1 = 2 * (a - 1 - (a + 1) * cos);
			a2 = a + 1 - (a - 1) * cos - root;
		}
	}
	return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

/** Gain of the whole equalizer at a frequency, in dB: for tests and for drawing its curve. */
export function responseAt(eq: readonly number[], frequency: number, rate: number): number {
	const w = (2 * Math.PI * frequency) / rate;
	let total = 0;
	EQ_BANDS.forEach((band, index) => {
		const [b0, b1, b2, a1, a2] = coefficients(band, eq[index] ?? 0, rate);
		// |H(e^jw)| from the numerator and denominator at z = e^jw.
		const re = (c0: number, c1: number, c2: number) => c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w);
		const im = (c1: number, c2: number) => -c1 * Math.sin(w) - c2 * Math.sin(2 * w);
		const numerator = Math.hypot(re(b0, b1, b2), im(b1, b2));
		const denominator = Math.hypot(re(1, a1, a2), im(a1, a2));
		total += 20 * Math.log10(numerator / denominator);
	});
	return total;
}

/** The equalizer over planar audio, backed by `vixely-audio` WebAssembly. */
export class Equalizer {
	private readonly chain: SoundChain | null;

	constructor(eq: readonly number[], channels: number, rate: number) {
		if (isFlat(eq)) {
			this.chain = null;
			return;
		}
		const wasm = audioModule();
		if (!wasm) throw new Error('vixely-audio must be loaded before constructing Equalizer.');
		this.chain = new wasm.SoundChain(channels, rate, 0, false, 0, 1, 0, Float64Array.from(eq));
	}

	/** Filters `frames` frames of planar audio in place. */
	process(planar: Float32Array, frames: number): void {
		if (!this.chain || frames <= 0) return;
		const out = this.chain.process(planar, frames);
		planar.set(out);
	}

	dispose(): void {
		this.chain?.free();
	}
}

export interface SoundChanges {
	eq: readonly number[];
	/** Share of denoised sound, 0 to 1; 0 leaves the sound as it is. */
	denoise: number;
	/** Loud passages turned down, after the noise reduction; absent or null for none. */
	compressor?: CompressorSettings | null;
}

/** How a track is heard: its level as a linear factor, and its sound changes, if any. */
export interface HeardSound {
	gain: number;
	sound: SoundChanges | null;
}

function makeChain(
	wasm: NonNullable<ReturnType<typeof audioModule>>,
	changes: SoundChanges,
	channels: number,
	rate: number,
	allowDenoise: boolean,
): SoundChain | null {
	const denoise = allowDenoise ? changes.denoise : 0;
	const comp = changes.compressor ?? null;
	const eq = isFlat(changes.eq) ? [] : changes.eq;
	if (denoise <= 0 && !comp && eq.length === 0) return null;
	return new wasm.SoundChain(
		channels,
		rate,
		denoise,
		comp !== null,
		comp?.threshold ?? 0,
		comp?.ratio ?? 1,
		comp?.makeup ?? 0,
		Float64Array.from(eq),
	);
}

/**
 * The noise reduction, the compressor then the equalizer, run in a single `vixely-audio`
 * WebAssembly pass over a stream of planar audio. The output lines up with the input and has the
 * same length once `finish` is called, but may come a little behind it when denoising.
 */
export class SoundProcessor {
	private constructor(private readonly chain: SoundChain | null) {}

	static async create(changes: SoundChanges, channels: number, rate: number): Promise<SoundProcessor> {
		if (!changesSound(changes)) return new SoundProcessor(null);
		const wasm = await loadAudio();
		return new SoundProcessor(makeChain(wasm, changes, channels, rate, true));
	}

	/**
	 * The compressor and the equalizer alone, ready at once once `loadAudio()` has resolved: for
	 * sound processed synchronously inside a Mediabunny conversion callback.
	 */
	static immediate(changes: SoundChanges, channels: number, rate: number): SoundProcessor {
		const comp = changes.compressor ?? null;
		if (!comp && isFlat(changes.eq)) return new SoundProcessor(null);
		const wasm = audioModule();
		if (!wasm) throw new Error('vixely-audio must be loaded before calling SoundProcessor.immediate.');
		return new SoundProcessor(makeChain(wasm, changes, channels, rate, false));
	}

	push(input: Planar): Planar {
		if (!this.chain || input.frames === 0) return input;
		const data = this.chain.process(input.data, input.frames);
		return { data, frames: this.chain.ready_frames() };
	}

	/** What is still held back, once all the input is in. */
	finish(): Planar {
		if (!this.chain) return { data: new Float32Array(0), frames: 0 };
		const data = this.chain.finish();
		return { data, frames: this.chain.ready_frames() };
	}

	dispose(): void {
		this.chain?.free();
	}
}

/** Whether the sound itself changes, which rules out copying it as it is. */
export function changesSound(changes: SoundChanges): boolean {
	return changes.denoise > 0 || !isFlat(changes.eq) || Boolean(changes.compressor);
}
