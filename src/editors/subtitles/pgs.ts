/** PGS pictures for the preview, and `.sup` files for export, through vixely-subs. */
import { loadSubs } from '@/wasm/subs';
import { type Picture, shownCues, type SubtitleDoc } from './document';

/** Bounded LRU cache of decoded PGS bitmaps (larger than visible grid rows so visible bitmaps aren't evicted). */
const PGS_CACHE_LIMIT = 96;
const decoded = new Map<Uint8Array, Promise<ImageBitmap | null>>();

/** The picture of a PGS line, ready to draw at its place in the video frame. */
export async function pictureBitmap(picture: Picture): Promise<ImageBitmap | null> {
	let bitmap = decoded.get(picture.set);
	if (bitmap) {
		decoded.delete(picture.set);
		decoded.set(picture.set, bitmap);
		return bitmap;
	}
	const pending = loadSubs()
		.then(async (subs) => {
			const image = subs.pgs_decode(picture.set);
			if (!image) return null;
			try {
				const raw = image.pixels();
				const clamped =
					raw.buffer instanceof ArrayBuffer
						? new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength)
						: new Uint8ClampedArray(raw);
				const pixels = new ImageData(clamped, image.width, image.height);
				return await createImageBitmap(pixels);
			} finally {
				image.free();
			}
		})
		.catch((error: unknown) => {
			if (decoded.get(picture.set) === pending) decoded.delete(picture.set);
			throw error;
		});
	bitmap = pending;
	decoded.set(picture.set, bitmap);
	if (decoded.size > PGS_CACHE_LIMIT) {
		const oldest = decoded.keys().next().value;
		if (oldest) {
			// Drop from the cache and let GC reclaim the bitmap once any in-flight draw finishes.
			decoded.delete(oldest);
		}
	}
	return bitmap;
}

/** Pictures of the document in time order, packed side by side for vixely-subs. */
function packPictures(doc: SubtitleDoc) {
	const lines = shownCues(doc).filter((cue) => cue.picture);
	const offsets = [0];
	for (const cue of lines) offsets.push((offsets.at(-1) ?? 0) + (cue.picture?.set.length ?? 0));
	const data = new Uint8Array(offsets.at(-1) ?? 0);
	lines.forEach((cue, k) => {
		if (cue.picture) data.set(cue.picture.set, offsets[k]);
	});
	return {
		starts: Float64Array.from(lines.map((cue) => cue.start)),
		ends: Float64Array.from(lines.map((cue) => cue.end)),
		offsets: Uint32Array.from(offsets),
		data,
	};
}

/** The document as a `.sup` file: each picture at its line's times, in time order. */
export async function writeSup(doc: SubtitleDoc): Promise<Uint8Array> {
	const subs = await loadSubs();
	const { starts, ends, offsets, data } = packPictures(doc);
	return subs.pgs_write(starts, ends, offsets, data);
}

/** The document as Matroska blocks: one display set each, clearing sets included. */
export async function pgsBlocks(doc: SubtitleDoc) {
	const subs = await loadSubs();
	const { starts, ends, offsets, data } = packPictures(doc);
	const packets = subs.pgs_mkv_packets(starts, ends, offsets, data);
	const blocks = {
		starts: packets.starts(),
		durations: packets.durations(),
		offsets: packets.offsets(),
		data: packets.data(),
	};
	packets.free();
	return blocks;
}
