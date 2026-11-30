/**
 * Changes the speed and pitch of sound as a stream: WSOLA time stretching and Catmull-Rom
 * resampling, executed in `vixely-audio` WebAssembly with `+simd128`.
 */
import { audioModule } from '@/wasm/audio';
import type { SpeedPitchProcessor } from '@/wasm/vixely-audio/vixely_audio.js';
import type { Planar } from './planar';

/** Semitones a pitch may move, down or up. */
export const PITCH_RANGE = { min: -12, max: 12 } as const;

/**
 * Speed and pitch changed apart, as a stream: `speed` sets how long the audio lasts, `semitones`
 * how high it sounds. Call `dispose()` when finished to release WebAssembly memory.
 */
export class SpeedPitch {
	private readonly processor: SpeedPitchProcessor;

	constructor(channels: number, sampleRate: number, speed: number, semitones: number) {
		const wasm = audioModule();
		if (!wasm) throw new Error('vixely-audio must be loaded before constructing SpeedPitch.');
		this.processor = new wasm.SpeedPitchProcessor(channels, sampleRate, speed, semitones);
	}

	push(chunk: Planar): Planar {
		if (chunk.frames === 0) return chunk;
		const data = this.processor.push(chunk.data, chunk.frames);
		return { data, frames: this.processor.ready_frames() };
	}

	/** The rest of the output, once the input has ended, up to the length the speed asks for. */
	flush(): Planar {
		const data = this.processor.flush();
		return { data, frames: this.processor.ready_frames() };
	}

	dispose(): void {
		this.processor.free();
	}
}

/** Changes playback speed without changing pitch (`SpeedPitch` with 0 semitones). */
export class TimeStretcher extends SpeedPitch {
	constructor(channels: number, sampleRate: number, speed: number) {
		super(channels, sampleRate, speed, 0);
	}
}
