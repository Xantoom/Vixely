import { Zip, ZipPassThrough } from 'fflate';
import { isPickerCancel } from './save';
import { downloadTarget, type SaveTarget } from './save-target';

/**
 * Where the files of a batch go when each one is made whole in memory (images, GIFs): a folder
 * picked once, or a ZIP streamed to disk as each file finishes.
 */
export interface FileDestination {
	write: (name: string, blob: Blob) => Promise<void>;
	finish: () => Promise<void>;
}

/**
 * Streams stored (uncompressed) entries into an `append` sink one chunk at a time, so a ZIP of
 * already-compressed files uses O(1) memory instead of holding the whole archive in RAM.
 */
export function createStreamingZip(append: (chunk: Uint8Array) => Promise<void>) {
	let chain = Promise.resolve();
	let failed: Error | null = null;
	const check = () => {
		if (failed) throw failed;
	};
	const zip = new Zip((error, chunk) => {
		if (error) {
			failed ??= error;
			return;
		}
		if (chunk.byteLength > 0) {
			const copy = chunk.slice();
			chain = chain.then(async () => append(copy));
		}
	});
	return {
		async add(name: string, bytes: Uint8Array) {
			check();
			const entry = new ZipPassThrough(name);
			zip.add(entry);
			entry.push(bytes, true);
			await chain;
			check();
		},
		async finish() {
			check();
			zip.end();
			await chain;
			check();
		},
	};
}

async function folderDestination(startIn: 'pictures' | 'videos'): Promise<FileDestination | null> {
	if (!window.showDirectoryPicker) return null;
	let folder: FileSystemDirectoryHandle;
	try {
		folder = await window.showDirectoryPicker({ mode: 'readwrite', startIn });
	} catch (error) {
		if (isPickerCancel(error)) throw error;
		return null;
	}
	return {
		async write(name, blob) {
			const handle = await folder.getFileHandle(name, { create: true });
			const writable = await handle.createWritable();
			try {
				await writable.write(blob);
				await writable.close();
			} catch (error) {
				await writable.abort().catch(() => undefined);
				throw error;
			}
		},
		finish: async () => Promise.resolve(),
	};
}

function zipDestination(zipName: string): FileDestination {
	let state: { target: SaveTarget; zip: ReturnType<typeof createStreamingZip> } | null = null;
	const ensure = async () => {
		if (state) return state;
		const target = await downloadTarget(zipName, { mime: 'application/zip', extension: 'zip', description: 'ZIP' });
		state = { target, zip: createStreamingZip(target.append) };
		return state;
	};
	return {
		async write(name, blob) {
			const { zip } = await ensure();
			await zip.add(name, new Uint8Array(await blob.arrayBuffer()));
		},
		async finish() {
			if (!state) return;
			const { target, zip } = state;
			state = null;
			try {
				await zip.finish();
				await target.commit();
			} catch (error) {
				await target.discard().catch(() => undefined);
				throw error;
			}
		},
	};
}

/**
 * A folder the user picks where the browser allows it (Chrome, Edge), a streamed ZIP otherwise.
 * Throws an AbortError when the user closes the folder picker. Must be called from the click.
 */
export async function openFileDestination(startIn: 'pictures' | 'videos', zipName: string): Promise<FileDestination> {
	return (await folderDestination(startIn)) ?? zipDestination(zipName);
}
