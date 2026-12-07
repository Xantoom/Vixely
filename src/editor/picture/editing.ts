import type { HistorySlice } from '@/document/history';
import type { OverlayEditing } from '@/editor/overlays/editing';
import type { AspectId } from './aspect';
import type { ImageDoc, Size } from './document';

/**
 * A picture being edited: its document and how to change it. The crop and adjustment panels work
 * on this, so the image, video and GIF editors share them.
 */
export interface PictureEditing {
	doc: ImageDoc;
	/** Size of the picture as it comes, before the document's rotation. */
	size: Size;
	/** Applies a change as one undo step. */
	apply: (change: (doc: ImageDoc) => ImageDoc) => void;
	/** Changes the picture during a gesture, without undo steps. */
	preview: (change: (doc: ImageDoc) => ImageDoc) => void;
	/** Ends the gesture: everything since it started becomes one undo step. */
	settle: () => void;
	aspect: AspectId;
	setAspect: (aspect: AspectId) => void;
	/** The picture upright and unedited, for the looks' thumbnails and the automatic correction. */
	still: ImageBitmap | null;
}

interface PictureStoreState<Doc extends { picture: ImageDoc }> extends HistorySlice<Doc> {
	cropAspect: AspectId;
	setCropAspect: (aspect: AspectId) => void;
}

/**
 * Exposes the `picture` field of a timed editor store (video or GIF) as `PictureEditing`, so the
 * crop, adjustment, text and sticker panels work on it through that editor's undo history.
 */
export function useNestedPictureEditing<
	Doc extends { picture: ImageDoc },
	State extends PictureStoreState<Doc> = PictureStoreState<Doc>,
>(useStore: <T>(selector: (state: State) => T) => T, size: Size, still: ImageBitmap | null): PictureEditing {
	const doc = useStore((state) => state.history.present.picture);
	const apply = useStore((state) => state.apply);
	const preview = useStore((state) => state.preview);
	const settle = useStore((state) => state.settle);
	const aspect = useStore((state) => state.cropAspect);
	const setAspect = useStore((state) => state.setCropAspect);
	const onPicture =
		(change: (picture: ImageDoc) => ImageDoc) =>
		(current: Doc): Doc => ({ ...current, picture: change(current.picture) });
	return {
		doc,
		size,
		apply: (change) => {
			apply(onPicture(change));
		},
		preview: (change) => {
			preview(onPicture(change));
		},
		settle,
		aspect,
		setAspect,
		still,
	};
}

/** The text and stickers of a picture, changed through its history. */
export function overlayEditing(picture: PictureEditing): OverlayEditing {
	return {
		overlays: picture.doc.overlays,
		apply: (change) => {
			picture.apply((doc) => ({ ...doc, overlays: change(doc.overlays) }));
		},
		preview: (change) => {
			picture.preview((doc) => ({ ...doc, overlays: change(doc.overlays) }));
		},
		settle: picture.settle,
	};
}
