/**
 * Worker-only audio encoding pipeline: decodes kept ranges, runs `vixely-audio` WebAssembly DSP
 * (denoise, compressor, EQ, WSOLA speed/pitch, TPDF dither) and streams encoded audio to the target.
 */
import {
	ALL_FORMATS,
	type AudioCodec,
	AudioSample,
	AudioSampleSink,
	AudioSampleSource,
	BlobSource,
	Input,
	Output,
	Quality,
} from 'mediabunny';
import type { GainPoint } from '@/document/gain-curve';
import { canDecodeAudio } from '@/media/audio-decoders';
import { ensureEncoder } from '@/media/audio-encoders';
import { findAudioTrack } from '@/media/audio-tracks';
import { DECODER_PREROLL } from '@/media/decoder';
import { changesSound, type Planar, SoundProcessor } from '@/media/sound';
import { SpeedPitch } from '@/media/stretch';
import { loadAudio } from '@/wasm/audio';
import { audioLength, envelope, keptRanges, pitchOf, soundChanges, speedOf, timeShaped } from './document';
import {
	AUDIO_FORMATS,
	type ExportAudioOptions,
	outputChannels,
	outputFormat,
	outputRate,
	outputTags,
} from './formats';

/** Size a lossless export will reach, in bytes, to choose a WAV layout that can hold it. */
function pcmBytes(seconds: number, rate: number, channels: number, depth: number): number {
	return seconds * rate * channels * (depth / 8);
}

/** Reads the volume curve along increasing output times, one segment at a time. */
class CurveReader {
	private index = 0;
	constructor(private points: readonly GainPoint[]) {}

	at(time: number): number {
		const points = this.points;
		while (this.index < points.length - 1 && (points[this.index + 1]?.time ?? 0) <= time) this.index += 1;
		const before = points[this.index];
		const after = points[this.index + 1];
		if (!before) return 1;
		if (!after || after.time <= before.time || time <= before.time) return before.gain;
		return before.gain + ((after.gain - before.gain) * (time - before.time)) / (after.time - before.time);
	}
}

/**
 * Exports the audio as edited. The source is decoded in order, range by range, and every sample
 * goes through `vixely-audio` WebAssembly DSP (denoise, compressor, EQ, WSOLA speed/pitch, TPDF
 * dither) and the volume curve; the result streams straight to the encoder and destination, so
 * memory stays flat whatever the length.
 */
export async function encodeAudioInline({
	file,
	track: trackId,
	doc,
	settings,
	source,
	save,
	signal,
	onProgress,
}: ExportAudioOptions) {
	const info = AUDIO_FORMATS[settings.format];
	const ranges = keptRanges(doc);
	// What the file lasts once sped up or slowed down.
	const length = audioLength(doc);
	const rate = outputRate(settings, source);
	const channels = outputChannels(settings, source);
	const depth = info.bitDepth ? settings.bitDepth : 16;
	const codec: AudioCodec = settings.format === 'wav' ? (depth === 24 ? 'pcm-s24' : 'pcm-s16') : info.codec;
	const bitrate = info.bitrates.length > 0 ? settings.bitrate * 1000 : undefined;
	const changes = soundChanges(doc);
	const shaped = timeShaped(doc);
	// Rounding to 16 bits after a volume change leaves a faint distortion on quiet passages;
	// a little triangular noise (dither) turns it into an inaudible hiss, as mastering tools do.
	const dither =
		depth === 16 &&
		info.bitDepth &&
		(doc.gain !== 0 || doc.fadeIn > 0 || doc.fadeOut > 0 || changesSound(changes) || shaped);
	if (changesSound(changes) || shaped) await loadAudio();
	await ensureEncoder(codec, { numberOfChannels: channels, sampleRate: rate, bitrate });

	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const output = new Output({
		format: outputFormat(settings, pcmBytes(length, rate, channels, depth)),
		target: save.target,
	});
	let processor: SoundProcessor | null = null;
	let shaper: SpeedPitch | null = null;
	try {
		const track = await findAudioTrack(input, trackId);
		if (!track) throw new Error('The file has no audio track.');
		await canDecodeAudio(track);
		const encoder = new AudioSampleSource({
			codec,
			quality: bitrate ? new Quality({ bitrate }) : undefined,
			transform: {
				numberOfChannels: channels,
				sampleRate: rate,
				sampleFormat: info.bitDepth ? (depth === 24 ? 's32' : 's16') : undefined,
			},
		});
		output.addAudioTrack(encoder);
		output.setMetadataTags(await outputTags(input, settings));
		await output.start();

		const curve = new CurveReader(envelope(doc));
		let ditherSeed = (Date.now() ^ 0x9e37_79b9) >>> 0;
		const sink = new AudioSampleSink(track);
		let sampleRate = 0;
		let planes = 0;
		/** Frames through the volume curve, before the speed change; and frames encoded. */
		let curved = 0;
		let written = 0;

		/** Applies 16-bit triangular PDF dither in place (zero WASM copy). */
		const applyTpdfDither = (samples: Float32Array, seed: number): number => {
			let state = seed >>> 0 || 0x6d2b79f5;
			const scale = (1 / 4_294_967_296) * (1 / 32_768);
			for (let i = 0; i < samples.length; i++) {
				state ^= state << 13;
				state ^= state >>> 17;
				state ^= state << 5;
				const r1 = state >>> 0;
				state ^= state << 13;
				state ^= state >>> 17;
				state ^= state << 5;
				const r2 = state >>> 0;
				samples[i] = (samples[i] ?? 0) + (r1 - r2) * scale;
			}
			return state >>> 0;
		};

		/** Hands audio to the encoder, dithered in place when needed. */
		const send = async ({ data, frames }: Planar) => {
			if (frames === 0) return;
			if (dither) ditherSeed = applyTpdfDither(data, ditherSeed);
			const edited = new AudioSample({
				data,
				format: 'f32-planar',
				numberOfChannels: planes,
				sampleRate,
				timestamp: written / sampleRate,
			});
			written += frames;
			// Waits for the encoder and the disk, so decoding never runs far ahead of them.
			await encoder.add(edited);
			edited.close();
			onProgress(Math.min(1, written / sampleRate / length));
		};

		/** Applies the volume curve to processed audio, then the speed and pitch. */
		const emit = async ({ data, frames }: Planar) => {
			if (frames === 0) return;
			const outputTime = curved / sampleRate;
			for (let i = 0; i < frames; i++) {
				const gain = curve.at(outputTime + i / sampleRate);
				for (let c = 0; c < planes; c++) {
					const at = c * frames + i;
					data[at] = (data[at] ?? 0) * gain;
				}
			}
			curved += frames;
			if (shaped) {
				shaper ??= new SpeedPitch(planes, sampleRate, speedOf(doc), pitchOf(doc));
				await send(shaper.push({ data, frames }));
			} else await send({ data, frames });
		};

		for (const range of ranges) {
			const from = Math.max(0, range.start - DECODER_PREROLL);
			// Ranges are encoded in order, each after the previous one.
			for await (const sample of sink.samples(from, range.end)) {
				if (signal.aborted) {
					sample.close();
					throw new DOMException('The export was stopped.', 'AbortError');
				}
				sampleRate = sample.sampleRate;
				planes = sample.numberOfChannels;
				const frames = sample.numberOfFrames;
				const first = Math.max(0, Math.round((range.start - sample.timestamp) * sampleRate));
				const last = Math.min(frames, Math.round((range.end - sample.timestamp) * sampleRate));
				if (last <= first) {
					sample.close();
					continue;
				}
				const count = last - first;
				const data = new Float32Array(count * planes);
				for (let c = 0; c < planes; c++) {
					sample.copyTo(data.subarray(c * count, (c + 1) * count), {
						planeIndex: c,
						format: 'f32-planar',
						frameOffset: first,
						frameCount: count,
					});
				}
				sample.close();
				// The noise reduction, compressor and equalizer run on the kept audio in one WASM pass.
				processor ??= await SoundProcessor.create(changes, planes, sampleRate);
				await emit(processor.push({ data, frames: count }));
			}
		}
		if (processor) await emit(processor.finish());
		// Set inside `emit`, which TypeScript does not follow.
		const activeShaper = shaper as SpeedPitch | null;
		if (activeShaper) await send(activeShaper.flush());
		await output.finalize();
		await save.commit();
	} catch (error) {
		await output.cancel().catch(() => undefined);
		await save.discard().catch(() => undefined);
		throw error;
	} finally {
		processor?.dispose();
		(shaper as SpeedPitch | null)?.dispose();
		input.dispose();
	}
}
