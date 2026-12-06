import { create } from 'zustand';
import { canRedo, canUndo, createHistory, type HistorySlice, historySlice } from '@/document/history';
import { clampView, type Range } from '@/document/timemap';
import { type AudioDoc, createAudioDoc } from './document';
import { AUDIO_FORMATS, type AudioExportSettings, settingsFromSource, type SourceFormat } from './export';
import type { CarriedVideoAudio } from './from-video';

export type AudioTags = NonNullable<AudioExportSettings['tags']>;

interface AudioEditorState extends HistorySlice<AudioDoc> {
	/** The file the history belongs to. Another file starts a fresh history. */
	owner: object | null;

	/** Where playback starts and where the playhead is drawn, in source seconds. */
	playhead: number;
	playing: boolean;
	/** Passage selected on the waveform, in source seconds. Not part of the document. */
	selection: Range | null;
	/** Visible part of the timeline, in source seconds. */
	view: Range;
	exportSettings: AudioExportSettings;
	/** Owner whose export settings were taken from its source file, so it happens once. */
	adopted: object | null;
	/** Audio track edited, for videos with several; null for the file's main one. */
	audioTrack: number | null;

	load: (owner: object, duration: number, tags: AudioTags, carried?: CarriedVideoAudio | null) => void;
	/** Moves the edits of a batch to another file: its own length, everything kept. */
	retarget: (duration: number) => void;
	setPlayhead: (time: number) => void;
	setPlaying: (playing: boolean) => void;
	setSelection: (selection: Range | null) => void;
	setView: (view: Range) => void;
	setExport: (settings: Partial<AudioExportSettings>) => void;
	/** Starts the export settings from the source's own format, once per file or batch. */
	adoptSource: (source: SourceFormat) => void;
	/** Edits another audio track of the file; its format is adopted again. */
	setAudioTrack: (track: number | null) => void;
}

function defaultExport(tags: AudioTags): AudioExportSettings {
	return {
		mode: 'copy',
		format: 'mp3',
		bitrate: AUDIO_FORMATS.mp3.defaultBitrate,
		sampleRate: null,
		channels: 'keep',
		bitDepth: 16,
		tags,
		cover: 'keep',
	};
}

export const useAudioEditor = create<AudioEditorState>((set, get) => ({
	...historySlice(createAudioDoc(0), set, get),
	owner: null,
	playhead: 0,
	playing: false,
	selection: null,
	view: { start: 0, end: 0 },
	exportSettings: defaultExport({ title: '', artist: '', album: '' }),
	adopted: null,
	audioTrack: null,

	load(owner, duration, tags, carried) {
		if (!carried && get().owner === owner) return;
		const base = createAudioDoc(duration);
		const start = carried?.edits.trim ? Math.min(duration, Math.max(0, carried.edits.trim.start)) : base.trim.start;
		const end = carried?.edits.trim ? Math.min(duration, Math.max(start, carried.edits.trim.end)) : base.trim.end;
		const doc: AudioDoc = carried ? { ...base, ...carried.edits, duration, trim: { start, end } } : base;
		set({
			owner,
			history: createHistory(doc),
			gestureStart: null,
			playhead: doc.trim.start,
			playing: false,
			selection: null,
			view: { start: 0, end: duration },
			exportSettings: defaultExport(tags),
			adopted: null,
			audioTrack: carried?.track ?? null,
		});
	},

	retarget(duration) {
		const { history } = get();
		if (history.present.duration === duration) return;
		const doc = { ...history.present, duration, trim: { start: 0, end: duration }, cuts: [] };
		// Past states belong to the other file: the history starts again from here.
		set({
			history: createHistory(doc),
			gestureStart: null,
			selection: null,
			playhead: 0,
			view: { start: 0, end: duration },
		});
	},

	setPlayhead(playhead) {
		set({ playhead });
	},

	setPlaying(playing) {
		set({ playing });
	},

	setSelection(selection) {
		set({ selection });
	},

	setView(view) {
		set({ view: clampView(view, get().history.present.duration) });
	},

	adoptSource(source) {
		const { owner, adopted, exportSettings } = get();
		if (!owner || adopted === owner) return;
		set({ exportSettings: settingsFromSource(source, exportSettings), adopted: owner });
	},

	setExport(settings) {
		set({ exportSettings: { ...get().exportSettings, ...settings } });
	},

	setAudioTrack(audioTrack) {
		get().setPlaying(false);
		set({ audioTrack, adopted: null });
	},
}));

export function useAudioDoc(): AudioDoc {
	return useAudioEditor((state) => state.history.present);
}

export function useAudioUndoState(): { canUndo: boolean; canRedo: boolean } {
	const undo = useAudioEditor((state) => canUndo(state.history));
	const redo = useAudioEditor((state) => canRedo(state.history));
	return { canUndo: undo, canRedo: redo };
}
