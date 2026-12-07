import {
	type AudioCodec,
	canEncodeAudio,
	FlacOutputFormat,
	type Input,
	type MetadataTags,
	MkvOutputFormat,
	Mp3OutputFormat,
	Mp4OutputFormat,
	OggOutputFormat,
	type OutputFormat,
	WavOutputFormat,
} from 'mediabunny';
import { findAudioTrack } from '@/media/audio-tracks';
import { withSharedInput } from '@/media/container-cache';
import type { SaveTarget } from '@/media/save-target';
import { changesSound } from '@/media/sound';
import { type AudioDoc, soundChanges, timeShaped } from './document';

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
	try {
		return await withSharedInput(file, async (input) => {
			const track = await findAudioTrack(input, trackId);
			if (!track) return null;
			const [codec, sampleRate, channels] = await Promise.all([
				track.getCodec(),
				track.getSampleRate(),
				track.getNumberOfChannels(),
			]);
			const [stats, config] = await Promise.all([
				track.computePacketStats(200).catch(() => null),
				codec === 'flac' || codec === 'alac'
					? track.getDecoderConfig().catch(() => null)
					: Promise.resolve(null),
			]);
			const wide =
				codec === 'pcm-s24' || codec === 'pcm-s24be' || codec === 'pcm-s32' || codec?.startsWith('pcm-f');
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
		});
	} catch {
		return null;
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
export interface CopyTarget {
	extension: string;
	mime: string;
	label: string;
	create: () => OutputFormat;
}

export function copyTarget(codec: AudioCodec): CopyTarget | null {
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

/** Whether this browser can export a format at all. Opus depends on the browser's encoder. */
export async function canExport(format: AudioFormat): Promise<boolean> {
	if (format !== 'opus') return true;
	return canEncodeAudio('opus', { numberOfChannels: 2, sampleRate: 48_000, bitrate: 128_000 });
}

export function outputFormat(settings: AudioExportSettings, bytes: number): OutputFormat {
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

export async function outputTags(input: Input, settings: AudioExportSettings): Promise<MetadataTags> {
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
