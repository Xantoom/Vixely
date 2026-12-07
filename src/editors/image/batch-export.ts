import { adaptDoc, type ImageDoc, type Size } from '@/editor/picture/document';
import { type ItemStatus, runBatch } from '@/media/batch';
import { openFileDestination } from '@/media/file-destination';
import { uniqueName } from '@/media/save';
import type { BatchFile } from '@/media/session';
import { exportImage, exportName } from './export';
import type { ExportSettings } from './store';

export type { ItemStatus };

export interface BatchJob {
	items: BatchFile[];
	doc: ImageDoc;
	/** Size of the image the document was edited on. */
	editedSize: Size;
	ratio: number | null;
	settings: ExportSettings;
	/** Each image's progress; once done, the weights of its file before and after. */
	onStatus: (id: number, status: ItemStatus, weights?: { before: number; after: number }) => void;
	signal: AbortSignal;
}

/** Images worked on at once: one is drawn while the other is encoded, and memory stays flat. */
const CONCURRENCY = 2;

/**
 * Exports every image of a batch with the same edits and settings, two at a time so memory stays
 * flat whatever the number of photos. Each image keeps its own metadata.
 * Resolves with the number of images exported.
 */
export async function exportBatch({
	items,
	doc,
	editedSize,
	ratio,
	settings,
	onStatus,
	signal,
}: BatchJob): Promise<number> {
	const destination = await openFileDestination('pictures', 'vixely-images.zip');
	const { decodeStill, readPhotoMetadata } = await import('@/media/probe');
	const exported = await runBatch({
		items,
		concurrency: CONCURRENCY,
		signal,
		onStatus,
		async process(item, { taken }) {
			const [bitmap, photo] = await Promise.all([
				decodeStill(item.file, item.format),
				readPhotoMetadata(item.file),
			]);
			if (!bitmap) throw new Error('Unreadable image');
			const itemDoc = adaptDoc(doc, editedSize, bitmap, ratio);
			const blob = await exportImage(bitmap, itemDoc, settings, photo, signal).finally(() => {
				bitmap.close();
			});
			await destination.write(uniqueName(exportName(item.file.name, settings.format), taken), blob);
			return { before: item.file.size, after: blob.size };
		},
	});
	if (exported > 0) await destination.finish();
	return exported;
}
