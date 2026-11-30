/**
 * Sound taken apart and put back on the edited time: a decoded sample is clipped to the source
 * ranges kept, each piece moved to where its range lands in the output, and its level changed.
 */
import { AudioSample } from 'mediabunny';
import type { Range } from '@/document/timemap';
import { type SoundChanges, SoundProcessor } from '@/media/sound';

/** A source range and how far it moves to land in the output, in seconds. */
export interface Placed {
	range: Range;
	shift: number;
}

/** Ranges laid back to back from the start of the output. */
export function placeRanges(ranges: readonly Range[]): Placed[] {
	const placed: Placed[] = [];
	let at = 0;
	for (const range of ranges) {
		placed.push({ range, shift: at - range.start });
		at += range.end - range.start;
	}
	return placed;
}

/** Linear factor of a change in decibels. */
export function gainOf(decibels: number): number {
	return 10 ** (decibels / 20);
}

/**
 * The pieces of a sample that fall in the placed ranges, moved to their output times, their level
 * multiplied by `gain`. `offset` turns the sample's timestamps into source seconds.
 */
export function placeAudio(
	sample: AudioSample,
	placed: readonly Placed[],
	offset: number,
	gain: number,
): AudioSample[] {
	const start = sample.timestamp + offset;
	const end = start + sample.duration;
	const pieces: AudioSample[] = [];
	for (const { range, shift } of placed) {
		const from = Math.max(start, range.start);
		const to = Math.min(end, range.end);
		if (to <= from) continue;
		if (from === start && to === end && gain === 1) {
			const whole = sample.clone();
			whole.setTimestamp(from + shift);
			pieces.push(whole);
			continue;
		}
		const frameOffset = Math.round((from - start) * sample.sampleRate);
		const frameCount = Math.min(sample.numberOfFrames - frameOffset, Math.round((to - from) * sample.sampleRate));
		if (frameCount <= 0) continue;
		const channels = sample.numberOfChannels;
		const data = new Float32Array(frameCount * channels);
		for (let plane = 0; plane < channels; plane++) {
			sample.copyTo(data.subarray(plane * frameCount, (plane + 1) * frameCount), {
				planeIndex: plane,
				format: 'f32-planar',
				frameOffset,
				frameCount,
			});
		}
		if (gain !== 1) {
			for (let index = 0; index < data.length; index++) {
				data[index] = Math.max(-1, Math.min(1, (data[index] ?? 0) * gain));
			}
		}
		pieces.push(
			new AudioSample({
				data,
				format: 'f32-planar',
				numberOfChannels: channels,
				sampleRate: sample.sampleRate,
				timestamp: from + shift,
			}),
		);
	}
	return pieces;
}

/**
 * The compressor and the equalizer run over pieces of sound in order, their state carried from
 * one piece to the next so the sound flows on without clicks.
 */
export class PieceSound {
	private processor: SoundProcessor | null = null;

	constructor(private readonly changes: SoundChanges) {}

	/** Processes planar audio in place through the compressor and equalizer, clamped to [-1, 1]. */
	processPlanar(data: Float32Array, frames: number, channels: number, rate: number): Float32Array {
		this.processor ??= SoundProcessor.immediate(this.changes, channels, rate);
		const out = this.processor.push({ data, frames }).data;
		for (let index = 0; index < out.length; index++) {
			out[index] = Math.max(-1, Math.min(1, out[index] ?? 0));
		}
		return out;
	}

	/** The pieces with their sound changed. Pieces other than `input` itself were made for this and are closed. */
	apply(pieces: AudioSample[], input: AudioSample): AudioSample[] {
		return pieces.map((piece) => {
			const channels = piece.numberOfChannels;
			const frames = piece.numberOfFrames;
			const data = new Float32Array(frames * channels);
			for (let plane = 0; plane < channels; plane++) {
				piece.copyTo(data.subarray(plane * frames, (plane + 1) * frames), {
					planeIndex: plane,
					format: 'f32-planar',
				});
			}
			const out = this.processPlanar(data, frames, channels, piece.sampleRate);
			const changed = new AudioSample({
				data: out,
				format: 'f32-planar',
				numberOfChannels: channels,
				sampleRate: piece.sampleRate,
				timestamp: piece.timestamp,
			});
			if (piece !== input) piece.close();
			return changed;
		});
	}

	dispose(): void {
		this.processor?.dispose();
		this.processor = null;
	}
}
