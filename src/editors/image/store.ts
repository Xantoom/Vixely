import { create } from 'zustand';
import { canRedo, canUndo, createHistory, type HistorySlice, historySlice } from '@/document/history';
import { type AspectId, cropRatio } from '@/editor/picture/aspect';
import { adaptDoc, createImageDoc, type ImageDoc, orientedSize, type Size } from '@/editor/picture/document';
import type { Sampling } from '@/editor/picture/renderer';

export {
	ASPECTS,
	type AspectId,
	aspectOf,
	cropRatio,
	type FixedAspect,
	isFixedAspect,
	turnedAspect,
} from '@/editor/picture/aspect';

export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'jxl' | 'bmp' | 'tiff' | 'ico';

export interface ExportSettings {
	format: ImageFormat;
	/** 1 to 100, for lossy formats. */
	quality: number;
	/** Largest file wanted, in kilobytes: the quality is lowered until the file fits. Null for none. */
	maxKb: number | null;
	/** Longest side of the output, in pixels. Null keeps the cropped size. */
	longestSide: number | null;
	/** An exact output size, from a format preset or typed; it wins over `longestSide`. */
	exact: Size | null;
	/** How the picture is scaled to its size: smoothly, or keeping hard pixels. */
	sampling: Sampling;
	/** The format preset last chosen, while its settings are unchanged. */
	preset: string | null;
	/** PNG only: reduce to a palette of 256 colours, much smaller and hard to tell apart. */
	pngLossy: boolean;
	/** AVIF only: `best` spends much longer searching for a smaller file. */
	avifEffort: 'fast' | 'best';
	/** EXIF kept in the export. `private` keeps camera details but never the location. */
	metadata: 'none' | 'private' | 'all';
}

interface ImageEditorState extends HistorySlice<ImageDoc> {
	/** What the history belongs to: a file, or a whole batch. Anything else starts a fresh history. */
	owner: object | null;
	/** Crop aspect constraint. A tool setting, not part of the document. */
	cropAspect: AspectId;
	exportSettings: ExportSettings;

	load: (owner: object) => void;
	/** Carries the edits over to another image of a batch, of a different size. */
	retarget: (from: Size, to: Size) => void;
	setCropAspect: (aspect: AspectId) => void;
	setExport: (settings: Partial<ExportSettings>) => void;
	/** Export settings a new file starts with, from its own format. Once per file or batch. */
	adoptSource: (owner: object, settings: Partial<ExportSettings>) => void;
	/** Owner the export settings were last taken from. */
	adopted: object | null;
}

const DEFAULT_EXPORT: ExportSettings = {
	format: 'jpeg',
	quality: 85,
	maxKb: null,
	longestSide: null,
	exact: null,
	sampling: 'smooth',
	preset: null,
	pngLossy: false,
	avifEffort: 'fast',
	metadata: 'private',
};

export const useImageEditor = create<ImageEditorState>((set, get) => ({
	...historySlice(createImageDoc(), set, get),
	owner: null,
	cropAspect: 'original',
	exportSettings: DEFAULT_EXPORT,
	adopted: null,

	load(owner) {
		if (get().owner === owner) return;
		set({
			owner,
			history: createHistory(createImageDoc()),
			gestureStart: null,
			cropAspect: 'original',
			exportSettings: DEFAULT_EXPORT,
			adopted: null,
		});
	},

	retarget(from, to) {
		const { history, cropAspect } = get();
		const ratio = cropRatio(cropAspect, orientedSize(from, history.present.rotation));
		// Past states hold coordinates of the previous image: the history starts again from here.
		set({ history: createHistory(adaptDoc(history.present, from, to, ratio)), gestureStart: null });
	},

	setCropAspect(cropAspect) {
		set({ cropAspect });
	},

	setExport(settings) {
		// A change by hand means the settings are no longer the preset's.
		set({ exportSettings: { ...get().exportSettings, preset: null, ...settings } });
	},

	adoptSource(owner, settings) {
		if (get().adopted === owner) return;
		set({ adopted: owner, exportSettings: { ...DEFAULT_EXPORT, ...settings } });
	},
}));

export function useImageDoc(): ImageDoc {
	return useImageEditor((state) => state.history.present);
}

export function useUndoState(): { canUndo: boolean; canRedo: boolean } {
	const undo = useImageEditor((state) => canUndo(state.history));
	const redo = useImageEditor((state) => canRedo(state.history));
	return { canUndo: undo, canRedo: redo };
}
