import {
	ALL_FORMATS,
	AudioSample,
	AudioSampleSink,
	AudioSampleSource,
	type AudioCodec,
	BlobSource,
	canEncodeAudio,
	EncodedAudioPacketSource,
	EncodedPacketSink,
	FlacOutputFormat,
	Input,
	type MetadataTags,
	MkvOutputFormat,
	Mp3OutputFormat,
	Mp4OutputFormat,
	OggOutputFormat,
	Output,
	type OutputFormat,
	Quality,
	WavOutputFormat,
} from 'mediabunny';
import type { GainPoint } from '@/document/gain-curve';
import { totalLength } from '@/document/timemap';
import { canDecodeAudio } from '@/media/audio-decoders';
import { findAudioTrack } from '@/media/audio-tracks';
import { DECODER_PREROLL } from '@/media/decoder';
import type { SaveTarget } from '@/media/save-target';
import { changesSound, type Planar, SoundProcessor } from '@/media/sound';
import { SpeedPitch } from '@/media/stretch';
import { loadAudio } from '@/wasm/audio';
import type { AudioExportRequest, AudioExportResponse } from '@/workers/audio-export.worker';
import {
	audioLength,
	envelope,
	keptRanges,
	pitchOf,
	soundChanges,
	speedOf,
	timeShaped,
	type AudioDoc,
} from './document';

export type AudioFormat = 'mp3' | 'aac' | 'opus' | 'flac' | 'wav';

export interface AudioFormatInfo {
	label: string;
	extension: string;
	mime: string;
	codec: AudioCodec;
	/** Bitrates offered, in kb/s, highest first. Empty for lossless formats. */
	bitrates: number[];
	defaultBitrate: number;
	/** Sample rates the encoder accepts, in hertz. */
	sampleRates: number[];
	/** Whether the bit depth can be chosen (lossless formats). */
	bitDepth: boolean;
}

/** 48 kHz is the video standard, 44.1 kHz the CD one: every player reads both, nothing else is needed. */
const RATES = [48_000, 44_100];

export const AUDIO_FORMATS: Record<AudioFormat, AudioFormatInfo> = {
	mp3: {
		label: 'MP3',
		extension: 'mp3',
		mime: 'audio/mpeg',
		codec: 'mp3',
		bitrates: [320, 256, 192, 160, 128, 96],
		defaultBitrate: 192,
		sampleRates: RATES,
		bitDepth: false,
	},
	aac: {
		label: 'AAC',
		extension: 'm4a',
		mime: 'audio/mp4',
		codec: 'aac',
		bitrates: [320, 256, 192, 160, 128, 96, 64],
		defaultBitrate: 192,
		sampleRates: RATES,
		bitDepth: false,
	},
	opus: {
		label: 'Opus',
		extension: 'opus',
		mime: 'audio/ogg',
		codec: 'opus',
		bitrates: [256, 192, 160, 128, 96, 64, 48],
		defaultBitrate: 128,
		// Opus always runs at 48 kHz internally; other rates are resampled by the decoder anyway.
		sampleRates: [48_000],
		bitDepth: false,
	},
	flac: {
		label: 'FLAC',
		extension: 'flac',
		mime: 'audio/flac',
		codec: 'flac',
		bitrates: [],
		defaultBitrate: 0,
		sampleRates: RATES,
		bitDepth: true,
	},
	wav: {
		label: 'WAV',
		extension: 'wav',
		mime: 'audio/wav',
		codec: 'pcm-s16',
		bitrates: [],
		defaultBitrate: 0,
		sampleRates: RATES,
		bitDepth: true,
	},
};

export const AUDIO_FORMAT_ORDER: AudioFormat[] = ['mp3', 'aac', 'opus', 'flac', 'wav'];

export interface AudioExportSettings {
	/**
	 * `copy` keeps the original encoding: the audio packets are copied as they are, without any
	 * loss or wait. Only possible when the sound itself is unchanged (no gain, fades, normalization).
	 */
	mode: 'copy' | 'encode';
	format: AudioFormat;
	/** kb/s, for lossy formats. */
	bitrate: number;
	/** Output rate in hertz; null keeps the source rate when the format allows it. */
	sampleRate: number | null;
	channels: 'keep' | 'stereo' | 'mono';
	/** Lossless formats only. */
	bitDepth: 16 | 24;
	/** Null keeps the source's own tags, as batches do. */
	tags: { title: string; artist: string; album: string } | null;
	/** Cover art: the source's, none, or a picture chosen by the user. */
	cover: 'keep' | 'none' | { data: Uint8Array; mimeType: string };
}

/** What the source audio is, read once when a file opens. Export settings start from it. */
export interface SourceFormat {
	codec: AudioCodec | null;
	sampleRate: number;
	channels: number;
	/** Average bitrate in kb/s, null when unknown. */
	bitrate: number | null;
	/** Bits per sample of lossless audio: 24 for high-resolution sources, 16 otherwise. */
	bitDepth: 16 | 24;
}

/** Reads the STREAMINFO block of a FLAC decoder description for its bits per sample. */
function flacBitDepth(description: AllowSharedBufferSource | undefined): 16 | 24 {
	if (!description) return 16;
	const bytes = ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
		: new Uint8Array(description);
	// "fLaC", a 4-byte block header, then STREAMINFO; bits per sample − 1 sit across its bytes 12 and 13.
	const info = bytes[0] === 0x66 ? 8 : 0;
	const high = bytes[info + 12] ?? 0;
	const low = bytes[info + 13] ?? 0;
	const bits = (((high & 0x01) << 4) | (low >> 4)) + 1;
	return bits > 16 ? 24 : 16;
}

/** Reads the bit depth from an ALAC magic cookie (byte 5 of ALACSpecificConfig). */
function alacBitDepth(description: AllowSharedBufferSource | undefined): 16 | 24 {
	if (!description) return 16;
	const bytes = ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
		: new Uint8Array(description);
	let offset = 0;
	if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x72 && bytes[6] === 0x6d && bytes[7] === 0x61)
		offset += 12;
	if (
		bytes.length >= offset + 12 &&
		bytes[offset + 4] === 0x61 &&
		bytes[offset + 5] === 0x6c &&
		bytes[offset + 6] === 0x61 &&
		bytes[offset + 7] === 0x63
	)
		offset += 12;
	const bits = bytes[offset + 5] ?? 16;
	return bits > 16 ? 24 : 16;
}

export async function readSourceFormat(file: File, trackId: number | null = null): Promise<SourceFormat | null> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	try {
		const track = await findAudioTrack(input, trackId);
		if (!track) return null;
		const [codec, sampleRate, channels] = await Promise.all([
			track.getCodec(),
			track.getSampleRate(),
			track.getNumberOfChannels(),
		]);
		const [stats, config] = await Promise.all([
			track.computePacketStats(200).catch(() => null),
			codec === 'flac' || codec === 'alac' ? track.getDecoderConfig().catch(() => null) : Promise.resolve(null),
		]);
		const wide = codec === 'pcm-s24' || codec === 'pcm-s24be' || codec === 'pcm-s32' || codec?.startsWith('pcm-f');
		return {
			codec,
			sampleRate,
			channels,
			bitrate: stats && stats.averageBitrate > 0 ? Math.round(stats.averageBitrate / 1000) : null,
			bitDepth: wide
				? 24
				: codec === 'flac'
					? flacBitDepth(config?.description)
					: codec === 'alac'
						? alacBitDepth(config?.description)
						: 16,
		};
	} catch {
		return null;
	} finally {
		input.dispose();
	}
}

/** The format that re-encodes a source most faithfully, when the user converts. */
function formatFor(codec: AudioCodec | null): AudioFormat {
	if (codec === 'mp3' || codec === 'aac' || codec === 'opus' || codec === 'flac') return codec;
	if (codec === 'alac') return 'flac';
	if (codec?.startsWith('pcm-')) return 'wav';
	// Vorbis has no encoder here; Opus is its successor.
	return codec === 'vorbis' ? 'opus' : 'mp3';
}

/** Export settings that reproduce the source: same codec, bitrate, rate, channels and depth. */
export function settingsFromSource(source: SourceFormat, current: AudioExportSettings): AudioExportSettings {
	const format = formatFor(source.codec);
	const info = AUDIO_FORMATS[format];
	const bitrate =
		source.bitrate === null || info.bitrates.length === 0
			? info.defaultBitrate
			: info.bitrates.reduce((best, kbps) =>
					Math.abs(kbps - (source.bitrate ?? 0)) < Math.abs(best - (source.bitrate ?? 0)) ? kbps : best,
				);
	return { ...current, mode: 'copy', format, bitrate, sampleRate: null, channels: 'keep', bitDepth: source.bitDepth };
}

/** Where copied packets can go, by codec: the natural container of each, Matroska for the rest. */
interface CopyTarget {
	extension: string;
	mime: string;
	label: string;
	create: () => OutputFormat;
}

function copyTarget(codec: AudioCodec): CopyTarget | null {
	const candidates: CopyTarget[] = [];
	if (codec === 'mp3')
		candidates.push({ extension: 'mp3', mime: 'audio/mpeg', label: 'MP3', create: () => new Mp3OutputFormat() });
	if (codec === 'aac' || codec === 'alac')
		candidates.push({
			extension: 'm4a',
			mime: 'audio/mp4',
			label: codec === 'alac' ? 'ALAC' : 'AAC',
			create: () => new Mp4OutputFormat({ fastStart: false }),
		});
	if (codec === 'opus' || codec === 'vorbis')
		candidates.push({
			extension: codec === 'opus' ? 'opus' : 'ogg',
			mime: 'audio/ogg',
			label: 'Ogg',
			create: () => new OggOutputFormat(),
		});
	if (codec === 'flac')
		candidates.push({ extension: 'flac', mime: 'audio/flac', label: 'FLAC', create: () => new FlacOutputFormat() });
	if (codec.startsWith('pcm-'))
		candidates.push({
			extension: 'wav',
			mime: 'audio/wav',
			label: 'WAV',
			create: () => new WavOutputFormat({ metadataFormat: 'id3' }),
		});
	candidates.push({
		extension: 'mka',
		mime: 'audio/x-matroska',
		label: 'Matroska',
		create: () => new MkvOutputFormat(),
	});
	return candidates.find((target) => target.create().getSupportedCodecs().includes(codec)) ?? null;
}

/** Name, type and extension of the file an export produces. */
export function outputType(
	settings: AudioExportSettings,
	source: SourceFormat,
	doc: AudioDoc,
): { extension: string; mime: string; label: string } {
	// Copying is only asked for: an edit of the sound encodes again, in the format chosen.
	if (settings.mode === 'copy' && source.codec && copyBlocker(doc, source) === null) {
		const target = copyTarget(source.codec);
		if (target) return target;
	}
	return AUDIO_FORMATS[settings.format];
}

/**
 * Why the original encoding can't be kept, or null when it can. Changing the sound itself (gain,
 * fades, normalization) means decoding and encoding again; cutting doesn't.
 */
export function copyBlocker(doc: AudioDoc, source: SourceFormat | null): 'volume' | 'codec' | null {
	if (!source?.codec || !copyTarget(source.codec)) return 'codec';
	if (
		doc.gain !== 0 ||
		doc.normalize !== null ||
		doc.fadeIn > 0 ||
		doc.fadeOut > 0 ||
		changesSound(soundChanges(doc)) ||
		timeShaped(doc)
	) {
		return 'volume';
	}
	return null;
}

/** The sample rate an export will have: the chosen one, or the source's if the encoder accepts it. */
export function outputRate(settings: AudioExportSettings, source: SourceFormat): number {
	const rates = AUDIO_FORMATS[settings.format].sampleRates;
	const wanted = settings.sampleRate ?? source.sampleRate;
	if (rates.includes(wanted)) return wanted;
	// The closest rate above, so nothing audible is lost; the highest otherwise.
	return rates.toReversed().find((rate) => rate >= wanted) ?? rates[0] ?? 48_000;
}

export function outputChannels(settings: AudioExportSettings, source: SourceFormat): number {
	if (settings.channels === 'mono') return 1;
	if (settings.channels === 'stereo') return 2;
	// Lossy encoders here handle mono and stereo; wider layouts are folded to stereo.
	return AUDIO_FORMATS[settings.format].bitDepth ? source.channels : Math.min(2, source.channels);
}

/** Size a lossless export will reach, in bytes, to choose a WAV layout that can hold it. */
function pcmBytes(seconds: number, rate: number, channels: number, depth: number): number {
	return seconds * rate * channels * (depth / 8);
}

const registered = new Set<AudioCodec>();

/**
 * Makes an encoder available for the codec. The browser's own encoder is used when it has one;
 * otherwise a WebAssembly encoder is loaded, only for the formats that need it.
 */
export async function ensureEncoder(
	codec: AudioCodec,
	options: { numberOfChannels: number; sampleRate: number; bitrate?: number },
) {
	if (registered.has(codec) || codec.startsWith('pcm-')) return;
	if (await canEncodeAudio(codec, options)) return;
	if (codec === 'mp3') (await import('@mediabunny/mp3-encoder')).registerMp3Encoder();
	else if (codec === 'aac') (await import('@mediabunny/aac-encoder')).registerAacEncoder();
	else if (codec === 'flac') (await import('@mediabunny/flac-encoder')).registerFlacEncoder();
	else return;
	registered.add(codec);
}

/** Whether this browser can export a format at all. Opus depends on the browser's encoder. */
export async function canExport(format: AudioFormat): Promise<boolean> {
	if (format !== 'opus') return true;
	return canEncodeAudio('opus', { numberOfChannels: 2, sampleRate: 48_000, bitrate: 128_000 });
}

function outputFormat(settings: AudioExportSettings, bytes: number): OutputFormat {
	switch (settings.format) {
		case 'mp3':
			return new Mp3OutputFormat();
		case 'aac':
			// The index goes at the end: the file is written as it is encoded, never held in memory.
			return new Mp4OutputFormat({ fastStart: false });
		case 'opus':
			return new OggOutputFormat();
		case 'flac':
			return new FlacOutputFormat();
		case 'wav':
			// Past 4 GB a WAV file needs the RF64 layout. ID3 keeps the cover and the tags.
			return new WavOutputFormat({ large: bytes > 4_000_000_000, metadataFormat: 'id3' });
	}
}

async function outputTags(input: Input, settings: AudioExportSettings): Promise<MetadataTags> {
	const source = await input.getMetadataTags().catch((): MetadataTags => ({}));
	const tags: MetadataTags = {
		creationTime: null,
		description: source.description,
		albumArtist: source.albumArtist,
		trackNumber: source.trackNumber,
		tracksTotal: source.tracksTotal,
		discNumber: source.discNumber,
		discsTotal: source.discsTotal,
		genre: source.genre,
		date: source.date,
		lyrics: source.lyrics,
		comment: source.comment,
		title: settings.tags ? settings.tags.title.trim() || undefined : source.title,
		artist: settings.tags ? settings.tags.artist.trim() || undefined : source.artist,
		album: settings.tags ? settings.tags.album.trim() || undefined : source.album,
	};
	if (settings.cover === 'keep') tags.images = source.images;
	else if (settings.cover !== 'none') tags.images = [{ ...settings.cover, kind: 'coverFront' }];
	return tags;
}

/** Reads the volume curve along increasing output times, one segment at a time. */
class CurveReader {
	private index = 0;
	constructor(private points: readonly GainPoint[]) {}

	at(time: number): number {
		const points = this.points;
		while (this.index < points.length - 1 && (points[this.index + 1]?.time ?? 0) <= time) this.index += 1;
		const before = points[this.index];
		const after = points[this.index + 1];
		if (!before) return 1;
		if (!after || after.time <= before.time || time <= before.time) return before.gain;
		return before.gain + ((after.gain - before.gain) * (time - before.time)) / (after.time - before.time);
	}
}

export interface ExportAudioOptions {
	file: File;
	/** Audio track ID; null for the file's main one. */
	track: number | null;
	doc: AudioDoc;
	settings: AudioExportSettings;
	source: SourceFormat;
	save: SaveTarget;
	signal: AbortSignal;
	onProgress: (fraction: number) => void;
}

/** Exports the audio as edited, copying the original encoding when the settings allow it. */
export async function exportAudio(options: ExportAudioOptions) {
	const { doc, settings, source } = options;
	if (settings.mode === 'copy' && copyBlocker(doc, source) === null) {
		await copyAudio(options);
		return;
	}
	await encodeAudio(options);
}

/**
 * Keeps the original encoding: the audio packets of the kept ranges are copied into a new file,
 * with no decoding and no loss. Cuts fall on packet edges (about 20 ms for MP3, AAC and Opus); a
 * packet belongs to a range when its middle does.
 */
async function copyAudio({
	file,
	track: trackId,
	doc,
	settings,
	source,
	save,
	signal,
	onProgress,
}: ExportAudioOptions) {
	const codec = source.codec;
	const target = codec ? copyTarget(codec) : null;
	if (!codec || !target) throw new Error('This audio cannot be copied as it is.');
	const ranges = keptRanges(doc);
	const total = totalLength(ranges);
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const output = new Output({ format: target.create(), target: save.target });
	try {
		const track = await findAudioTrack(input, trackId);
		if (!track) throw new Error('The file has no audio track.');
		const packets = new EncodedAudioPacketSource(codec);
		output.addAudioTrack(packets);
		output.setMetadataTags(await outputTags(input, settings));
		await output.start();
		const decoderConfig = (await track.getDecoderConfig()) ?? undefined;
		const sink = new EncodedPacketSink(track);
		const firstPacket = await sink.getFirstPacket();
		let written = 0;
		// An untouched start keeps its original timestamps, encoder delay included.
		let outputTime = firstPacket && (ranges[0]?.start ?? 0) <= 0 ? Math.min(0, firstPacket.timestamp) : 0;
		const startTime = outputTime;
		for (const range of ranges) {
			const start = (await sink.getPacket(range.start)) ?? firstPacket;
			if (!start) continue;
			// Ranges are copied in order, each after the previous one.
			for await (const packet of sink.packets(start)) {
				if (signal.aborted) throw new DOMException('The export was stopped.', 'AbortError');
				const middle = packet.timestamp + packet.duration / 2;
				if (middle >= range.end) break;
				if (middle < range.start) continue;
				const copy = packet.clone({ timestamp: outputTime });
				await packets.add(copy, written === 0 ? { decoderConfig } : undefined);
				written += 1;
				outputTime += packet.duration;
				onProgress(Math.min(1, (outputTime - startTime) / total));
			}
		}
		await output.finalize();
		await save.commit();
	} catch (error) {
		await output.cancel().catch(() => undefined);
		await save.discard().catch(() => undefined);
		throw error;
	} finally {
		input.dispose();
	}
}

/**
 * Encodes audio off the main thread in a dedicated Web Worker when available, keeping the UI
 * responsive at 120 fps while streaming encoded chunks straight to `save.writeChunk`.
 */
async function encodeAudio(options: ExportAudioOptions): Promise<void> {
	const { save, signal, onProgress } = options;
	if (typeof Worker === 'undefined' || !save.writeChunk) {
		await encodeAudioInline(options);
		return;
	}
	const writeChunk = save.writeChunk;
	const worker = new Worker(new URL('../../workers/media.worker.ts', import.meta.url), {
		type: 'module',
		name: 'audio-export',
	});
	const post = (message: AudioExportRequest) => {
		worker.postMessage(message);
	};
	return new Promise<void>((resolve, reject) => {
		let settled = false;
		let writing: Promise<void> = Promise.resolve();
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener('abort', onAbort);
			worker.terminate();
			fn();
		};
		const onAbort = () => {
			post({ type: 'abort' });
			void writing
				.catch(() => undefined)
				.then(async () => save.discard())
				.catch(() => undefined)
				.finally(() => {
					finish(() => {
						reject(new DOMException('The export was stopped.', 'AbortError'));
					});
				});
		};
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener('abort', onAbort, { once: true });
		worker.onmessage = (event: MessageEvent<AudioExportResponse>) => {
			const message = event.data;
			if (message.type === 'progress') {
				onProgress(message.fraction);
			} else if (message.type === 'chunk') {
				writing = writing.then(async () => {
					if (settled) return;
					try {
						await writeChunk(message.chunk);
						if (!settled) post({ type: 'ack', id: message.id });
					} catch (error: unknown) {
						if (!settled)
							post({
								type: 'ack',
								id: message.id,
								error: error instanceof Error ? error.message : String(error),
							});
					}
				});
			} else if (message.type === 'done') {
				void writing
					.then(async () => save.commit())
					.then(
						() => {
							finish(resolve);
						},
						(error: unknown) => {
							void save
								.discard()
								.catch(() => undefined)
								.finally(() => {
									finish(() => {
										reject(error instanceof Error ? error : new Error(String(error)));
									});
								});
						},
					);
			} else {
				void save
					.discard()
					.catch(() => undefined)
					.finally(() => {
						finish(() => {
							reject(
								message.aborted
									? new DOMException('The export was stopped.', 'AbortError')
									: new Error(message.message),
							);
						});
					});
			}
		};
		worker.onerror = (event) => {
			void save
				.discard()
				.catch(() => undefined)
				.finally(() => {
					finish(() => {
						reject(new Error(event.message || 'Audio export worker failed.'));
					});
				});
		};
		post({
			type: 'start',
			file: options.file,
			track: options.track,
			doc: options.doc,
			settings: options.settings,
			source: options.source,
		});
	});
}

/**
 * Exports the audio as edited. The source is decoded in order, range by range, and every sample
 * goes through `vixely-audio` WebAssembly DSP (denoise, compressor, EQ, WSOLA speed/pitch, TPDF
 * dither) and the volume curve; the result streams straight to the encoder and destination, so
 * memory stays flat whatever the length.
 */
export async function encodeAudioInline({
	file,
	track: trackId,
	doc,
	settings,
	source,
	save,
	signal,
	onProgress,
}: ExportAudioOptions) {
	const info = AUDIO_FORMATS[settings.format];
	const ranges = keptRanges(doc);
	// What the file lasts once sped up or slowed down.
	const length = audioLength(doc);
	const rate = outputRate(settings, source);
	const channels = outputChannels(settings, source);
	const depth = info.bitDepth ? settings.bitDepth : 16;
	const codec: AudioCodec = settings.format === 'wav' ? (depth === 24 ? 'pcm-s24' : 'pcm-s16') : info.codec;
	const bitrate = info.bitrates.length > 0 ? settings.bitrate * 1000 : undefined;
	const changes = soundChanges(doc);
	const shaped = timeShaped(doc);
	// Rounding to 16 bits after a volume change leaves a faint distortion on quiet passages;
	// a little triangular noise (dither) turns it into an inaudible hiss, as mastering tools do.
	const dither =
		depth === 16 &&
		info.bitDepth &&
		(doc.gain !== 0 || doc.fadeIn > 0 || doc.fadeOut > 0 || changesSound(changes) || shaped);
	if (changesSound(changes) || shaped) await loadAudio();
	await ensureEncoder(codec, { numberOfChannels: channels, sampleRate: rate, bitrate });

	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const output = new Output({
		format: outputFormat(settings, pcmBytes(length, rate, channels, depth)),
		target: save.target,
	});
	let processor: SoundProcessor | null = null;
	let shaper: SpeedPitch | null = null;
	try {
		const track = await findAudioTrack(input, trackId);
		if (!track) throw new Error('The file has no audio track.');
		await canDecodeAudio(track);
		const encoder = new AudioSampleSource({
			codec,
			quality: bitrate ? new Quality({ bitrate }) : undefined,
			transform: {
				numberOfChannels: channels,
				sampleRate: rate,
				sampleFormat: info.bitDepth ? (depth === 24 ? 's32' : 's16') : undefined,
			},
		});
		output.addAudioTrack(encoder);
		output.setMetadataTags(await outputTags(input, settings));
		await output.start();

		const curve = new CurveReader(envelope(doc));
		let ditherSeed = (Date.now() ^ 0x9e37_79b9) >>> 0;
		const sink = new AudioSampleSink(track);
		let sampleRate = 0;
		let planes = 0;
		/** Frames through the volume curve, before the speed change; and frames encoded. */
		let curved = 0;
		let written = 0;

		/** Applies 16-bit triangular PDF dither in place (zero WASM copy). */
		const applyTpdfDither = (samples: Float32Array, seed: number): number => {
			let state = seed >>> 0 || 0x6d2b79f5;
			const scale = (1 / 4_294_967_296) * (1 / 32_768);
			for (let i = 0; i < samples.length; i++) {
				state ^= state << 13;
				state ^= state >>> 17;
				state ^= state << 5;
				const r1 = state >>> 0;
				state ^= state << 13;
				state ^= state >>> 17;
				state ^= state << 5;
				const r2 = state >>> 0;
				samples[i] = (samples[i] ?? 0) + (r1 - r2) * scale;
			}
			return state >>> 0;
		};

		/** Hands audio to the encoder, dithered in place when needed. */
		const send = async ({ data, frames }: Planar) => {
			if (frames === 0) return;
			if (dither) ditherSeed = applyTpdfDither(data, ditherSeed);
			const edited = new AudioSample({
				data,
				format: 'f32-planar',
				numberOfChannels: planes,
				sampleRate,
				timestamp: written / sampleRate,
			});
			written += frames;
			// Waits for the encoder and the disk, so decoding never runs far ahead of them.
			await encoder.add(edited);
			edited.close();
			onProgress(Math.min(1, written / sampleRate / length));
		};

		/** Applies the volume curve to processed audio, then the speed and pitch. */
		const emit = async ({ data, frames }: Planar) => {
			if (frames === 0) return;
			const outputTime = curved / sampleRate;
			for (let i = 0; i < frames; i++) {
				const gain = curve.at(outputTime + i / sampleRate);
				for (let c = 0; c < planes; c++) {
					const at = c * frames + i;
					data[at] = (data[at] ?? 0) * gain;
				}
			}
			curved += frames;
			if (shaped) {
				shaper ??= new SpeedPitch(planes, sampleRate, speedOf(doc), pitchOf(doc));
				await send(shaper.push({ data, frames }));
			} else await send({ data, frames });
		};

		for (const range of ranges) {
			const from = Math.max(0, range.start - DECODER_PREROLL);
			// Ranges are encoded in order, each after the previous one.
			for await (const sample of sink.samples(from, range.end)) {
				if (signal.aborted) {
					sample.close();
					throw new DOMException('The export was stopped.', 'AbortError');
				}
				sampleRate = sample.sampleRate;
				planes = sample.numberOfChannels;
				const frames = sample.numberOfFrames;
				const first = Math.max(0, Math.round((range.start - sample.timestamp) * sampleRate));
				const last = Math.min(frames, Math.round((range.end - sample.timestamp) * sampleRate));
				if (last <= first) {
					sample.close();
					continue;
				}
				const count = last - first;
				const data = new Float32Array(count * planes);
				for (let c = 0; c < planes; c++) {
					sample.copyTo(data.subarray(c * count, (c + 1) * count), {
						planeIndex: c,
						format: 'f32-planar',
						frameOffset: first,
						frameCount: count,
					});
				}
				sample.close();
				// The noise reduction, compressor and equalizer run on the kept audio in one WASM pass.
				processor ??= await SoundProcessor.create(changes, planes, sampleRate);
				await emit(processor.push({ data, frames: count }));
			}
		}
		if (processor) await emit(processor.finish());
		// Set inside `emit`, which TypeScript does not follow.
		const activeShaper = shaper as SpeedPitch | null;
		if (activeShaper) await send(activeShaper.flush());
		await output.finalize();
		await save.commit();
	} catch (error) {
		await output.cancel().catch(() => undefined);
		await save.discard().catch(() => undefined);
		throw error;
	} finally {
		processor?.dispose();
		(shaper as SpeedPitch | null)?.dispose();
		input.dispose();
	}
}
