import { type AudioCodec, canEncodeAudio } from 'mediabunny';
import { ensureAacEncoder } from './aac-encoder';

const registered = new Set<AudioCodec>();

/**
 * Worker-only audio encoder loader: uses the browser's native encoder when available, otherwise
 * lazily loads the WebAssembly encoder for MP3, AAC or FLAC. Kept out of main-thread imports so
 * Vite never emits duplicate MP3/FLAC encoder bundles alongside `_worker_assets/`.
 */
export async function ensureEncoder(
	codec: AudioCodec,
	options: { numberOfChannels: number; sampleRate: number; bitrate?: number },
) {
	if (codec === 'aac') {
		await ensureAacEncoder(options);
		return;
	}
	if (registered.has(codec) || codec.startsWith('pcm-')) return;
	if (await canEncodeAudio(codec, options)) return;
	if (codec === 'mp3') (await import('@mediabunny/mp3-encoder')).registerMp3Encoder();
	else if (codec === 'flac') (await import('@mediabunny/flac-encoder')).registerFlacEncoder();
	else return;
	registered.add(codec);
}
