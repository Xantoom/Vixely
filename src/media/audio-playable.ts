import type { InputAudioTrack } from 'mediabunny';

/** Codecs backed by Vixely's built-in WASM decoders in workers. */
const EXTENSION_CODECS = new Set(['ac3', 'eac3', 'dts', 'truehd', 'alac']);

/**
 * Fast playability check that never downloads or bundles extension WASM decoders: returns true
 * immediately for codecs backed by Vixely's built-in WASM extensions (AC-3, E-AC-3, DTS, TrueHD,
 * ALAC), otherwise asks WebCodecs natively.
 */
export async function isAudioPlayable(track: InputAudioTrack): Promise<boolean> {
	const codec = await track.getCodec();
	if (codec && EXTENSION_CODECS.has(codec)) return true;
	return track.canDecode();
}
