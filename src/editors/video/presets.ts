import { fitRatio } from '@/editor/picture/crop';
import { effectiveCrop, type ImageDoc, orientedSize, type Size } from '@/editor/picture/document';
import type { LogoId } from '@/ui/BrandLogo';
import {
	chooseEncoding,
	CONTAINERS,
	type VideoCodecId,
	type VideoContainer,
	type VideoEncoderKind,
	type VideoEncoders,
	type VideoExportSettings,
	type VideoSource,
} from './encoders';

export type PresetId =
	| 'discord'
	| 'discord-basic'
	| 'discord-nitro'
	| 'whatsapp'
	| 'telegram'
	| 'signal'
	| 'messenger'
	| 'email'
	| 'tiktok'
	| 'reels'
	| 'shorts'
	| 'snapchat'
	| 'instagram-feed'
	| 'instagram'
	| 'facebook'
	| 'x'
	| 'x-premium'
	| 'threads'
	| 'bluesky'
	| 'linkedin'
	| 'reddit'
	| 'youtube'
	| 'vimeo'
	| 'twitch'
	| 'square'
	| 'uhd'
	| 'web';

type PresetGroupId = 'messages' | 'vertical' | 'social' | 'video' | 'general';

export interface Preset {
	label: string;
	group: PresetGroupId;
	/** The logo shown, a brand's or a generic one. */
	logo: LogoId;
	/** The frame the pictures are cropped to, from the middle; absent keeps theirs. */
	aspect?: `${number}:${number}`;
	container: VideoContainer;
	codec: VideoCodecId;
	/** Highest picture height; smaller pictures keep theirs. */
	maxHeight: number;
	/** Highest frame rate; slower videos keep theirs. */
	maxFrameRate: number;
	/** Video bitrate in kb/s for 1080p at 30 fps, brought to the size and rate written. */
	bitrate: number;
	/** Largest file taken, in MB; null when far beyond what a video here weighs. */
	sizeLimit: number | null;
	/** Longest video taken, in seconds. */
	maxSeconds?: number;
	/** Seconds between key frames, as the platform asks; absent leaves the encoder's. */
	keyframes?: number;
	audio: 'aac' | 'opus';
	audioBitrate: number;
}

/**
 * The places videos are sent to: H.264 and AAC in MP4, which every phone plays and every service
 * takes. Under a size limit the pictures get smaller when a long video leaves them too few bits.
 */
const mp4 = (preset: Omit<Preset, 'container' | 'codec' | 'audio'>): Preset => ({
	container: 'mp4',
	codec: 'avc',
	audio: 'aac',
	...preset,
});

/**
 * Settings for the places videos go, from their published limits (October 2026). Messaging apps
 * play the file as it is sent, up to a size: the picture is kept as large as the size allows.
 * Social networks encode again what they get: they are sent their recommended bitrate, with a key
 * frame every 2 s (YouTube: closed GOPs of half the frame rate). Mail servers take 25 MB, but
 * attachments grow by a third on the way: 18 MB is what fits.
 */
export const PRESETS: Record<PresetId, Preset> = {
	discord: mp4({
		label: 'Discord',
		group: 'messages',
		logo: 'discord',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 6000,
		sizeLimit: 20,
		audioBitrate: 128,
	}),
	'discord-basic': mp4({
		label: 'Discord Nitro Basic',
		group: 'messages',
		logo: 'discord',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: 50,
		audioBitrate: 160,
	}),
	'discord-nitro': mp4({
		label: 'Discord Nitro',
		group: 'messages',
		logo: 'discord',
		maxHeight: 2160,
		maxFrameRate: 60,
		bitrate: 10000,
		sizeLimit: 500,
		audioBitrate: 192,
	}),
	whatsapp: mp4({
		label: 'WhatsApp',
		group: 'messages',
		logo: 'whatsapp',
		// WhatsApp shows videos at 720p at most, in HD; it compresses anything larger again.
		maxHeight: 720,
		maxFrameRate: 30,
		bitrate: 4000,
		sizeLimit: 16,
		audioBitrate: 128,
	}),
	telegram: mp4({
		label: 'Telegram',
		group: 'messages',
		logo: 'telegram',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 6000,
		sizeLimit: 2000,
		audioBitrate: 160,
	}),
	signal: mp4({
		label: 'Signal',
		group: 'messages',
		logo: 'signal',
		maxHeight: 1080,
		maxFrameRate: 30,
		bitrate: 5000,
		sizeLimit: 100,
		audioBitrate: 128,
	}),
	messenger: mp4({
		label: 'Messenger',
		group: 'messages',
		logo: 'messenger',
		maxHeight: 1080,
		maxFrameRate: 30,
		bitrate: 5000,
		sizeLimit: 25,
		audioBitrate: 128,
	}),
	email: mp4({
		label: 'E-mail',
		group: 'messages',
		logo: 'email',
		maxHeight: 1080,
		maxFrameRate: 30,
		bitrate: 4000,
		sizeLimit: 18,
		audioBitrate: 96,
	}),
	tiktok: mp4({
		label: 'TikTok',
		group: 'vertical',
		logo: 'tiktok',
		aspect: '9:16',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 10000,
		sizeLimit: null,
		maxSeconds: 3600,
		keyframes: 2,
		audioBitrate: 192,
	}),
	reels: mp4({
		label: 'Instagram Reels',
		group: 'vertical',
		logo: 'instagram',
		aspect: '9:16',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 9000,
		sizeLimit: 4000,
		maxSeconds: 900,
		keyframes: 2,
		audioBitrate: 192,
	}),
	shorts: mp4({
		label: 'YouTube Shorts',
		group: 'vertical',
		logo: 'youtubeshorts',
		aspect: '9:16',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: null,
		maxSeconds: 180,
		keyframes: 0.5,
		audioBitrate: 256,
	}),
	snapchat: mp4({
		label: 'Snapchat',
		group: 'vertical',
		logo: 'snapchat',
		aspect: '9:16',
		maxHeight: 1080,
		maxFrameRate: 30,
		bitrate: 6000,
		sizeLimit: null,
		maxSeconds: 180,
		keyframes: 2,
		audioBitrate: 128,
	}),
	'instagram-feed': mp4({
		label: 'Instagram 4:5',
		group: 'social',
		logo: 'instagram',
		aspect: '4:5',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 9000,
		sizeLimit: 4000,
		maxSeconds: 900,
		keyframes: 2,
		audioBitrate: 192,
	}),
	instagram: mp4({
		label: 'Instagram',
		group: 'social',
		logo: 'instagram',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 9000,
		sizeLimit: 4000,
		maxSeconds: 900,
		keyframes: 2,
		audioBitrate: 192,
	}),
	facebook: mp4({
		label: 'Facebook',
		group: 'social',
		logo: 'facebook',
		maxHeight: 2160,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: 10000,
		keyframes: 2,
		audioBitrate: 192,
	}),
	x: mp4({
		label: 'X',
		group: 'social',
		logo: 'x',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: 512,
		maxSeconds: 140,
		keyframes: 2,
		audioBitrate: 128,
	}),
	'x-premium': mp4({
		label: 'X Premium',
		group: 'social',
		logo: 'x',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 10000,
		sizeLimit: 8000,
		keyframes: 2,
		audioBitrate: 192,
	}),
	threads: mp4({
		label: 'Threads',
		group: 'social',
		logo: 'threads',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: 1000,
		maxSeconds: 300,
		keyframes: 2,
		audioBitrate: 160,
	}),
	bluesky: mp4({
		label: 'Bluesky',
		group: 'social',
		logo: 'bluesky',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 6000,
		sizeLimit: 300,
		maxSeconds: 600,
		keyframes: 2,
		audioBitrate: 160,
	}),
	linkedin: mp4({
		label: 'LinkedIn',
		group: 'social',
		logo: 'linkedin',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: 5000,
		maxSeconds: 900,
		keyframes: 2,
		audioBitrate: 160,
	}),
	reddit: mp4({
		label: 'Reddit',
		group: 'social',
		logo: 'reddit',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: 1000,
		maxSeconds: 900,
		keyframes: 2,
		audioBitrate: 160,
	}),
	youtube: mp4({
		label: 'YouTube',
		group: 'video',
		logo: 'youtube',
		maxHeight: 2160,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: null,
		keyframes: 0.5,
		audioBitrate: 384,
	}),
	vimeo: mp4({
		label: 'Vimeo',
		group: 'video',
		logo: 'vimeo',
		maxHeight: 2160,
		maxFrameRate: 60,
		bitrate: 16000,
		sizeLimit: null,
		keyframes: 2,
		audioBitrate: 320,
	}),
	twitch: mp4({
		label: 'Twitch',
		group: 'video',
		logo: 'twitch',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 6000,
		sizeLimit: null,
		keyframes: 2,
		audioBitrate: 160,
	}),
	square: mp4({
		label: '1:1',
		group: 'general',
		logo: 'square',
		aspect: '1:1',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 8000,
		sizeLimit: null,
		audioBitrate: 160,
	}),
	uhd: {
		label: '4K UHD',
		group: 'general',
		logo: 'uhd',
		container: 'mp4',
		codec: 'hevc',
		maxHeight: 2160,
		maxFrameRate: 60,
		bitrate: 6000,
		sizeLimit: null,
		audio: 'aac',
		audioBitrate: 256,
	},
	web: {
		label: 'Web',
		group: 'general',
		logo: 'web',
		container: 'webm',
		codec: 'av1',
		maxHeight: 1080,
		maxFrameRate: 60,
		bitrate: 3000,
		sizeLimit: null,
		keyframes: 2,
		audio: 'opus',
		audioBitrate: 128,
	},
};

/** Presets in the order they are listed: by group, the free version of a service first. */
export const PRESET_ORDER: PresetId[] = [
	'discord',
	'discord-basic',
	'discord-nitro',
	'whatsapp',
	'telegram',
	'signal',
	'messenger',
	'email',
	'tiktok',
	'reels',
	'shorts',
	'snapchat',
	'instagram-feed',
	'instagram',
	'facebook',
	'x',
	'x-premium',
	'threads',
	'bluesky',
	'linkedin',
	'reddit',
	'youtube',
	'vimeo',
	'twitch',
	'square',
	'uhd',
	'web',
];

/** Heights offered, below the crop's own. */
export const HEIGHTS = [2160, 1440, 1080, 720, 540, 480, 360];

/** Frame rates offered, besides the source's. */
export const FRAME_RATES = [60, 50, 30, 25, 24];

/** Encoders want even sizes. */
function even(value: number): number {
	return Math.max(2, Math.round(value / 2) * 2);
}

/** The shorter side of a picture: what "720p" measures, upright or on its side. */
export function shortSide(size: Size): number {
	return Math.min(size.width, size.height);
}

/** The pictures as a preset leaves them: cropped from the middle to its frame, if it has one. */
export function presetPicture(picture: ImageDoc, upright: Size, id: PresetId): ImageDoc {
	const { aspect } = PRESETS[id];
	if (!aspect) return picture;
	const [width = 1, height = 1] = aspect.split(':').map(Number);
	const bounds = orientedSize(upright, picture.rotation);
	return { ...picture, crop: fitRatio({ x: 0, y: 0, ...bounds }, width / height) };
}

/**
 * Size of the exported pictures: the crop, brought down so its shorter side is the chosen
 * height, as "720p" means 1280 × 720 across and 720 × 1280 upright.
 */
export function outputSize(picture: ImageDoc, upright: Size, height: number | null): Size {
	const crop = effectiveCrop(picture, upright);
	const scale = height === null ? 1 : Math.min(1, height / shortSide(crop));
	return { width: even(crop.width * scale), height: even(crop.height * scale) };
}

/** YouTube's recommended bitrates for SDR uploads, by height (at 30 fps; half again above). */
function uploadBitrate(height: number, frameRate: number): number {
	const base = height >= 2160 ? 40000 : height >= 1440 ? 16000 : height >= 1080 ? 8000 : height >= 720 ? 5000 : 2500;
	return frameRate > 30 ? Math.round(base * 1.5) : base;
}

/** A preset's bitrate for pictures `height` high at `frameRate`: its 1080p30 one, scaled. */
function presetBitrate(id: PresetId, height: number, frameRate: number): number {
	if (id === 'youtube' || id === 'shorts') return uploadBitrate(height, frameRate);
	const pixels = (height / 1080) ** 2;
	return Math.round((PRESETS[id].bitrate * pixels ** 0.75 * (frameRate > 30 ? 1.5 : 1)) / 100) * 100;
}

/**
 * The settings a preset gives a video whose pictures are `height` high: never enlarged, never
 * faster than the source, the bitrate as much as the source needs up to the platform's. Under a
 * size limit, the height is a ceiling the pictures come down from when the bits are short. A
 * codec this browser can't encode falls back to one it can.
 */
export function presetSettings(
	id: PresetId,
	source: VideoSource,
	encoders: VideoEncoders,
	height: number,
	encoder: VideoEncoderKind | null = null,
): Partial<VideoExportSettings> {
	const preset = PRESETS[id];
	const outHeight = Math.min(height, preset.maxHeight);
	const rate = Math.min(source.frameRate ?? 30, preset.maxFrameRate);
	return {
		mode: 'encode',
		container: preset.container,
		...chooseEncoding(encoders, CONTAINERS[preset.container].codecs, preset.codec, encoder),
		height: height > preset.maxHeight ? (HEIGHTS.find((candidate) => candidate <= preset.maxHeight) ?? null) : null,
		adaptive: preset.sizeLimit !== null,
		frameRate: (source.frameRate ?? 30) > preset.maxFrameRate + 0.5 ? preset.maxFrameRate : null,
		rateControl: 'auto',
		bitrateCeiling: presetBitrate(id, outHeight, rate),
		sizeLimit: preset.sizeLimit,
		keyframes: preset.keyframes ?? null,
		audio: preset.audio,
		audioBitrate: preset.audioBitrate,
		preset: id,
	};
}
