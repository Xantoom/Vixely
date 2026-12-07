import { canEncodeAudio } from 'mediabunny';

let registered = false;

/**
 * Ensures an AAC encoder is available: uses the browser's native WebCodecs encoder when present,
 * otherwise lazily loads the WebAssembly AAC encoder.
 */
export async function ensureAacEncoder(options: { numberOfChannels: number; sampleRate: number; bitrate?: number }) {
	if (registered) return;
	if (await canEncodeAudio('aac', options)) return;
	(await import('@mediabunny/aac-encoder')).registerAacEncoder();
	registered = true;
}
