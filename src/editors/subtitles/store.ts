import { create } from 'zustand';
import { canRedo, canUndo, createHistory, type History, type HistorySlice, historySlice } from '@/document/history';
import type { SubtitleDoc, SubtitleFormat } from './document';
import type { EncodingId } from './formats/encoding';

export interface SubtitleExportSettings {
	format: SubtitleFormat;
	/** A subtitle file, or the video the subtitles came from with its tracks. */
	target: 'file' | 'video';
}

interface SubtitleEditorState extends HistorySlice<SubtitleDoc> {
	/** Which document is shown: a track of the opened file. Changes when another one is shown. */
	key: string | null;
	/** Character set the file was read with. */
	encoding: EncodingId;
	/** Selected cues. The last one clicked is `active`, the one the edit box shows. */
	selection: ReadonlySet<number>;
	active: number | null;
	exportSettings: SubtitleExportSettings;

	/** Shows a document with its history: a track read for the first time, or one shown again. */
	show: (key: string, history: History<SubtitleDoc>, encoding: EncodingId) => void;
	/** The same file read again with another character set: a fresh history. */
	reload: (doc: SubtitleDoc, encoding: EncodingId) => void;
	/**
	 * Lines read after the document was shown: added to every state of its history, without an
	 * undo step. Only for the document shown under `key`.
	 */
	extend: (key: string, change: (doc: SubtitleDoc) => SubtitleDoc) => void;
	select: (ids: Iterable<number>, active?: number | null) => void;
	setExport: (settings: Partial<SubtitleExportSettings>) => void;
}

function emptyDoc(): SubtitleDoc {
	return { format: 'srt', cues: [], ass: null, vttHeader: null };
}

export const useSubtitleEditor = create<SubtitleEditorState>((set, get) => ({
	...historySlice(emptyDoc(), set, get),
	key: null,
	encoding: 'utf-8',
	selection: new Set(),
	active: null,
	exportSettings: { format: 'srt', target: 'file' },

	show(key, history, encoding) {
		const first = history.present.cues.find((cue) => !cue.comment)?.id ?? null;
		set({
			key,
			history,
			gestureStart: null,
			encoding,
			selection: new Set(first === null ? [] : [first]),
			active: first,
			// Export defaults to the track's own format.
			exportSettings: { format: history.present.format, target: get().exportSettings.target },
		});
	},

	reload(doc, encoding) {
		set({ history: createHistory(doc), gestureStart: null, encoding, selection: new Set(), active: null });
	},

	extend(key, change) {
		const { history, gestureStart } = get();
		if (get().key !== key) return;
		set({
			history: {
				past: history.past.map(change),
				present: change(history.present),
				future: history.future.map(change),
			},
			gestureStart: gestureStart && change(gestureStart),
		});
	},

	select(ids, active) {
		const selection = new Set(ids);
		set({ selection, active: active === undefined ? ([...selection].at(-1) ?? null) : active });
	},

	setExport(settings) {
		set({ exportSettings: { ...get().exportSettings, ...settings } });
	},
}));

export function useSubtitleDoc(): SubtitleDoc {
	return useSubtitleEditor((state) => state.history.present);
}

export function useSubtitleUndoState(): { canUndo: boolean; canRedo: boolean } {
	const undo = useSubtitleEditor((state) => canUndo(state.history));
	const redo = useSubtitleEditor((state) => canRedo(state.history));
	return { canUndo: undo, canRedo: redo };
}
