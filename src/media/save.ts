/** Strips path separators, control characters, and Windows-reserved symbols from a filename. */
export function sanitizeFileName(raw: string, fallback = 'file'): string {
	const base = raw.split(/[\\/]/).pop() ?? '';
	let cleaned = '';
	for (const char of base) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f || '<>:"|?*'.includes(char)) continue;
		cleaned += char;
	}
	cleaned = cleaned.trim().replace(/^\.+/, '');
	return cleaned || fallback;
}

/** Name of an exported file: the original name with the new extension, marked when it would be the same. */
export function outputName(original: string, extension: string, aliases: readonly string[] = []): string {
	const safe = sanitizeFileName(original);
	const dot = safe.lastIndexOf('.');
	const base = dot > 0 ? safe.slice(0, dot) : safe;
	const current = dot > 0 ? safe.slice(dot + 1).toLowerCase() : '';
	const same = current === extension || aliases.includes(current);
	return `${base}${same ? '-edited' : ''}.${extension}`;
}

/** Hands a file to the browser's downloads. */
export function download(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = name;
	link.click();
	// The download reads the blob asynchronously; a minute is plenty to start it.
	setTimeout(() => {
		URL.revokeObjectURL(url);
	}, 60_000);
}

/** Whether an error means the user closed a file picker rather than something failing. */
export function isPickerCancel(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'AbortError';
}

/** `photo.jpg`, then `photo (2).jpg`: two sources can map to the same output name. */
export function uniqueName(name: string, taken: Set<string>): string {
	let candidate = name;
	const dot = name.lastIndexOf('.');
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : '';
	for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
		candidate = `${stem} (${n})${ext}`;
	}
	taken.add(candidate.toLowerCase());
	return candidate;
}

/**
 * Saves a file. Where the browser allows it, the user picks the destination; otherwise the file
 * goes to the downloads folder. Resolves with false if the user cancelled.
 */
export async function saveFile(blob: Blob, name: string): Promise<boolean> {
	if (window.showSaveFilePicker) {
		try {
			const handle = await window.showSaveFilePicker({
				suggestedName: name,
				types: [{ description: blob.type, accept: { [blob.type]: [`.${name.split('.').pop() ?? ''}`] } }],
			});
			const writable = await handle.createWritable();
			try {
				await writable.write(blob);
				await writable.close();
			} catch (error) {
				await writable.abort().catch(() => undefined);
				throw error;
			}
			return true;
		} catch (error) {
			if (isPickerCancel(error)) return false;
			// Other failures (permissions, policy) fall back to a regular download.
		}
	}
	download(blob, name);
	return true;
}
