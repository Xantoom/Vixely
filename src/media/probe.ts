import { ALL_FORMATS, BlobSource, CanvasSink, Input, type InputVideoTrack } from 'mediabunny';
import type { MediaKind } from '@/editors/registry';
import { loadCore } from '@/wasm/core';
import { isAudioPlayable } from './audio-decoders';
import { canDecodeVideo } from './decoders';

export interface VideoStream {
	codec: string | null;
	width: number;
	height: number;
	fps: number | null;
	/** Lowest and highest rates of a variable frame rate video (phones, screen recordings). */
	variable: { min: number; max: number } | null;
	decodable: boolean;
}

export interface AudioStream {
	codec: string | null;
	sampleRate: number;
	channels: number;
	decodable: boolean;
}

export interface SubtitleCue {
	start: number;
	text: string;
}

/** Camera details read from EXIF, and EXIF ready to embed in an export. */
export interface PhotoMetadata {
	camera: string | null;
	lens: string | null;
	/** As written by the camera: `2026:07:14 18:32:05`. */
	taken: string | null;
	/** Seconds. */
	exposureTime: number | null;
	fNumber: number | null;
	iso: number | null;
	/** Millimetres. */
	focalLength: number | null;
	software: string | null;
	location: { latitude: number; longitude: number } | null;
	/** Rewritten EXIF, orientation removed. Empty when there is nothing worth keeping. */
	exifFull: Uint8Array;
	exifWithoutLocation: Uint8Array;
}

export interface MediaTags {
	title: string | null;
	artist: string | null;
	album: string | null;
}

export interface MediaInfo {
	kind: MediaKind;
	/** Container or file format, as shown to the user: `MP4`, `JPEG`, `SRT`. */
	format: string;
	size: number;
	duration: number | null;
	video: VideoStream | null;
	audio: AudioStream | null;
	/** Still size for images and animated images. */
	dimensions: { width: number; height: number } | null;
	cues: SubtitleCue[] | null;
	/** Descriptive tags embedded in the file, mostly used by audio. */
	tags: MediaTags | null;
	/** EXIF of photos. */
	photo: PhotoMetadata | null;
}

export interface Probe {
	info: MediaInfo;
	/** First frame for visual media. The caller owns it and must close it. */
	poster: ImageBitmap | null;
}

/** Joins make and model without repeating the brand: `Canon Canon EOS R6` becomes `Canon EOS R6`. */
function cameraName(make: string | undefined, model: string | undefined): string | null {
	if (!model) return make ?? null;
	if (!make || model.toLowerCase().startsWith(make.toLowerCase().split(' ')[0] ?? '')) return model;
	return `${make} ${model}`;
}

/** Leading bytes read first for EXIF: JPEG/WebP/HEIC/AVIF store EXIF near the start. */
const EXIF_HEAD_BYTES = 262_144;
/** Formats where EXIF can sit after pixel data, requiring a full-file fallback if the head slice misses. */
const TRAILING_EXIF_FORMATS = new Set(['png', 'tiff', 'tif', 'jxl']);

export async function readPhotoMetadata(file: File, format = ''): Promise<PhotoMetadata | null> {
	try {
		const core = await loadCore();
		const lower = format.toLowerCase();
		if (NO_EXIF_FORMATS.has(lower)) return null;
		let raw = core.read_metadata(
			new Uint8Array(await (file.size > EXIF_HEAD_BYTES ? file.slice(0, EXIF_HEAD_BYTES) : file).arrayBuffer()),
		);
		if (!raw && file.size > EXIF_HEAD_BYTES && TRAILING_EXIF_FORMATS.has(lower)) {
			raw = core.read_metadata(new Uint8Array(await file.arrayBuffer()));
		}
		if (!raw) return null;
		const metadata: PhotoMetadata = {
			camera: cameraName(raw.make, raw.model),
			lens: raw.lens ?? null,
			taken: raw.taken ?? null,
			exposureTime: raw.exposure_time ?? null,
			fNumber: raw.f_number ?? null,
			iso: raw.iso ?? null,
			focalLength: raw.focal_length ?? null,
			software: raw.software ?? null,
			location:
				raw.latitude !== undefined && raw.longitude !== undefined
					? { latitude: raw.latitude, longitude: raw.longitude }
					: null,
			exifFull: raw.exif_full,
			exifWithoutLocation: raw.exif_without_location,
		};
		raw.free();
		return metadata;
	} catch {
		return null;
	}
}

/** Formats the codec worker decodes when the browser can't. Safari reads TIFF, JPEG XL and HEIC itself. */
const CODEC_IMAGE_FORMATS = new Set(['tiff', 'jxl', 'bmp', 'ico', 'heic']);

/** First frame of an image: the browser's decoder first, vixely-image as a fallback. */
export async function decodeStill(file: File, format: string): Promise<ImageBitmap | null> {
	try {
		return await createImageBitmap(file);
	} catch {
		if (!CODEC_IMAGE_FORMATS.has(format)) return null;
	}
	try {
		const { decodeImage } = await import('./image-codec');
		return await createImageBitmap(await decodeImage(new Uint8Array(await file.arrayBuffer()), format));
	} catch {
		return null;
	}
}

/** Formats that never carry EXIF camera metadata: skip reading the entire file into WASM. */
const NO_EXIF_FORMATS = new Set(['gif', 'bmp', 'ico', 'svg']);

/** Reads what the editors need to know about a file, without decoding more than the first frame. */
export async function probe(file: File, kind: MediaKind, format: string): Promise<Probe> {
	const base: MediaInfo = {
		kind,
		format: format.toUpperCase(),
		size: file.size,
		duration: null,
		video: null,
		audio: null,
		dimensions: null,
		cues: null,
		tags: null,
		photo: null,
	};

	if (kind === 'video' || kind === 'audio') return probeTimed(file, base);
	if (kind === 'subtitles') return { info: { ...base, cues: await readCues(file, format) }, poster: null };

	// Open images immediately once pixels are decoded; EXIF is read in the background by session.ts.
	const poster = await decodeStill(file, format);
	if (!poster) return { info: base, poster: null };
	return { info: { ...base, dimensions: { width: poster.width, height: poster.height } }, poster };
}

async function probeTimed(file: File, base: MediaInfo): Promise<Probe> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		return await readTimed(input, base);
	} finally {
		input.dispose();
	}
}

async function readTimed(input: Input, base: MediaInfo): Promise<Probe> {
	const [container, duration, videoTrack, audioTrack, metadata] = await Promise.all([
		input.getFormat(),
		input.computeDuration(),
		input.getPrimaryVideoTrack(),
		input.getPrimaryAudioTrack(),
		input.getMetadataTags(),
	]);

	let video: VideoStream | null = null;
	let poster: ImageBitmap | null = null;
	if (videoTrack) {
		// Header-only probe so large multi-track videos open immediately without scanning packets
		// or decoding deep keyframes; frame rate and ambient poster are enriched in the background.
		const [decodable, codec, width, height] = await Promise.all([
			canDecodeVideo(videoTrack),
			videoTrack.getCodec(),
			videoTrack.getDisplayWidth(),
			videoTrack.getDisplayHeight(),
		]);
		video = { codec, width, height, fps: null, variable: null, decodable };
	}

	let audio: AudioStream | null = null;
	if (audioTrack) {
		const [codec, sampleRate, channels, decodable] = await Promise.all([
			audioTrack.getCodec(),
			audioTrack.getSampleRate(),
			audioTrack.getNumberOfChannels(),
			isAudioPlayable(audioTrack),
		]);
		audio = { codec, sampleRate, channels, decodable };
	}

	// Audio files show their cover art where a video would show a frame.
	if (!videoTrack && !poster) {
		const images = metadata.images ?? [];
		const cover = images.find((image) => image.kind === 'coverFront') ?? images[0];
		if (cover) {
			try {
				poster = await createImageBitmap(new Blob([cover.data.slice()], { type: cover.mimeType }));
			} catch {
				// A damaged or unsupported cover is not worth failing the whole file over.
			}
		}
	}

	const tags: MediaTags = {
		title: metadata.title?.trim() || null,
		artist: (metadata.artist ?? metadata.albumArtist)?.trim() || null,
		album: metadata.album?.trim() || null,
	};
	const hasTags = tags.title !== null || tags.artist !== null || tags.album !== null;
	const format = shortContainerName(container.name) ?? base.format;
	return { info: { ...base, format, duration, video, audio, tags: hasTags ? tags : null }, poster };
}

/**
 * Enriches a video probe in the background after the editor is already open: measures frame rate
 * from a compact packet sample and decodes a small ambient poster frame.
 */
export async function enrichVideoProbe(
	file: File,
): Promise<{ rate: Pick<VideoStream, 'fps' | 'variable'>; poster: ImageBitmap | null } | null> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const [duration, videoTrack] = await Promise.all([input.computeDuration(), input.getPrimaryVideoTrack()]);
		if (!videoTrack) return null;
		const decodable = await canDecodeVideo(videoTrack);
		const [rate, poster] = await Promise.all([
			measureFrameRate(videoTrack),
			decodable
				? pickPoster(videoTrack, duration).catch(async () =>
						pickPoster(videoTrack, duration, 'prefer-software').catch(() => null),
					)
				: Promise.resolve(null),
		]);
		return { rate, poster };
	} catch {
		return null;
	} finally {
		input.dispose();
	}
}

/**
 * The frame rate from the timestamps of the first pictures, fitted to the fraction a camera or
 * encoder used (23.976 stays distinct from 24); a variable rate also gives its range.
 */
async function measureFrameRate(track: InputVideoTrack): Promise<Pick<VideoStream, 'fps' | 'variable'>> {
	try {
		const metrics = await track.computeFrameRateMetrics({ targetPacketCount: 60 });
		if (!Number.isFinite(metrics.bestGuessFrameRate) || metrics.bestGuessFrameRate <= 0)
			return { fps: null, variable: null };
		return {
			fps: metrics.bestGuessFrameRate,
			variable:
				metrics.underlyingFrameRate === null && metrics.maxFrameRate - metrics.minFrameRate > 0.5
					? { min: metrics.minFrameRate, max: metrics.maxFrameRate }
					: null,
		};
	} catch {
		return { fps: null, variable: null };
	}
}

/** Below this average luminance (0 to 1) a frame reads as black: fades, intros, title cards. */
const DARK_FRAME = 0.07;

let lumaCanvas: OffscreenCanvas | null = null;
let lumaContext: OffscreenCanvasRenderingContext2D | null = null;

function luminance(source: CanvasImageSource): number {
	lumaCanvas ??= new OffscreenCanvas(16, 9);
	lumaContext ??= lumaCanvas.getContext('2d', { willReadFrequently: true });
	const context = lumaContext;
	if (!context) return 1;
	context.drawImage(source, 0, 0, 16, 9);
	const { data } = context.getImageData(0, 0, 16, 9);
	let sum = 0;
	for (let i = 0; i < data.length; i += 4) {
		sum += 0.2126 * (data[i] ?? 0) + 0.7152 * (data[i + 1] ?? 0) + 0.0722 * (data[i + 2] ?? 0);
	}
	return sum / (data.length / 4) / 255;
}

/**
 * Chooses the frame that represents the video. Tries near the start first to avoid deep seeks on
 * long files, then further in only if the opening is dark.
 */
async function pickPoster(
	track: InputVideoTrack,
	duration: number,
	hardwareAcceleration?: 'prefer-software',
): Promise<ImageBitmap | null> {
	// Cap poster size to 640px wide so 4K/8K videos don't decode multi-megapixel bitmaps just for ambient/thumbnails.
	const sink = new CanvasSink(track, {
		width: 640,
		fit: 'contain',
		poolSize: 1,
		decoderOptions: { hardwareAcceleration },
	});
	const start = await track.getFirstTimestamp();
	const span = Math.max(0, duration - start);
	const candidates = span > 10 ? [start + 1, start + span * 0.1, start + span * 0.25] : [start + span * 0.1];
	let best: { bitmap: ImageBitmap; light: number } | null = null;
	try {
		for (const at of candidates) {
			// Sequential on purpose: stop decoding as soon as a usable frame is found.
			const frame = await sink.getCanvas(at);
			if (!frame) continue;
			const light = luminance(frame.canvas);
			if (best && light <= best.light) continue;
			best?.bitmap.close();
			best = { bitmap: await createImageBitmap(frame.canvas), light };
			if (light >= DARK_FRAME) break;
		}
		return best?.bitmap ?? null;
	} catch (error) {
		best?.bitmap.close();
		throw error;
	}
}

function shortContainerName(name: string): string | null {
	const known: Record<string, string> = {
		'MP4': 'MP4',
		'QuickTime File Format': 'MOV',
		'Matroska': 'MKV',
		'WebM': 'WebM',
		'Ogg': 'OGG',
		'MP3': 'MP3',
		'WAVE': 'WAV',
		'FLAC': 'FLAC',
		'ADTS': 'AAC',
		'MPEG Transport Stream': 'TS',
	};
	return known[name] ?? null;
}

/**
 * A first, light read of text subtitles: start time and text of each cue. The full parser, with
 * styles and positions, comes with the subtitle editor.
 */
async function readCues(file: File, format: string): Promise<SubtitleCue[] | null> {
	if (format !== 'srt' && format !== 'vtt') return null;
	const text = await file.text();
	const timing = /(?:(\d+):)?(\d{2}):(\d{2})[,.](\d{3})\s*-->/;
	const cues: SubtitleCue[] = [];
	for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
		const lines = block.split('\n');
		const index = lines.findIndex((line) => timing.test(line));
		const match = index >= 0 ? timing.exec(lines[index] ?? '') : null;
		if (!match) continue;
		const [, h = '0', mm = '0', ss = '0', ms = '0'] = match;
		cues.push({
			start: Number(h) * 3600 + Number(mm) * 60 + Number(ss) + Number(ms) / 1000,
			text: lines
				.slice(index + 1)
				.join(' ')
				.replace(/<[^>]+>/g, '')
				.trim(),
		});
	}
	return cues;
}
