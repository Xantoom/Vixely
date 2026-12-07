import { ALL_FORMATS, BlobSource, Input, type VideoCodec } from 'mediabunny';
import type { ImageDoc, Size } from '@/editor/picture/document';
import type { VideoCodecId, VideoExportSettings, VideoSource } from './encoders';
import { HEIGHTS, outputSize, shortSide } from './presets';

/** Size limits offered, in MB: those of the places videos are sent to, and round figures. */
const SIZE_LIMITS = [8, 10, 16, 25, 50, 100, 250, 500, 1000];

/** Share of a size limit given to the pictures and sound, the rest left to the container and to encoders overshooting. */
const SIZE_MARGIN = 0.94;

/** Lowest video bitrate a size limit leads to, in kb/s. */
const MIN_BITRATE = 50;

/**
 * The video bitrate (kb/s) that keeps a file of `seconds` under `megabytes`, the sound taking
 * `audio` kb/s. MB are counted in millions of bytes, below what services mean by it either way.
 */
export function bitrateForSize(megabytes: number, seconds: number, audio: number): number {
	if (seconds <= 0) return MIN_BITRATE;
	const kilobits = (megabytes * 1_000_000 * 8 * SIZE_MARGIN) / 1000;
	return Math.max(MIN_BITRATE, Math.floor(kilobits / seconds - audio));
}

/**
 * The source's video bitrate brought to the output (kb/s): fewer pixels or pictures need fewer
 * bits, by the usual 0.75 power. Null when the file doesn't tell its bitrate.
 */
function sourceCeiling(
	source: Pick<VideoSource, 'bitrate' | 'frameRate'>,
	upright: Size,
	output: Size,
	frameRate: number | null,
): number | null {
	if (!source.bitrate) return null;
	const pixels = Math.min(1, (output.width * output.height) / (upright.width * upright.height));
	const pictures = frameRate && source.frameRate ? Math.min(1, frameRate / source.frameRate) : 1;
	return Math.round(source.bitrate * (pixels * pictures) ** 0.75);
}

/** The size limits offered, with the one a platform asks for when it is not a round figure. */
export function sizeLimits(current: number | null): number[] {
	return current === null || SIZE_LIMITS.includes(current)
		? SIZE_LIMITS
		: [...SIZE_LIMITS, current].toSorted((a, b) => a - b);
}

/** What the container adds to the pictures and sound, as a factor. */
const CONTAINER_SHARE = 1.015;

/**
 * Size of a file written at these bitrates (kb/s), in MB of a million bytes, with the share the
 * container takes. Encoders keep close to a set bitrate, so this lands within a few percent.
 */
function estimatedMegabytes(video: number, audio: number, seconds: number): number {
	return ((video + audio) * 1000 * seconds * CONTAINER_SHARE) / 8 / 1_000_000;
}

/**
 * Bits each codec needs for the same look, against H.264: HEVC and VP9 about two thirds, AV1
 * about half. A source in another codec is brought to the one written by these.
 */
const EFFICIENCY: Partial<Record<VideoCodec, number>> = { avc: 1, hevc: 0.65, vp9: 0.7, av1: 0.55, vp8: 1.15 };

/**
 * Bits per pixel and picture: `least` where pictures start to break into blocks, `good` a clean
 * picture when nothing tells what the source needs, `most` beyond which more bits show nothing.
 */
const DENSITY: Record<VideoCodecId, { least: number; good: number; most: number }> = {
	avc: { least: 0.055, good: 0.1, most: 0.22 },
	hevc: { least: 0.036, good: 0.065, most: 0.14 },
	vp9: { least: 0.038, good: 0.07, most: 0.15 },
	av1: { least: 0.03, good: 0.055, most: 0.12 },
};

/** Bitrate in kb/s at a density, for pictures of `size` at `rate` per second. */
function atDensity(density: number, size: Size, rate: number): number {
	return Math.round((density * size.width * size.height * rate) / 1000);
}

/** What the video plan starts from. */
export interface PlanInput {
	settings: VideoExportSettings;
	picture: ImageDoc;
	upright: Size;
	/** Length of the output, in seconds. */
	seconds: number;
	/** Bitrate of the sound tracks together, in kb/s. */
	audio: number;
	source: Pick<VideoSource, 'bitrate' | 'frameRate' | 'codec'>;
}

/** How the pictures will be written, worked out from the settings. */
export interface VideoPlan {
	/** Shorter side, as the settings take it: null keeps the crop's. */
	height: number | null;
	size: Size;
	/** Video bitrate, in kb/s: the one written, or the fallback of a quality level. */
	bitrate: number;
	/** Kept to a quality level rather than to the bitrate. */
	constantQuality: boolean;
	/** The size limit decides the bitrate. */
	limited: boolean;
	/** So few bits per pixel that the pictures will show blocks. */
	squeezed: boolean;
	/** Size of the file in MB, when the bitrate tells it. */
	estimate: number | null;
}

/**
 * The plan of the pictures: their size (brought down under a size limit when `adaptive` and the
 * bits are short), and their bitrate. From the source, the bitrate is what its pictures carry,
 * brought to the size, frame rate and codec written, within what the codec can use. A size limit
 * caps it and never raises it.
 */
export function planVideo({ settings, picture, upright, seconds, audio, source }: PlanInput): VideoPlan {
	const { codec, sizeLimit } = settings;
	const rate = settings.frameRate ?? source.frameRate ?? 30;
	const fits = sizeLimit === null ? null : bitrateForSize(sizeLimit, seconds, audio);
	const density = DENSITY[codec];
	let height = settings.height;
	if (settings.adaptive && fits !== null) {
		const top = shortSide(outputSize(picture, upright, settings.height));
		const heights = [top, ...HEIGHTS.filter((candidate) => candidate < top)];
		height =
			heights.find(
				(candidate) => fits >= atDensity(density.least, outputSize(picture, upright, candidate), rate),
			) ??
			heights.at(-1) ??
			null;
		if (height === top) height = settings.height;
	}
	const size = outputSize(picture, upright, height);
	const fromSource = sourceCeiling(source, upright, size, settings.frameRate);
	const efficiency = (EFFICIENCY[codec] ?? 1) / (source.codec ? (EFFICIENCY[source.codec] ?? 1) : 1);
	const auto = Math.min(
		fromSource === null ? atDensity(density.good, size, rate) : Math.round(fromSource * efficiency),
		atDensity(density.most, size, rate),
		settings.bitrateCeiling ?? Number.POSITIVE_INFINITY,
	);
	const chosen = settings.rateControl === 'bitrate' ? settings.bitrate : Math.max(MIN_BITRATE, auto);
	const limited = fits !== null && fits < chosen;
	const bitrate = limited ? Math.max(MIN_BITRATE, fits) : chosen;
	const constantQuality = settings.rateControl === 'quality' && sizeLimit === null;
	return {
		height,
		size,
		bitrate,
		constantQuality,
		limited,
		squeezed: limited && bitrate < atDensity(density.least, size, rate) * 0.75,
		estimate: constantQuality ? null : estimatedMegabytes(bitrate, audio, seconds),
	};
}

/** The settings with the plan written in: a bitrate or a quality, and a fixed height. */
export function planned(settings: VideoExportSettings, plan: VideoPlan): VideoExportSettings {
	return {
		...settings,
		height: plan.height,
		adaptive: false,
		bitrate: plan.bitrate,
		rateControl: plan.constantQuality ? 'quality' : 'bitrate',
		// The bitrate already keeps under the limit; the limit stays for the encoder's rate mode.
	};
}

/** Average bitrates of sound tracks, in kb/s, by track ID, read from their first packets. */
export async function audioBitrates(file: File, ids: readonly number[]): Promise<Map<number, number>> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const tracks = (await input.getAudioTracks()).filter((track) => ids.includes(track.containerId));
		const stats = await Promise.all(
			tracks.map(
				async (track) => [track.containerId, await track.computePacketStats(300).catch(() => null)] as const,
			),
		);
		return new Map(stats.map(([id, found]) => [id, Math.round((found?.averageBitrate ?? 0) / 1000)]));
	} finally {
		input.dispose();
	}
}
