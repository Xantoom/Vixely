import type { Size } from '@/editor/picture/document';
import type { PictureEditing } from '@/editor/picture/editing';
import { useImageDoc, useImageEditor } from './store';

export { overlayEditing, type PictureEditing, useNestedPictureEditing } from '@/editor/picture/editing';

/** The image editor's picture. */
export function useImagePictureEditing(size: Size, still: ImageBitmap | null): PictureEditing {
	const doc = useImageDoc();
	const apply = useImageEditor((state) => state.apply);
	const preview = useImageEditor((state) => state.preview);
	const settle = useImageEditor((state) => state.settle);
	const aspect = useImageEditor((state) => state.cropAspect);
	const setAspect = useImageEditor((state) => state.setCropAspect);
	return { doc, size, apply, preview, settle, aspect, setAspect, still };
}
