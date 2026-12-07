/**
 * Converting a video: its pictures encoded again with the editor's cuts, crop, turns and colours,
 * its sound copied or encoded again, through Mediabunny's Conversion. The pictures are drawn by
 * the same WebGL renderer as the preview, so the file looks like what was on screen.
 */
import {
	ALL_FORMATS,
	AttachedFile,
	BlobSource,
	Conversion,
	type ConversionAudioOptions,
	type ConversionVideoOptions,
	Input,
	type InputAudioTrack,
	type InputVideoTrack,
	type MetadataTags,
	Output,
	Quality,
	type Target,
	VideoSample,
} from 'mediabunny';
import { isShortened, keptRanges } from '@/document/kept';
import { isKept, toOutput, totalLength } from '@/document/timemap';
import { type Overlay, shownAt } from '@/editor/overlays/model';
import { effectiveCrop, type ImageDoc, type Size } from '@/editor/picture/document';
import { ImageRenderer } from '@/editor/picture/renderer';
import { ensureAacEncoder } from '@/media/aac-encoder';
import { withSharedInput } from '@/media/container-cache';
import { canDecode } from '@/media/decoders';
import { containerHdr } from '@/media/report/container';
import { changesSound, type SoundChanges } from '@/media/sound';
import { loadAudio } from '@/wasm/audio';
import { gainOf, PieceSound, placeAudio, placeRanges } from './audio-pieces';
import { AudioShaper } from './audio-shaping';
import type { Box, BurnJob, SubtitleBurner } from './burn';
import {
	editTurn,
	fadeLevel,
	fadeOf,
	pictureChange,
	speedOf,
	timeShaped,
	type VideoDoc,
	type VideoMeta,
} from './document';
import {
	CONTAINERS,
	DEEP_CODECS,
	type VideoCodecId,
	type VideoContainer,
	type VideoExportSettings,
	type VideoSource,
} from './encoders';
import { outputSize } from './presets';

export {
	type AudioChoice,
	audioFits,
	bitDepthOf,
	chooseEncoding,
	CODEC_LABELS,
	CONTAINERS,
	type RateControl,
	resolveAudio,
	settingsFromSource,
	type VideoCodecId,
	type VideoContainer,
	type VideoEncoderKind,
	type VideoEncoders,
	type VideoExportSettings,
	type VideoSource,
	videoEncoders,
} from './encoders';
export { audioBitrates, bitrateForSize, type PlanInput, planned, planVideo, sizeLimits, type VideoPlan } from './plan';
export {
	FRAME_RATES,
	HEIGHTS,
	outputSize,
	PRESET_ORDER,
	PRESETS,
	type Preset,
	type PresetId,
	presetPicture,
	presetSettings,
	shortSide,
} from './presets';

function containerOf(format: string): VideoContainer {
	if (format === 'mkv' || format === 'webm' || format === 'mov') return format;
	return 'mp4';
}

export async function readVideoSource(file: File, format: string): Promise<VideoSource | null> {
	try {
		return await withSharedInput(file, async (input) => {
			const [video, audio, tags] = await Promise.all([
				input.getPrimaryVideoTrack(),
				input.getPrimaryAudioTrack(),
				input.getMetadataTags().catch((): MetadataTags => ({})),
			]);
			if (!video) return null;
			// A compact packet sample from the start: enough for bitrate & rate without heavy I/O.
			const [codec, videoStats, rate, audioCodec, audioStats, rotation, flip] = await Promise.all([
				video.getCodec(),
				video.computePacketStats(120).catch(() => null),
				video.computeFrameRateMetrics({ targetPacketCount: 120 }).catch(() => null),
				audio ? audio.getCodec() : Promise.resolve(null),
				audio ? audio.computePacketStats(120).catch(() => null) : Promise.resolve(null),
				video.getRotation(),
				video.getFlip(),
			]);
			const kbps = (bits: number | undefined) => (bits && bits > 0 ? Math.round(bits / 1000) : null);
			return {
				container: containerOf(format),
				codec,
				frameRate: rate?.bestGuessFrameRate ? Math.round(rate.bestGuessFrameRate * 1000) / 1000 : null,
				bitrate: kbps(videoStats?.averageBitrate),
				audioCodec,
				audioBitrate: kbps(audioStats?.averageBitrate),
				turn: { rotation, flip },
				meta: readMeta(tags),
			};
		});
	} catch {
		return null;
	}
}

/** The cover of a file: its front cover, else its first picture. */
function coverOf(tags: MetadataTags) {
	const images = tags.images ?? [];
	const image = images.find((candidate) => candidate.kind === 'coverFront') ?? images[0];
	return image ? { data: image.data, mimeType: image.mimeType } : null;
}

/** What the file says about itself, as the metadata fields show it. */
export function readMeta(tags: MetadataTags): VideoMeta {
	const date = tags.date && !Number.isNaN(tags.date.getTime()) ? tags.date.toISOString().slice(0, 10) : '';
	return {
		title: tags.title?.trim() ?? '',
		artist: (tags.artist ?? tags.albumArtist)?.trim() ?? '',
		comment: (tags.comment ?? tags.description)?.trim() ?? '',
		date,
		cover: coverOf(tags),
	};
}

/**
 * The file's tags with the edited ones in place of its own. The format's raw tags go, as they
 * would say the old title; attached files other than pictures stay (subtitle fonts). The moment
 * of the export isn't written: it says when the person worked, and nothing of the video.
 */
export function writeMeta(tags: MetadataTags, meta: VideoMeta | null): MetadataTags {
	if (!meta) return { ...tags, creationTime: null };
	const raw = Object.fromEntries(
		Object.entries(tags.raw ?? {}).filter(
			([, value]) => value instanceof AttachedFile && !value.mimeType?.startsWith('image/'),
		),
	);
	const cover = meta.cover
		? [
				{
					...meta.cover,
					kind: 'coverFront' as const,
					name: meta.cover.mimeType === 'image/png' ? 'cover.png' : 'cover.jpg',
				},
			]
		: [];
	const date = meta.date ? new Date(`${meta.date}T00:00:00Z`) : undefined;
	return {
		album: tags.album,
		genre: tags.genre,
		title: meta.title || undefined,
		artist: meta.artist || undefined,
		comment: meta.comment || undefined,
		date: date && !Number.isNaN(date.getTime()) ? date : undefined,
		images: cover,
		raw,
		creationTime: null,
	};
}

/** The quality levels offered, from best to worst. */
export const QUALITY_LEVELS = [1, 0.75, 0.5, 0.25, 0] as const;

/**
 * The quantizer of each quality level, per codec, as encoders count it: QP for H.264 and HEVC,
 * 0 to 63 for VP9, AV1's q-index from 0 to 255. "High" sits where x264's CRF 21 does: no visible
 * loss at a normal viewing distance. Hardware encoders keep these as a constant QP, without their
 * adaptive quantization, so the levels lean a little towards quality.
 */
const QUANTIZERS: Record<VideoCodecId, Record<(typeof QUALITY_LEVELS)[number], number>> = {
	avc: { 1: 18, 0.75: 22, 0.5: 26, 0.25: 30, 0: 34 },
	hevc: { 1: 20, 0.75: 24, 0.5: 28, 0.25: 32, 0: 36 },
	vp9: { 1: 24, 0.75: 31, 0.5: 37, 0.25: 43, 0: 49 },
	av1: { 1: 88, 0.75: 116, 0.5: 140, 0.25: 164, 0: 188 },
};

export function quantizerFor(codec: VideoCodecId, quality: number): number {
	const level = QUALITY_LEVELS.reduce((best, candidate) =>
		Math.abs(candidate - quality) < Math.abs(best - quality) ? candidate : best,
	);
	return QUANTIZERS[codec][level];
}

/**
 * The video's rate control for Mediabunny. A quality level is a quantizer, its bitrate the
 * fallback for encoders without one. A bitrate is variable (the encoder spends bits where the
 * pictures need them); `strict` keeps it constant, for a second try under a size limit.
 */
function videoQuality(settings: VideoExportSettings, strict: boolean): Quality {
	if (settings.rateControl === 'quality' && settings.sizeLimit === null)
		return new Quality({
			quantizer: quantizerFor(settings.codec, settings.quality),
			bitrate: settings.bitrate * 1000,
		});
	return new Quality({ bitrate: settings.bitrate * 1000, bitrateMode: strict ? 'constant' : 'variable' });
}

/**
 * Where the whole picture lies on the exported one, for burned subtitles: offset and scaled by
 * the crop, as the preview lays them. Once turned or mirrored, they simply cover the picture.
 */
export function burnBox(picture: ImageDoc, upright: Size, size: Size): Box {
	if (picture.rotation !== 0 || picture.flipX || picture.flipY || picture.angle) return { x: 0, y: 0, ...size };
	const crop = effectiveCrop(picture, upright);
	const scale = size.width / crop.width;
	return { x: -crop.x * scale, y: -crop.y * scale, width: upright.width * scale, height: upright.height * scale };
}

/**
 * Draws each picture with the edits at the output size, as the preview does: the picture, the
 * text and stickers shown at its time, then the subtitles on top. Overlays and burned subtitles
 * are rasterized into a cached 2D canvas ONLY when their content changes at `time`, then uploaded
 * once and composited with fade in the single WebGL2 pass — zero per-frame 2D copies or redraws.
 */
type OverlayPainter = (
	context: OffscreenCanvasRenderingContext2D,
	overlays: readonly Overlay[],
	output: Size,
	time?: number,
) => void;

export class PictureProcessor {
	private readonly canvas: OffscreenCanvas;
	private readonly renderer: ImageRenderer;
	/** Offscreen 2D canvas used to rasterize text, stickers and subtitles only when they change. */
	private readonly overlay: { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D } | null;
	/** Visibility signature of non-zone overlays on the last uploaded overlay texture. */
	private lastOverlayKey: string | null = null;
	private readonly hasPaintedOverlays: boolean;

	constructor(
		private readonly picture: ImageDoc,
		private readonly upright: Size,
		size: Size,
		private readonly burner: SubtitleBurner | null,
		private readonly paintOverlays: OverlayPainter | null = null,
	) {
		this.canvas = new OffscreenCanvas(size.width, size.height);
		this.renderer = new ImageRenderer(this.canvas);
		this.hasPaintedOverlays = paintOverlays !== null && picture.overlays.some((overlay) => overlay.kind !== 'zone');
		const layered = burner !== null || this.hasPaintedOverlays;
		const canvas = layered ? new OffscreenCanvas(size.width, size.height) : null;
		const context = canvas?.getContext('2d');
		this.overlay = canvas && context ? { canvas, context } : null;
	}

	private overlayKey(time: number): string {
		if (!this.hasPaintedOverlays) return '';
		let key = '';
		for (let index = 0; index < this.picture.overlays.length; index++) {
			const item = this.picture.overlays[index];
			if (item && item.kind !== 'zone' && shownAt(item, time)) key += `${index},`;
		}
		return key;
	}

	/**
	 * The picture at `timestamp` in the output, `time` in the source, lasting `duration`, `level`
	 * visible (1 but in a fade).
	 */
	async draw(
		sample: VideoSample,
		timestamp: number,
		time: number,
		duration: number,
		level = 1,
	): Promise<VideoSample> {
		if (this.overlay) {
			const key = this.overlayKey(time);
			const sub = this.burner ? await this.burner.prepare(time) : { changed: false, empty: true };
			if (key !== this.lastOverlayKey || sub.changed) {
				this.lastOverlayKey = key;
				if (key === '' && sub.empty) {
					this.renderer.setOverlay(null);
				} else {
					const { canvas, context } = this.overlay;
					context.clearRect(0, 0, canvas.width, canvas.height);
					if (key !== '') this.paintOverlays?.(context, this.picture.overlays, canvas, time);
					if (!sub.empty) this.burner?.drawPrepared(context);
					this.renderer.setOverlay(canvas);
				}
			}
		}
		this.renderer.setFrame(
			sample.toCanvasImageSource(),
			{ width: sample.squarePixelWidth, height: sample.squarePixelHeight },
			sample.rotation,
		);
		this.renderer.render(this.picture, {
			region: effectiveCrop(this.picture, this.upright),
			seed: time * 97,
			time,
			fade: level,
		});
		return new VideoSample(this.canvas, { timestamp, duration });
	}

	dispose() {
		this.renderer.dispose();
	}
}

/** Runs a conversion to its end; stopping throws an AbortError. */
async function run(conversion: Conversion, onProgress: (share: number) => void, signal: AbortSignal) {
	conversion.onProgress = onProgress;
	const stop = () => {
		void conversion.cancel();
	};
	signal.addEventListener('abort', stop);
	try {
		await conversion.execute();
	} finally {
		signal.removeEventListener('abort', stop);
	}
	if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
}

/** Whether some sound will be encoded in AAC: asked for, or chosen for the container. */
function encodesAac(settings: VideoExportSettings, reencoded: boolean): boolean {
	if (settings.audio === 'aac') return true;
	return settings.audio === 'copy' && reencoded && settings.container !== 'webm';
}

/** This browser can't encode a track with the chosen settings. */
export class EncoderMissing extends Error {
	constructor(readonly kind: 'video' | 'audio') {
		super(`No ${kind} encoder for these settings`);
		this.name = 'EncoderMissing';
	}
}

/** How a sound track changes: its level in dB, and its equalizer and compressor. */
export interface TrackSound {
	decibels: number;
	sound: SoundChanges | null;
	/** Encoded again in this codec and bitrate, whatever the export's sound settings. */
	encode?: TrackEncode | null;
}

/** A sound track encoded again on its own terms: its codec, and its bitrate in kb/s. */
export interface TrackEncode {
	codec: 'aac' | 'opus';
	bitrate: number;
}

/** A sound track kept as it is. */
export const SOUND_AS_IS: TrackSound = { decibels: 0, sound: null };

/** Whether a sound track changes, and so is decoded and encoded again. */
function soundChanges(track: TrackSound): boolean {
	return track.decibels !== 0 || (track.sound !== null && changesSound(track.sound)) || Boolean(track.encode);
}

export interface ConvertJob {
	file: File;
	doc: VideoDoc;
	settings: VideoExportSettings;
	/** Size of the source's pictures, upright. */
	upright: Size;
	/** Audio tracks kept, by the IDs the file gives them, with how their sound changes. */
	audioTracks: ReadonlyMap<number, TrackSound>;
	/** Subtitles burned into the pictures. */
	burn?: BurnJob | null;
	/** Bit depth of the pictures: 10 where the encoder takes it, for HEVC and AV1. */
	bitDepth?: 8 | 10;
	/** The bitrate kept constant: a second try under a size limit the first one went over. */
	strict?: boolean;
	/** The index written first (MP4, MOV): the file is held in memory until the end. */
	fastStart?: boolean;
}

/** Largest file written with its index first, in MB: it is held in memory until the end. */
export const FAST_START_LIMIT = 512;

/** Metadata tags for a conversion: the file's, with the edited ones in their place. */
function conversionTags(meta: VideoMeta | null) {
	return (tags: MetadataTags) => writeMeta(tags, meta);
}

export interface ConvertHooks {
	loadOverlays?: () => Promise<{
		loadOverlayAssets: (overlays: readonly Overlay[]) => Promise<void>;
		drawOverlays: OverlayPainter;
	}>;
	loadBurner?: () => Promise<{ createBurner: (job: BurnJob, video: Size, box: Box) => Promise<SubtitleBurner> }>;
}

/**
 * Core video conversion without DOM overlay/burn imports, safe to bundle in Web Workers.
 */
export async function convertVideoCore(
	job: ConvertJob,
	target: Target,
	onProgress: (share: number) => void,
	signal: AbortSignal,
	hooks?: ConvertHooks,
): Promise<void> {
	const { doc, settings } = job;
	const input = new Input({ source: new BlobSource(job.file), formats: ALL_FORMATS });
	let burner: Awaited<
		ReturnType<Awaited<ReturnType<NonNullable<ConvertHooks['loadBurner']>>>['createBurner']>
	> | null = null;
	let processor: PictureProcessor | null = null;
	const audioResources: { dispose: () => void }[] = [];
	try {
		// A batch comes here without the file having been opened: its decoders load now.
		const tracks = (await input.getTracks()).filter((track) => track.isVideoTrack() || track.isAudioTrack());
		await Promise.all(tracks.map(canDecode));
		const output = new Output({ format: CONTAINERS[settings.container].create(job.fastStart), target });
		const ranges = keptRanges(doc);
		const cuts = doc.cuts.length > 0;
		// Burned subtitles are drawn over the pictures, which then go through the renderer too.
		burner =
			job.burn && settings.mode === 'encode' && hooks?.loadBurner
				? await (
						await hooks.loadBurner()
					).createBurner(
						job.burn,
						job.upright,
						burnBox(doc.picture, job.upright, outputSize(doc.picture, job.upright, settings.height)),
					)
				: null;
		const change = pictureChange(doc.picture);
		const speed = speedOf(doc);
		const fade = fadeOf(doc);
		const fading = fade.in > 0 || fade.out > 0;
		const shaped = timeShaped(doc);
		// The output's length, for the fade out: what is kept, at its new pace.
		const length = totalLength(ranges) / speed;
		const drawn = change !== 'none' || burner !== null || fading;
		// Text and stickers are drawn with their fonts and pictures, loaded before the first frame.
		let paintOverlays: OverlayPainter | null = null;
		if (hooks?.loadOverlays && doc.picture.overlays.some((overlay) => overlay.kind !== 'zone')) {
			const overlays = await hooks.loadOverlays();
			await overlays.loadOverlayAssets(doc.picture.overlays);
			paintOverlays = overlays.drawOverlays;
		}
		const size = outputSize(doc.picture, job.upright, settings.height);
		// Conversion times start at the trim; the edit's ranges are in source time.
		const offset = isShortened(doc) ? doc.trim.start : 0;
		// Played faster, pictures come closer together: kept at the source's rate, the extra ones go.
		let sourceRate: number | undefined;
		if (speed !== 1 && settings.frameRate === null) {
			const stats = await (await input.getPrimaryVideoTrack())?.computePacketStats(120);
			sourceRate = stats ? Math.round(stats.averagePacketRate * 1000) / 1000 : undefined;
		}

		const video = (track: InputVideoTrack): ConversionVideoOptions => {
			if (track.number > 1) return { discard: true };
			const options: ConversionVideoOptions = {
				codec: settings.codec,
				quality: videoQuality(settings, job.strict ?? false),
				hardwareAcceleration: settings.encoder === 'gpu' ? 'prefer-hardware' : 'prefer-software',
				frameRate: settings.frameRate ?? sourceRate,
				keyFrameInterval: settings.keyframes ?? undefined,
				bitDepth: job.bitDepth === 10 && DEEP_CODECS.has(settings.codec) ? 10 : undefined,
				forceTranscode: true,
			};
			if (!drawn && !cuts && speed === 1)
				return { ...options, width: size.width, height: size.height, fit: 'fill' };
			if (drawn) {
				processor = new PictureProcessor(doc.picture, job.upright, size, burner, paintOverlays);
				options.processedWidth = size.width;
				options.processedHeight = size.height;
				// The renderer turns the pictures itself; the file carries no rotation.
				options.allowTransformationMetadata = false;
			} else {
				options.width = size.width;
				options.height = size.height;
				options.fit = 'fill';
			}
			options.process = async (sample) => {
				const time = sample.timestamp + offset;
				if (cuts && !isKept(ranges, time)) return null;
				const timestamp = (cuts ? toOutput(ranges, time) : sample.timestamp) / speed;
				if (processor) {
					return processor.draw(
						sample,
						timestamp,
						time,
						sample.duration / speed,
						fadeLevel(fade, timestamp, length),
					);
				}
				const moved = sample.clone();
				moved.setTimestamp(timestamp);
				return moved;
			};
			return options;
		};

		const placed = placeRanges(ranges);
		const audio = (track: InputAudioTrack): ConversionAudioOptions => {
			const edit = job.audioTracks.get(track.containerId);
			if (edit === undefined) return { discard: true };
			// Removed passages and sound changes are made on decoded sound: it is then encoded again.
			const copy = settings.audio === 'copy' && !cuts && !soundChanges(edit) && !shaped;
			const options: ConversionAudioOptions = copy
				? {}
				: edit.encode
					? { codec: edit.encode.codec, quality: new Quality({ bitrate: edit.encode.bitrate * 1000 }) }
					: {
							codec:
								settings.audio === 'copy'
									? settings.container === 'webm'
										? 'opus'
										: 'aac'
									: settings.audio,
							quality: new Quality({ bitrate: settings.audioBitrate * 1000 }),
						};
			const gain = gainOf(edit.decibels);
			const placing = cuts || gain !== 1;
			const shaper = shaped ? new AudioShaper(speed, fade, length) : null;
			const sound = edit.sound && changesSound(edit.sound) ? new PieceSound(edit.sound) : null;
			if (shaper) audioResources.push(shaper);
			if (sound) audioResources.push(sound);
			if (placing || shaper || sound) {
				options.process = (sample) => {
					const pieces = placing ? placeAudio(sample, placed, offset, gain) : [sample];
					return shaper ? shaper.shape(pieces, sample, sound) : sound ? sound.apply(pieces, sample) : pieces;
				};
			}
			return options;
		};

		if (settings.mode === 'copy') {
			// Packets copied as they are: only the trim applies. MP4 starts exactly at it, an edit list
			// hiding the pictures before. Turns and mirrors are written for players to apply.
			const turn = change === 'turn' ? editTurn(doc.picture) : null;
			const copy = (track: InputAudioTrack) => (job.audioTracks.has(track.containerId) ? {} : { discard: true });
			// The pictures are copied as they are: so is what the container says of their HDR.
			const hdr = await containerHdr(job.file).catch(() => undefined);
			const conversion = await Conversion.init({
				input,
				output,
				trim: isShortened(doc) ? { start: doc.trim.start, end: doc.trim.end } : undefined,
				video: (track) =>
					track.number > 1
						? { discard: true }
						: turn
							? { rotate: turn.rotation, flip: turn.flip, hdr }
							: { hdr },
				audio: copy,
				tags: conversionTags(doc.meta),
				copy: { mode: 'forced', shiftTolerance: Number.POSITIVE_INFINITY },
			});
			await run(conversion, onProgress, signal);
			return;
		}

		// Browsers without their own AAC encoder (Chromium) get the WebAssembly one.
		const keptTracks = [...job.audioTracks.values()];
		if (shaped || keptTracks.some((track) => track.sound !== null && changesSound(track.sound))) {
			await loadAudio();
		}
		if (
			encodesAac(settings, cuts || shaped || keptTracks.some(soundChanges)) ||
			keptTracks.some((track) => track.encode?.codec === 'aac')
		) {
			await ensureAacEncoder({ numberOfChannels: 2, sampleRate: 48_000 });
		}
		const conversion = await Conversion.init({
			input,
			output,
			trim: isShortened(doc) ? { start: doc.trim.start, end: doc.trim.end } : undefined,
			video,
			audio,
			tags: conversionTags(doc.meta),
		});
		// A track left out by the browser rather than by the user would go missing silently: a
		// file without its pictures, or without a sound track that was kept.
		const lost = conversion.discardedTracks.filter((discarded) => discarded.reason !== 'discarded_by_user');
		if (!conversion.isValid || lost.length > 0) {
			throw new EncoderMissing(lost.some((discarded) => discarded.track.type === 'video') ? 'video' : 'audio');
		}
		await run(conversion, onProgress, signal);
	} finally {
		for (const resource of audioResources) resource.dispose();
		(processor as PictureProcessor | null)?.dispose();
		burner?.dispose();
		input.dispose();
	}
}

/**
 * Converts the video into `target`. Resolves once the output is finalized; stopping throws an
 * AbortError.
 */
export async function convertVideo(
	job: ConvertJob,
	target: Target,
	onProgress: (share: number) => void,
	signal: AbortSignal,
): Promise<void> {
	return convertVideoCore(job, target, onProgress, signal, {
		loadOverlays: async () => import('@/editor/overlays/draw'),
		loadBurner: async () => import('./burn'),
	});
}
