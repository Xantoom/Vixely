/**
 * Apple Lossless (ALAC), decoded packet by packet by `vixely-audio` (Symphonia) through
 * Mediabunny's `CustomAudioDecoder`, keeping memory O(1) even for multi-gigabyte 24-bit files.
 */
import { type AudioCodec, AudioSample, CustomAudioDecoder, type EncodedPacket, registerDecoder } from 'mediabunny';
import { loadAudio } from '@/wasm/audio';
import type { AlacDecoder as WasmAlacDecoder } from '@/wasm/vixely-audio/vixely_audio.js';

function descriptionBytes(description: AllowSharedBufferSource | undefined): Uint8Array {
	if (!description) throw new Error('ALAC: missing decoder description');
	return ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
		: new Uint8Array(description);
}

class AlacAudioDecoder extends CustomAudioDecoder {
	static override supports(codec: AudioCodec): boolean {
		return codec === 'alac';
	}

	private decoder: WasmAlacDecoder | null = null;
	private channels = 0;
	private rate = 0;

	override async init() {
		const audio = await loadAudio();
		const decoder = new audio.AlacDecoder(descriptionBytes(this.config.description));
		this.decoder = decoder;
		this.channels = decoder.channels();
		this.rate = decoder.rate();
	}

	override decode(packet: EncodedPacket) {
		const { decoder } = this;
		if (!decoder || this.channels <= 0 || this.rate <= 0) return;
		const data = decoder.decode(packet.data);
		if (data.length === 0) return;
		this.onSample(
			new AudioSample({
				data,
				format: 'f32-planar',
				numberOfChannels: this.channels,
				sampleRate: this.rate,
				timestamp: packet.timestamp,
			}),
		);
	}

	override flush() {
		this.decoder?.reset();
	}

	override close() {
		this.decoder?.free();
		this.decoder = null;
	}
}

let registered = false;

export function registerAlacDecoder() {
	if (registered) return;
	registered = true;
	registerDecoder(AlacAudioDecoder);
}
