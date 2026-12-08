/**
 * Off-main-thread audio playback worker (role `'audio-play'` in `media.worker.ts`).
 * Demuxes the container, decodes audio (including WASM E-AC-3, DTS, TrueHD, ALAC), runs real-time
 * DSP (RNNoise, compressor, WSOLA speed/pitch), and streams planar Float32Array chunks back to
 * `AudioPlayer` with credit-based backpressure so the main thread never stalls.
 */
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { type Range, toOutput } from '@/document/timemap';
import { canDecodeAudio } from '@/media/audio-decoders';
import { findAudioTrack } from '@/media/audio-tracks';
import { DECODER_PREROLL } from '@/media/decoder';
import type { CompressorSettings } from '@/media/dynamics';
import { type Planar, SoundProcessor } from '@/media/sound';
import { SpeedPitch } from '@/media/stretch';
import { loadAudio } from '@/wasm/audio';

export type AudioPlayRequest =
	| { type: 'open'; file: File; track: number | null }
	| {
			type: 'start';
			run: number;
			from: number;
			ranges: readonly Range[];
			denoise: number;
			compressor: CompressorSettings | null;
			speed: number;
			pitch: number;
	  }
	| { type: 'ack'; run: number }
	| { type: 'stop' };

export type AudioPlayResponse =
	| { type: 'opened'; playable: boolean }
	| {
			type: 'chunk';
			run: number;
			data: Float32Array;
			frames: number;
			channels: number;
			sampleRate: number;
			/** Output timeline offset (seconds) for unprocessed chunks; null when DSP-processed sequentially. */
			outputOffset: number | null;
	  }
	| { type: 'end'; run: number };

/** Maximum chunks in flight to the main thread before pausing decoding. */
const MAX_IN_FLIGHT = 6;

export function attachAudioPlayWorker() {
	let input: Input | null = null;
	let sink: AudioSampleSink | null = null;
	let activeRun = 0;
	let inFlight = 0;
	let wake: (() => void) | null = null;

	const post = (message: AudioPlayResponse, transfer: Transferable[] = []) => {
		self.postMessage(message, { transfer });
	};

	const waitRoom = async (run: number) => {
		while (inFlight >= MAX_IN_FLIGHT && run === activeRun) {
			await new Promise<void>((resolve) => {
				wake = resolve;
			});
		}
	};

	const notifyRoom = () => {
		wake?.();
		wake = null;
	};

	async function open(file: File, trackId: number | null) {
		input?.dispose();
		input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		sink = null;
		try {
			const track = await findAudioTrack(input, trackId);
			if (track && (await canDecodeAudio(track))) {
				sink = new AudioSampleSink(track);
				post({ type: 'opened', playable: true });
				return;
			}
		} catch {
			// Unreadable or undecodable track.
		}
		post({ type: 'opened', playable: false });
	}

	async function runPlayback(config: Extract<AudioPlayRequest, { type: 'start' }>) {
		const { run, from, ranges, denoise, compressor, speed, pitch } = config;
		if (!sink || run !== activeRun) return;
		const processing = denoise > 0 || compressor !== null;
		const shaping = speed !== 1 || pitch !== 0;
		const sequential = processing || shaping;
		if (sequential) {
			await loadAudio();
			if (run !== activeRun) return;
		}
		let reducer: SoundProcessor | null = null;
		let shaper: SpeedPitch | null = null;
		try {
			for (const range of ranges) {
				if (run !== activeRun) return;
				if (range.end <= from) continue;
				const start = Math.max(range.start, from);
				const rangeOutput = toOutput(ranges, start);
				for await (const sample of sink.samples(Math.max(0, start - DECODER_PREROLL), range.end)) {
					if (run !== activeRun) {
						sample.close();
						return;
					}
					const sampleRate = sample.sampleRate;
					const channels = sample.numberOfChannels;
					const totalFrames = sample.numberOfFrames;
					const clipStart = Math.max(sample.timestamp, start);
					const clipEnd = Math.min(sample.timestamp + sample.duration, range.end);
					const first = Math.max(0, Math.round((clipStart - sample.timestamp) * sampleRate));
					const last = Math.min(totalFrames, Math.round((clipEnd - sample.timestamp) * sampleRate));
					if (last <= first) {
						sample.close();
						continue;
					}
					const count = last - first;
					const decoded = new Float32Array(count * channels);
					for (let c = 0; c < channels; c++) {
						sample.copyTo(decoded.subarray(c * count, (c + 1) * count), {
							planeIndex: c,
							format: 'f32-planar',
							frameOffset: first,
							frameCount: count,
						});
					}
					sample.close();

					let chunk: Planar = { data: decoded, frames: count };
					if (processing) {
						reducer ??= await SoundProcessor.create({ eq: [], denoise, compressor }, channels, sampleRate);
						if (run !== activeRun) return;
						chunk = reducer.push(chunk);
					}
					if (shaping) {
						shaper ??= new SpeedPitch(channels, sampleRate, speed, pitch);
						chunk = shaper.push(chunk);
					}
					if (chunk.frames === 0 || run !== activeRun) continue;

					await waitRoom(run);
					if (run !== activeRun) return;
					inFlight += 1;
					const outputOffset = sequential ? null : rangeOutput + (clipStart - start);
					post(
						{
							type: 'chunk',
							run,
							data: chunk.data,
							frames: chunk.frames,
							channels,
							sampleRate,
							outputOffset,
						},
						[chunk.data.buffer],
					);
				}
			}
			if (run === activeRun) post({ type: 'end', run });
		} catch {
			// Playback stopped or track failed while reading.
		} finally {
			reducer?.dispose();
			shaper?.dispose();
		}
	}

	self.addEventListener('message', (event: MessageEvent<AudioPlayRequest>) => {
		const message = event.data;
		if (message.type === 'open') {
			void open(message.file, message.track);
		} else if (message.type === 'stop') {
			activeRun += 1;
			inFlight = 0;
			notifyRoom();
		} else if (message.type === 'ack') {
			if (message.run === activeRun) {
				inFlight = Math.max(0, inFlight - 1);
				notifyRoom();
			}
		} else {
			activeRun = message.run;
			inFlight = 0;
			notifyRoom();
			void runPlayback(message);
		}
	});
}
