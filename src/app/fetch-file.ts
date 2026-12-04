import type { MediaKind } from '@/editors/registry';
import { sanitizeFileName } from '@/media/save';

/** Why a file at an address could not be opened. */
export class FetchFileError extends Error {
	constructor(
		readonly reason: 'address' | 'blocked' | 'status',
		readonly status?: number,
	) {
		super(reason);
	}
}

/** The address of a file when `text` is one (https; http only in local development), else null. */
export function fileAddress(text: string): URL | null {
	try {
		const url = new URL(text.trim());
		if (url.protocol === 'https:') return url;
		return !import.meta.env.PROD && url.protocol === 'http:' ? url : null;
	} catch {
		return null;
	}
}

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function nameFrom(url: URL, response: Response): string {
	const disposition = response.headers.get('content-disposition') ?? '';
	const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
	if (match?.[1]) return sanitizeFileName(safeDecode(match[1]), url.hostname);
	const last = safeDecode(url.pathname.split('/').pop() ?? '');
	return sanitizeFileName(last, url.hostname);
}

/**
 * Downloads the file at `address` into the page. Only sites that let other pages read their files
 * (CORS) allow it; the others answer nothing a page can read.
 */
export async function fetchFile(address: string, signal?: AbortSignal): Promise<File> {
	const url = fileAddress(address);
	if (!url) throw new FetchFileError('address');
	let response: Response;
	try {
		response = await fetch(url, { signal, credentials: 'omit' });
	} catch (error) {
		if (error instanceof DOMException && error.name === 'AbortError') throw error;
		throw new FetchFileError('blocked');
	}
	if (!response.ok) throw new FetchFileError('status', response.status);
	const blob = await response.blob();
	return new File([blob], nameFrom(url, response), { type: blob.type });
}

/** The example each editor offers, made for Vixely (scripts/app-samples.ts). */
const SAMPLES: Record<MediaKind, string> = {
	video: 'sunset.mkv',
	image: 'lake.jpg',
	gif: 'sunset.gif',
	audio: 'sunset.mp3',
	subtitles: 'sunset.mkv',
};

/** Whether this browser decodes the H.264 of the video example; builds without it get VP9. */
async function decodesH264(): Promise<boolean> {
	try {
		const { supported } = await VideoDecoder.isConfigSupported({
			codec: 'avc1.64001f',
			codedWidth: 1280,
			codedHeight: 720,
		});
		return supported === true;
	} catch {
		return false;
	}
}

export async function fetchSample(kind: MediaKind): Promise<File> {
	const name = SAMPLES[kind];
	const video = name.endsWith('.mkv') && !(await decodesH264());
	const response = await fetch(`/samples/${video ? name.replace('.mkv', '-vp9.mkv') : name}`);
	if (!response.ok) throw new FetchFileError('status', response.status);
	const blob = await response.blob();
	return new File([blob], name, { type: blob.type });
}
