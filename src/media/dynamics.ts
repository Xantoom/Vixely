/**
 * A compressor, as a stream: loud passages are turned down, then the whole is turned up again, so
 * a voice that comes and goes sounds even. Channels share one gain, so the stereo image holds.
 * Processing runs in `vixely-audio` WebAssembly (`SoundChain`).
 */
import { audioModule } from '@/wasm/audio';
import type { SoundChain } from '@/wasm/vixely-audio/vixely_audio.js';
import type { Planar } from './planar';

export interface CompressorSettings {
	/** Level above which the sound is turned down, in dBFS. */
	threshold: number;
	/** How much: 4 turns 4 dB over the threshold into 1. */
	ratio: number;
	/** Gain added afterwards, in dB. */
	makeup: number;
}

/**
 * The settings for an amount from 0 (none) to 1 (strong), around the sound's own loudness
 * (`reference`, in LUFS): the louder passages of this sound are the ones evened out, whatever
 * its level. The makeup brings the loudness back near where it was.
 */
export function compressorFor(amount: number, reference: number): CompressorSettings {
	const threshold = reference + 6 - 10 * amount;
	const ratio = 1.5 + 3.5 * amount;
	const makeup = Math.max(0, (1 - 1 / ratio) * (reference + 3 - threshold));
	return { threshold, ratio, makeup };
}

export function sameCompressor(a: CompressorSettings | null, b: CompressorSettings | null): boolean {
	return (
		a === b ||
		(a !== null && b !== null && a.threshold === b.threshold && a.ratio === b.ratio && a.makeup === b.makeup)
	);
}

/** Standalone linked-channel compressor backed by `vixely-audio` WebAssembly. */
export class Compressor {
	private readonly chain: SoundChain;

	constructor(channels: number, rate: number, settings: CompressorSettings) {
		const wasm = audioModule();
		if (!wasm) throw new Error('vixely-audio must be loaded before constructing Compressor.');
		this.chain = new wasm.SoundChain(
			channels,
			rate,
			0,
			true,
			settings.threshold,
			settings.ratio,
			settings.makeup,
			new Float64Array(0),
		);
	}

	/** Compresses planar audio in place. */
	process({ data, frames }: Planar): void {
		if (frames <= 0) return;
		const out = this.chain.process(data, frames);
		data.set(out);
	}

	dispose(): void {
		this.chain.free();
	}
}
