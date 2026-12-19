import { describe, expect, it } from 'bun:test';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import { initAudioSync } from '@/wasm/audio';
import audioWasmUrl from '@/wasm/vixely-audio/vixely_audio_bg.wasm?url&inline';
import alacFile from './fixtures/alac.m4a?url&inline';
import stream from './fixtures/truehd.m2ts?url&inline';

/** What only patches/mediabunny makes work, which an update of Mediabunny can silently break. */
describe('patched Mediabunny', () => {
	it('reads the TrueHD of a Blu-ray transport stream', async () => {
		const file = await (await fetch(stream)).arrayBuffer();
		const input = new Input({ source: new BufferSource(file), formats: ALL_FORMATS });
		const audio = await input.getPrimaryAudioTrack();
		expect(await audio?.getCodec()).toBe('truehd');
		expect(await audio?.getNumberOfChannels()).toBe(6);
		expect(await input.computeDuration()).toBeGreaterThan(0.3);
	});

	it('reads and streams ALAC packets from MP4/M4A through vixely-audio', async () => {
		const [alacResponse, wasmResponse] = await Promise.all([fetch(alacFile), fetch(audioWasmUrl)]);
		const [file, wasmBytes] = await Promise.all([alacResponse.arrayBuffer(), wasmResponse.arrayBuffer()]);
		const wasm = await initAudioSync(wasmBytes);
		const input = new Input({ source: new BufferSource(file), formats: ALL_FORMATS });
		try {
			const audio = await input.getPrimaryAudioTrack();
			expect(await audio?.getCodec()).toBe('alac');
			expect(await audio?.getNumberOfChannels()).toBe(2);
			expect(await audio?.getSampleRate()).toBe(48_000);
			const config = await audio?.getDecoderConfig();
			expect(config?.description).toBeDefined();
			const desc = config?.description;
			const cookie =
				desc && ArrayBuffer.isView(desc)
					? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength)
					: new Uint8Array(desc ?? new ArrayBuffer(0));
			const decoder = new wasm.AlacDecoder(cookie);
			try {
				expect(decoder.channels()).toBe(2);
				expect(decoder.rate()).toBe(48_000);
				expect(decoder.bits()).toBe(16);
				let totalFrames = 0;
				let peak = 0;
				if (audio) {
					const sink = new EncodedPacketSink(audio);
					for await (const packet of sink.packets()) {
						const samples = decoder.decode(packet.data);
						totalFrames += samples.length / 2;
						for (const value of samples) peak = Math.max(peak, Math.abs(value));
					}
				}
				expect(totalFrames).toBeGreaterThanOrEqual(9000);
				// FFmpeg's lavfi sine defaults to amplitude 0.125, split across stereo by 1/sqrt(2).
				expect(peak).toBeCloseTo(0.125 / Math.SQRT2, 3);
			} finally {
				decoder.free();
			}
		} finally {
			input.dispose();
		}
	});
});
