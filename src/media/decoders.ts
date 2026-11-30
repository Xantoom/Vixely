import type { InputAudioTrack, InputVideoTrack } from 'mediabunny';
import { canDecodeAudio, ensureAudioDecoder } from './audio-decoders';

let prores: Promise<void> | null = null;

/** Loads the ProRes decoder when needed; nothing for other video codecs. */
async function ensureVideoDecoder(codec: string | null): Promise<void> {
	if (codec !== 'prores') return;
	prores ??= import('@mediabunny/prores')
		.then((module) => {
			module.registerProresDecoder();
		})
		.catch((error: unknown) => {
			prores = null;
			throw error;
		});
	await prores.catch(() => undefined);
}

/** Whether the video track can be decoded here, with extension decoders when needed. */
export async function canDecodeVideo(track: InputVideoTrack): Promise<boolean> {
	await ensureVideoDecoder(await track.getCodec());
	return track.canDecode();
}

/** Whether the track can be decoded here, with the extension decoders when needed. */
export async function canDecode(track: InputAudioTrack | InputVideoTrack): Promise<boolean> {
	const codec = await track.getCodec();
	if (track.isVideoTrack()) await ensureVideoDecoder(codec);
	else await ensureAudioDecoder(codec);
	return track.canDecode();
}

export { canDecodeAudio };
