import type { InputAudioTrack } from 'mediabunny';

/**
 * Audio codecs browsers don't decode: Dolby Digital (AC-3, E-AC-3) and DTS, read by FFmpeg's
 * decoders built for WebAssembly, and Dolby TrueHD, by vixely-truehd. Kept separate from video
 * decoders so audio-only workers never bundle ProRes.
 */
const AUDIO_EXTENSIONS: Record<string, () => Promise<void>> = {
	ac3: async () => {
		(await import('@mediabunny/ac3')).registerAc3Decoder();
	},
	eac3: async () => {
		(await import('@mediabunny/ac3')).registerAc3Decoder();
	},
	dts: async () => {
		(await import('@mediabunny/dts')).registerDtsDecoder();
	},
	truehd: async () => {
		(await import('./truehd')).registerTrueHdDecoder();
	},
	alac: async () => {
		(await import('./alac')).registerAlacDecoder();
	},
};

/** The codecs' names in WebCodecs, to ask the browser whether it has a decoder of its own. */
const WEB_CODECS: Record<string, string> = { ac3: 'ac-3', eac3: 'ec-3', dts: 'dtsc', truehd: 'mlpa', alac: 'alac' };

const loaded = new Map<string, Promise<void>>();

/** Loads the audio decoder a codec needs when the browser has none; nothing for the others. */
export async function ensureAudioDecoder(codec: string | null): Promise<void> {
	const load = codec ? AUDIO_EXTENSIONS[codec] : undefined;
	if (!codec || !load) return;
	// AC-3 and E-AC-3 share one package: registered once.
	const key = codec === 'eac3' ? 'ac3' : codec;
	let pending = loaded.get(key);
	if (!pending) {
		pending = (async () => {
			// Safari decodes Dolby Digital itself.
			const name = WEB_CODECS[codec];
			const native =
				name &&
				(await AudioDecoder.isConfigSupported({ codec: name, numberOfChannels: 2, sampleRate: 48_000 }).catch(
					() => ({ supported: false }),
				));
			if (!native || !native.supported) await load();
		})().catch((error: unknown) => {
			loaded.delete(key);
			throw error;
		});
		loaded.set(key, pending);
	}
	await pending.catch(() => undefined);
}

/**
 * Fast playability check that never downloads extension WASM decoders: returns true immediately
 * for codecs backed by Vixely's built-in WASM extensions (AC-3, E-AC-3, DTS, TrueHD, ALAC),
 * otherwise asks WebCodecs natively. Use `canDecodeAudio` when actually decoding a track.
 */
export async function isAudioPlayable(track: InputAudioTrack): Promise<boolean> {
	const codec = await track.getCodec();
	if (codec && Object.hasOwn(AUDIO_EXTENSIONS, codec)) return true;
	return track.canDecode();
}

/** Whether the audio track can be decoded here, with extension decoders when needed. */
export async function canDecodeAudio(track: InputAudioTrack): Promise<boolean> {
	await ensureAudioDecoder(await track.getCodec());
	return track.canDecode();
}
