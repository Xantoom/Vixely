import { fadeOf, speedOf, type VideoDoc } from '../video/document';
import type { TrackEncode } from '../video/export';
import type { MuxTrack } from '../video/mux';
import { type AudioDoc, createAudioDoc } from './document';
import { AUDIO_FORMATS, type AudioExportSettings, settingsFromSource, type SourceFormat } from './export';

export interface CarriedVideoAudio {
	/** Container ID of the track to edit; null for the file's main one. */
	track: number | null;
	/** Edits carried from the video editor onto the audio document. */
	edits: Partial<AudioDoc>;
}

/** The edits of a video waiting for the audio editor to open it, with the file they belong to. */
let pending: { file: File; carried: CarriedVideoAudio } | null = null;

type AudioTrackSound = Pick<MuxTrack, 'decibels' | 'eq' | 'compress' | 'added'>;

/**
 * Builds the audio document of a video's audio track: for an embedded track it keeps the video's
 * trim, cuts, speed and fades; in all cases it keeps the track's volume, equalizer and compressor.
 */
export function videoAudioDoc(videoDoc: VideoDoc, track: AudioTrackSound, duration = videoDoc.duration): AudioDoc {
	const base = createAudioDoc(duration);
	const sound: Partial<AudioDoc> = {
		gain: track.decibels,
		eq: [...track.eq],
		...(track.compress > 0 ? { compress: track.compress } : {}),
	};
	if (track.added !== null) return { ...base, ...sound };
	const speed = speedOf(videoDoc);
	const fade = fadeOf(videoDoc);
	const start = Math.min(duration, Math.max(0, videoDoc.trim.start));
	const end = Math.min(duration, Math.max(start, videoDoc.trim.end));
	const cuts = videoDoc.cuts
		.map((range) => ({
			start: Math.min(end, Math.max(start, range.start)),
			end: Math.min(end, Math.max(start, range.end)),
		}))
		.filter((range) => range.end > range.start);
	return {
		...base,
		trim: { start, end },
		cuts,
		...(speed !== 1 ? { speed } : {}),
		fadeIn: fade.in,
		fadeOut: fade.out,
		...sound,
	};
}

/** Records a video's audio track and edits so the audio editor opens right into them. */
export function carryVideoAudio(file: File, videoDoc: VideoDoc, track: AudioTrackSound & Pick<MuxTrack, 'number'>) {
	const doc = videoAudioDoc(videoDoc, track);
	const { duration: _, ...edits } = doc;
	pending = {
		file,
		carried: {
			track: track.added ? null : track.number,
			edits:
				track.added === null
					? edits
					: { gain: doc.gain, eq: doc.eq, ...(doc.compress ? { compress: doc.compress } : {}) },
		},
	};
}

/** The audio edits carried for this file, once: opening it again starts afresh. */
export function takeVideoAudio(file: File): CarriedVideoAudio | null {
	const carried = pending?.file === file ? pending.carried : null;
	pending = null;
	return carried;
}

/** Export settings for downloading a video's audio track directly: copied when untouched, else encoded. */
export function audioSettingsForTrack(source: SourceFormat, encode: TrackEncode | null): AudioExportSettings {
	const base = settingsFromSource(source, {
		mode: 'copy',
		format: 'mp3',
		bitrate: AUDIO_FORMATS.mp3.defaultBitrate,
		sampleRate: null,
		channels: 'keep',
		bitDepth: 16,
		tags: null,
		cover: 'keep',
	});
	if (!encode) return base;
	return { ...base, mode: 'encode', format: encode.codec, bitrate: encode.bitrate };
}
