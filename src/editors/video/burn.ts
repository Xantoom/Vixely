/**
 * Subtitles burned into the pictures of an export: text drawn by libass in a worker, like the
 * preview draws it, PGS pictures where the disc places them.
 */
import defaultFont from 'jassub/dist/default.woff2?url';
import modernLoader from 'jassub/dist/wasm/jassub-worker-modern.js?url';
import modernWasm from 'jassub/dist/wasm/jassub-worker-modern.wasm?url';
import loader from 'jassub/dist/wasm/jassub-worker.js?url';
import wasm from 'jassub/dist/wasm/jassub-worker.wasm?url';
import type { BurnRequest, BurnResponse } from '@/media/burn-protocol';
import type { Size } from '../image/document';
import { cuesAt, type SubtitleDoc } from '../subtitles/document';
import { scriptFonts } from '../subtitles/font-sources';
import { toAssScript } from '../subtitles/formats';
import { pictureBitmap } from '../subtitles/pgs';

/** Where the picture the subtitles lie on falls on the exported picture, in pixels. */
export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface SubtitleBurner {
	/**
	 * Renders the subtitles at `time` (source seconds) if they changed since the previous frame.
	 * `changed` is true when the cached bitmap changed; `empty` is true when no subtitle is shown.
	 */
	prepare: (time: number) => Promise<{ changed: boolean; empty: boolean }>;
	/** Draws the last prepared subtitle frame onto `context`. */
	drawPrepared: (context: OffscreenCanvasRenderingContext2D) => void;
	/** Draws the subtitles shown at `time`, in source seconds. */
	draw: (context: OffscreenCanvasRenderingContext2D, time: number) => Promise<void>;
	dispose: () => void;
}

export interface BurnJob {
	doc: SubtitleDoc;
	/** Title of the script made from subtitles other than ASS. */
	title: string;
	/** Fonts the subtitles use, such as those embedded in the video. */
	fonts: readonly Uint8Array[];
}

export async function createBurner(job: BurnJob, video: Size, box: Box): Promise<SubtitleBurner> {
	if (job.doc.format === 'pgs') return pgsBurner(job.doc, box);
	// The fonts the preview draws with, found the same way.
	const { script, fonts } = await scriptFonts(toAssScript(job.doc, job.title, video), job.fonts);
	return textBurner(script, fonts, box);
}

function pgsBurner(doc: SubtitleDoc, box: Box): SubtitleBurner {
	const size = doc.pgsSize ?? { width: 1920, height: 1080 };
	const sx = box.width / size.width;
	const sy = box.height / size.height;
	let lastPicture: NonNullable<ReturnType<typeof cuesAt>[number]['picture']> | null | undefined;
	let current: { bitmap: ImageBitmap; x: number; y: number; width: number; height: number } | null = null;
	const prepare = async (time: number) => {
		// The last line starting wins: PGS shows one composition at a time.
		const picture = cuesAt(doc, time * 1000).findLast((line) => line.picture)?.picture ?? null;
		if (picture === lastPicture) return { changed: false, empty: current === null };
		lastPicture = picture;
		if (!picture) {
			current = null;
			return { changed: true, empty: true };
		}
		const bitmap = await pictureBitmap(picture);
		current =
			bitmap && bitmap.width > 0
				? {
						bitmap,
						x: box.x + picture.x * sx,
						y: box.y + picture.y * sy,
						width: picture.width * sx,
						height: picture.height * sy,
					}
				: null;
		return { changed: true, empty: current === null };
	};
	const drawPrepared = (context: OffscreenCanvasRenderingContext2D) => {
		if (!current) return;
		context.imageSmoothingQuality = 'high';
		context.drawImage(current.bitmap, current.x, current.y, current.width, current.height);
	};
	return {
		prepare,
		drawPrepared,
		async draw(context, time) {
			await prepare(time);
			drawPrepared(context);
		},
		dispose() {
			current = null;
			lastPicture = undefined;
		},
	};
}

async function textBurner(script: string, fonts: readonly (Uint8Array | string)[], box: Box): Promise<SubtitleBurner> {
	const { default: JASSUB } = await import('jassub');
	JASSUB._test();
	const worker = new Worker(new URL('../../workers/burn.worker.ts', import.meta.url), {
		type: 'module',
		name: 'vixely-burn',
	});
	type Rendered = Extract<BurnResponse, { type: 'rendered' }>;
	const pending = new Map<number, { resolve: (response: Rendered) => void; reject: (error: Error) => void }>();
	let next = 0;
	// A failure after opening fails the frames waiting too, rather than leaving the export waiting.
	let broken: Error | null = null;
	const fail = (error: Error) => {
		broken = error;
		for (const request of pending.values()) request.reject(error);
		pending.clear();
	};
	const opened = new Promise<void>((resolve, reject) => {
		worker.onmessage = ({ data }: MessageEvent<BurnResponse>) => {
			if (data.type === 'opened') resolve();
			else if (data.type === 'failed') {
				const error = new Error(data.message);
				reject(error);
				fail(error);
			} else {
				pending.get(data.id)?.resolve(data);
				pending.delete(data.id);
			}
		};
		worker.onerror = (event) => {
			const error = new Error(event.message);
			reject(error);
			fail(error);
		};
	});
	const width = Math.max(1, Math.round(box.width));
	const height = Math.max(1, Math.round(box.height));
	const open: BurnRequest = {
		type: 'open',
		script,
		// The fallback font (Liberation Sans, metric-compatible with Arial), as the preview has it.
		fonts: [new URL(defaultFont, location.href).href, ...fonts],
		wasmUrl: new URL(JASSUB._supportsSIMD ? modernWasm : wasm, location.href).href,
		wasmWorkerUrl: new URL(JASSUB._supportsSIMD ? modernLoader : loader, location.href).href,
		width,
		height,
	};
	worker.postMessage(open);
	try {
		await opened;
	} catch (error) {
		worker.terminate();
		throw error;
	}

	let shown: ImageBitmap | null = null;
	let initialized = false;
	const prepare = async (time: number) => {
		const id = next++;
		if (broken) throw broken;
		const response = await new Promise<Rendered>((resolve, reject) => {
			pending.set(id, { resolve, reject });
			worker.postMessage({ type: 'render', id, time } satisfies BurnRequest);
		});
		const changed = !initialized || !response.same;
		initialized = true;
		if (!response.same) {
			shown?.close();
			shown = response.bitmap;
		}
		return { changed, empty: shown === null };
	};
	const drawPrepared = (context: OffscreenCanvasRenderingContext2D) => {
		if (shown) context.drawImage(shown, box.x, box.y, box.width, box.height);
	};
	return {
		prepare,
		drawPrepared,
		async draw(context, time) {
			await prepare(time);
			drawPrepared(context);
		},
		dispose() {
			shown?.close();
			worker.terminate();
		},
	};
}
