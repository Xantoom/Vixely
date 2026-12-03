/** Prefix of temporary export files written to the browser's private storage. */
export const TEMPORARY_PREFIX = 'vixely-export-';

/** Removes files left in private storage by earlier exports. One still being written refuses. */
export async function removeLeftovers(root: FileSystemDirectoryHandle) {
	for await (const name of root.keys()) {
		if (name.startsWith(TEMPORARY_PREFIX)) await root.removeEntry(name).catch(() => undefined);
	}
}

/** What a closed tab left in private storage goes at the next visit. */
export async function clearLeftovers() {
	try {
		await removeLeftovers(await navigator.storage.getDirectory());
	} catch {
		// No private storage: nothing was left in it.
	}
}
