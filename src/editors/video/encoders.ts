import {
	type AudioCodec,
	canEncodeVideo,
	MkvOutputFormat,
	MovOutputFormat,
	Mp4OutputFormat,
	type OutputFormat,
	type VideoCodec,
	WebMOutputFormat,
} from 'mediabunny';
import type { Size } from '@/editor/picture/document';
import type { Turn, VideoMeta } from './document';
import type { PresetId } from './presets';

export type VideoContainer = 'mp4' | 'mov' | 'mkv' | 'webm';
export type VideoCodecId = 'avc' | 'hevc' | 'vp9' | 'av1';
/** The sound as it is, or encoded again. */
export type AudioChoice = 'copy' | 'aac' | 'opus';
/**
 * How the pictures' bitrate is set: from the source (as much as it needs, for its quality and the
 * codec written), from a quality level whatever the bitrate it takes (as FFmpeg's CRF), or by hand.
 */
export type RateControl = 'auto' | 'quality' | 'bitrate';

export interface VideoExportSettings {
	/** Copy the tracks as they are, or encode the pictures again. */
	mode: 'copy' | 'encode';
	container: VideoContainer;
	codec: VideoCodecId;
	/** Shorter side of the output, as in "720p"; null keeps the crop's. */
	height: number | null;
	/**
	 * Under a size limit, `height` is a ceiling: the pictures come out smaller when the limit leaves
	 * too few bits for them to look clean, as a 20 MB minute at 1080p would.
	 */
	adaptive: boolean;
	/** Pictures per second; null keeps the source's. */
	frameRate: number | null;
	rateControl: RateControl;
	/** Highest bitrate from the source, in kb/s: a platform's recommendation; null for none. */
	bitrateCeiling: number | null;
	/** Video bitrate, in kb/s, when set by hand. */
	bitrate: number;
	/** Quality level from 0 (worst) to 1 (best), when kept to a quality. */
	quality: number;
	audio: AudioChoice;
	/** Audio bitrate per track, in kb/s, when encoded again. */
	audioBitrate: number;
	/** The subtitle track burned into the pictures, by its key in the track list. */
	burn: string | null;
	/** Largest file wanted, in MB: the video bitrate then follows from the length. */
	sizeLimit: number | null;
	/** The platform the settings were chosen for, until one of them changes. */
	preset: PresetId | null;
	/** Encoded on the graphics card or on the processor. */
	encoder: VideoEncoderKind;
	/** Seconds between key frames, as the platform asks; null leaves Mediabunny's 5 s. */
	keyframes: number | null;
}

export type VideoEncoderKind = 'gpu' | 'software';

/** Codecs this browser encodes at a size, on the graphics card and on the processor. */
export interface VideoEncoders {
	gpu: VideoCodecId[];
	software: VideoCodecId[];
	/** Those it also encodes in 10 bits: HEVC and AV1 only, where the browser takes it. */
	deep?: { gpu: VideoCodecId[]; software: VideoCodecId[] };
}

/** Codecs always written in 10 bits when the encoder takes it: finer gradients for fewer bits. */
export const DEEP_CODECS: ReadonlySet<VideoCodecId> = new Set(['hevc', 'av1']);

/** Whether the pictures go out in 10 bits with this codec on this encoder. */
export function bitDepthOf(encoders: VideoEncoders, codec: VideoCodecId, encoder: VideoEncoderKind): 8 | 10 {
	return encoders.deep?.[encoder].includes(codec) ? 10 : 8;
}

const ENCODER_ORDER: VideoEncoderKind[] = ['gpu', 'software'];

export const CONTAINERS: Record<
	VideoContainer,
	{
		label: string;
		extension: string;
		mime: string;
		codecs: VideoCodecId[];
		audio: AudioCodec[];
		/** `fastStart` puts the index first, for players and services to start before the end. */
		create: (fastStart?: boolean) => OutputFormat;
	}
> = {
	mp4: {
		label: 'MP4',
		extension: 'mp4',
		mime: 'video/mp4',
		codecs: ['avc', 'hevc', 'vp9', 'av1'],
		audio: ['aac', 'opus', 'mp3', 'flac', 'ac3', 'eac3'],
		// The index goes at the end, written as the file grows, unless the file is small enough to
		// be held in memory until it is put first.
		create: (fastStart = false) => new Mp4OutputFormat({ fastStart: fastStart ? 'in-memory' : false }),
	},
	mov: {
		label: 'MOV',
		extension: 'mov',
		mime: 'video/quicktime',
		codecs: ['avc', 'hevc'],
		audio: ['aac', 'mp3', 'ac3', 'eac3', 'alac'],
		create: (fastStart = false) => new MovOutputFormat({ fastStart: fastStart ? 'in-memory' : false }),
	},
	mkv: {
		label: 'MKV',
		extension: 'mkv',
		mime: 'video/x-matroska',
		codecs: ['avc', 'hevc', 'vp9', 'av1'],
		// TrueHD, lossless, is kept as it is: only Matroska takes it.
		audio: ['aac', 'opus', 'mp3', 'flac', 'vorbis', 'ac3', 'eac3', 'truehd', 'alac'],
		create: () => new MkvOutputFormat(),
	},
	webm: {
		label: 'WebM',
		extension: 'webm',
		mime: 'video/webm',
		codecs: ['vp9', 'av1'],
		audio: ['opus', 'vorbis'],
		create: () => new WebMOutputFormat(),
	},
};

export const CODEC_LABELS: Record<VideoCodecId, string> = { avc: 'H.264', hevc: 'HEVC', vp9: 'VP9', av1: 'AV1' };

/** What the source is made of, read once: the export starts from it. */
export interface VideoSource {
	container: VideoContainer;
	codec: VideoCodec | null;
	/** Pictures per second, rounded to three decimals. */
	frameRate: number | null;
	/** Video bitrate in kb/s. */
	bitrate: number | null;
	audioCodec: AudioCodec | null;
	/** Bitrate of the main audio track, in kb/s. */
	audioBitrate: number | null;
	/** How the file says to show the pictures. */
	turn: Turn;
	/** Title, artist, date and cover as the file has them. */
	meta: VideoMeta;
}

function isCodecId(codec: VideoCodec | null): codec is VideoCodecId {
	return codec === 'avc' || codec === 'hevc' || codec === 'vp9' || codec === 'av1';
}

/**
 * Codecs this browser encodes, for pictures of this size, on the graphics card and on the
 * processor. The browser answers for its hardware: AV1 is only on the cards that encode it (an
 * NVIDIA RTX 40, an Intel Arc, a Radeon RX 7000), HEVC often only on the card.
 */
export async function videoEncoders(size: Size): Promise<VideoEncoders> {
	// Asked again for each video of a batch and each opening: the browser's answer doesn't change.
	const key = `${size.width}x${size.height}`;
	let known = encodersBySize.get(key);
	if (!known) {
		known = findEncoders(size);
		encodersBySize.set(key, known);
		known.catch(() => encodersBySize.delete(key));
	}
	return known;
}

const encodersBySize = new Map<string, Promise<VideoEncoders>>();

async function findEncoders(size: Size): Promise<VideoEncoders> {
	const codecs: VideoCodecId[] = ['avc', 'hevc', 'vp9', 'av1'];
	const on = async (hardwareAcceleration: Acceleration, bitDepth: 8 | 10, among: readonly VideoCodecId[]) => {
		const found = await Promise.all(
			among.map(
				async (codec) =>
					(await canEncodeVideo(codec, { ...size, hardwareAcceleration, bitDepth }).catch(() => false)) &&
					(bitDepth === 8 || (await encodesDeep(codec, hardwareAcceleration))),
			),
		);
		return among.filter((_, k) => found[k]);
	};
	const [gpu, software] = await Promise.all([on('prefer-hardware', 8, codecs), on('prefer-software', 8, codecs)]);
	const [deepGpu, deepSoftware] = await Promise.all([
		on(
			'prefer-hardware',
			10,
			gpu.filter((codec) => DEEP_CODECS.has(codec)),
		),
		on(
			'prefer-software',
			10,
			software.filter((codec) => DEEP_CODECS.has(codec)),
		),
	]);
	return { gpu, software, deep: { gpu: deepGpu, software: deepSoftware } };
}

type Acceleration = 'prefer-hardware' | 'prefer-software';

/** Codec strings of a small 10-bit test: HEVC Main 10, level 3.1; AV1 Main, level 3.0, 10 bits. */
const DEEP_PROBES: Partial<Record<VideoCodecId, VideoEncoderConfig>> = {
	hevc: { codec: 'hvc1.2.4.L93.B0', width: 640, height: 360 },
	av1: { codec: 'av01.0.04M.10', width: 640, height: 360 },
};

/**
 * Whether a 10-bit encoder really encodes. Browsers may say yes to the configuration and fail on
 * the first picture (Chrome behind its flags): one picture is encoded to know.
 */
async function encodesDeep(codec: VideoCodecId, hardwareAcceleration: Acceleration): Promise<boolean> {
	// One picture encoded, up to four seconds: tried once per codec and encoder, whatever the size.
	const key = `${codec}:${hardwareAcceleration}`;
	let known = deepTried.get(key);
	if (!known) {
		known = tryDeep(codec, hardwareAcceleration);
		deepTried.set(key, known);
	}
	return known;
}

const deepTried = new Map<string, Promise<boolean>>();

async function tryDeep(codec: VideoCodecId, hardwareAcceleration: Acceleration): Promise<boolean> {
	const probe = DEEP_PROBES[codec];
	if (!probe || typeof VideoEncoder === 'undefined' || typeof OffscreenCanvas === 'undefined') return false;
	const config: VideoEncoderConfig = { ...probe, bitrate: 1_000_000, framerate: 30, hardwareAcceleration };
	if (!(await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) return false;
	let chunks = 0;
	let failed = false;
	const encoder = new VideoEncoder({
		output: () => {
			chunks += 1;
		},
		error: () => {
			failed = true;
		},
	});
	try {
		encoder.configure(config);
		const canvas = new OffscreenCanvas(probe.width, probe.height);
		const context = canvas.getContext('2d');
		if (context) {
			context.fillStyle = '#3a6ea5';
			context.fillRect(0, 0, probe.width, probe.height);
		}
		const frame = new VideoFrame(canvas, { timestamp: 0 });
		encoder.encode(frame, { keyFrame: true });
		frame.close();
		await Promise.race([encoder.flush(), new Promise((resolve) => setTimeout(resolve, 4000))]);
		return !failed && chunks > 0;
	} catch {
		return false;
	} finally {
		if (encoder.state !== 'closed') encoder.close();
	}
}

/**
 * The codec and encoder to write with, among the codecs a container takes: the wanted codec on
 * the wanted encoder if it can, else the same codec on the other one, else another codec.
 */
export function chooseEncoding(
	encoders: VideoEncoders,
	codecs: readonly VideoCodecId[],
	codec: VideoCodecId | null,
	encoder: VideoEncoderKind | null,
): { codec: VideoCodecId; encoder: VideoEncoderKind } {
	const order = encoder === 'software' ? ENCODER_ORDER.toReversed() : ENCODER_ORDER;
	for (const kind of order) {
		if (codec && codecs.includes(codec) && encoders[kind].includes(codec)) return { codec, encoder: kind };
	}
	for (const kind of order) {
		const found = codecs.find((candidate) => encoders[kind].includes(candidate));
		if (found) return { codec: found, encoder: kind };
	}
	return { codec: codecs[0] ?? 'avc', encoder: 'software' };
}

/** Whether the sound can be copied into the container: its codec must fit. */
export function audioFits(source: VideoSource, container: VideoContainer): boolean {
	return source.audioCodec === null || CONTAINERS[container].audio.includes(source.audioCodec);
}

/**
 * The sound as it will be written: copied when asked and possible, else encoded in the codec the
 * container takes. With passages removed, the sound of each kept part is copied on its own.
 */
export function resolveAudio(settings: VideoExportSettings, source: VideoSource): AudioChoice {
	if (settings.audio !== 'copy') return settings.container === 'webm' ? 'opus' : settings.audio;
	if (audioFits(source, settings.container)) return 'copy';
	return settings.container === 'webm' ? 'opus' : 'aac';
}

/**
 * Settings that reproduce the source: same container, codec, frame rate and bitrate, the sound
 * copied. A codec this browser can't encode falls back to one it can.
 */
export function settingsFromSource(
	source: VideoSource,
	encoders: VideoEncoders,
	encoder: VideoEncoderKind | null = null,
): VideoExportSettings {
	const container = source.container;
	const wanted = isCodecId(source.codec) ? source.codec : null;
	return {
		mode: 'copy',
		container,
		...chooseEncoding(encoders, CONTAINERS[container].codecs, wanted, encoder),
		height: null,
		adaptive: false,
		frameRate: null,
		rateControl: 'auto',
		bitrateCeiling: null,
		bitrate: source.bitrate ?? 5000,
		quality: 0.75,
		audio: audioFits(source, container) ? 'copy' : container === 'webm' ? 'opus' : 'aac',
		audioBitrate: Math.min(320, Math.max(64, source.audioBitrate ?? 160)),
		burn: null,
		sizeLimit: null,
		preset: null,
		keyframes: null,
	};
}
