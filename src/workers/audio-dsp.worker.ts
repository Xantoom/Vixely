/**
 * Runs real-time playback DSP (`vixely-audio` RNNoise, compressor, WSOLA speed/pitch) off the
 * main thread so `AudioPlayer` never stalls the UI while playing edited audio.
 */
import type { CompressorSettings } from '@/media/dynamics';
import { type Planar, SoundProcessor } from '@/media/sound';
import { SpeedPitch } from '@/media/stretch';
import { loadAudio } from '@/wasm/audio';

export type AudioDspRequest =
	| {
			type: 'init';
			run: number;
			channels: number;
			sampleRate: number;
			denoise: number;
			compressor: CompressorSettings | null;
			speed: number;
			pitch: number;
	  }
	| { type: 'push'; id: number; run: number; data: Float32Array; frames: number }
	| { type: 'reset' };

export type AudioDspResponse =
	| { type: 'chunk'; id: number; data: Float32Array; frames: number }
	| { type: 'error'; id: number; message: string };

let activeRun = -1;
let reducer: SoundProcessor | null = null;
let shaper: SpeedPitch | null = null;
let ready: Promise<void> | null = null;

function disposeChain() {
	reducer?.dispose();
	reducer = null;
	shaper?.dispose();
	shaper = null;
	ready = null;
}

async function setup(config: Extract<AudioDspRequest, { type: 'init' }>) {
	disposeChain();
	activeRun = config.run;
	await loadAudio();
	if (activeRun !== config.run) return;
	let nextReducer: SoundProcessor | null = null;
	if (config.denoise > 0 || config.compressor !== null) {
		nextReducer = await SoundProcessor.create(
			{ eq: [], denoise: config.denoise, compressor: config.compressor },
			config.channels,
			config.sampleRate,
		);
	}
	if (activeRun !== config.run) {
		nextReducer?.dispose();
		return;
	}
	reducer = nextReducer;
	if (config.speed !== 1 || config.pitch !== 0) {
		shaper = new SpeedPitch(config.channels, config.sampleRate, config.speed, config.pitch);
	}
}

async function handlePush(message: Extract<AudioDspRequest, { type: 'push' }>) {
	if (ready) await ready;
	if (message.run !== activeRun) {
		const empty = new Float32Array(0);
		self.postMessage({ type: 'chunk', id: message.id, data: empty, frames: 0 } satisfies AudioDspResponse, {
			transfer: [empty.buffer],
		});
		return;
	}
	let chunk: Planar = { data: message.data, frames: message.frames };
	if (reducer) chunk = reducer.push(chunk);
	if (shaper) chunk = shaper.push(chunk);
	self.postMessage(
		{ type: 'chunk', id: message.id, data: chunk.data, frames: chunk.frames } satisfies AudioDspResponse,
		{ transfer: [chunk.data.buffer] },
	);
}

self.addEventListener('message', (event: MessageEvent<AudioDspRequest>) => {
	const message = event.data;
	if (message.type === 'reset') {
		activeRun = -1;
		disposeChain();
		return;
	}
	if (message.type === 'init') {
		const pending = setup(message);
		pending.catch(() => undefined);
		ready = pending;
		return;
	}
	void handlePush(message).catch((error: unknown) => {
		self.postMessage({
			type: 'error',
			id: message.id,
			message: error instanceof Error ? error.message : String(error),
		} satisfies AudioDspResponse);
	});
});
