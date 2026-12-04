/**
 * Builds an animated WebP from still WebP images. A still WebP is a RIFF file whose chunks hold the
 * compressed picture (`VP8 ` lossy or `VP8L` lossless, plus `ALPH` for lossy transparency). An
 * animated one wraps those same chunks in `ANMF` frames, after a `VP8X` header and an `ANIM` chunk.
 * So each frame is compressed once, by whichever encoder is best at hand, then only rewrapped.
 */

/** Chunks of a still WebP that carry the picture. Metadata chunks are left out. */
const PICTURE_CHUNKS = new Set(['ALPH', 'VP8 ', 'VP8L']);

function fourcc(bytes: Uint8Array, at: number): string {
	return String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);
}

function pictureSlices(still: Uint8Array): { slices: Uint8Array[]; total: number } {
	if (fourcc(still, 0) !== 'RIFF' || fourcc(still, 8) !== 'WEBP') throw new Error('Not a WebP image.');
	const view = new DataView(still.buffer, still.byteOffset, still.byteLength);
	const slices: Uint8Array[] = [];
	let total = 0;
	for (let at = 12; at + 8 <= still.length;) {
		const size = view.getUint32(at + 4, true);
		const end = at + 8 + size + (size % 2);
		if (PICTURE_CHUNKS.has(fourcc(still, at))) {
			const slice = still.subarray(at, Math.min(end, still.length));
			slices.push(slice);
			total += slice.length;
		}
		at = end;
	}
	return { slices, total };
}

/** The picture chunks of a still WebP, headers included, ready to go inside an `ANMF` frame. */
export function pictureChunks(still: Uint8Array): Uint8Array {
	const { slices, total } = pictureSlices(still);
	if (slices.length === 1 && slices[0]) return slices[0].slice();
	const out = new Uint8Array(total);
	let at = 0;
	for (const part of slices) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

function uint24(view: DataView, at: number, value: number) {
	view.setUint8(at, value & 0xff);
	view.setUint8(at + 1, (value >> 8) & 0xff);
	view.setUint8(at + 2, (value >> 16) & 0xff);
}

function writeFourcc(out: Uint8Array, at: number, name: string) {
	out[at] = name.charCodeAt(0);
	out[at + 1] = name.charCodeAt(1);
	out[at + 2] = name.charCodeAt(2);
	out[at + 3] = name.charCodeAt(3);
}

export interface WebpFrame {
	/** A still WebP of the whole canvas. */
	still: Uint8Array;
	/** How long it shows, in milliseconds. */
	duration: number;
}

/**
 * Assembles an animated WebP in a single allocation and a single copy of each frame's compressed
 * bytes. `repeat` follows GIF: 0 loops forever, −1 plays once, n plays n + 1 times.
 */
export function assembleWebp(frames: readonly WebpFrame[], width: number, height: number, repeat: number): Uint8Array {
	const parsed = frames.map((frame) => ({
		duration: Math.max(1, Math.min(0xffffff, Math.round(frame.duration))),
		...pictureSlices(frame.still),
	}));
	// VP8X (8 + 10 = 18) + ANIM (8 + 6 = 14) = 32 bytes before the ANMF frames.
	let bodyLength = 18 + 14;
	for (const frame of parsed) {
		const payloadLength = 16 + frame.total;
		bodyLength += 8 + payloadLength + (payloadLength % 2);
	}
	const file = new Uint8Array(12 + bodyLength);
	const view = new DataView(file.buffer);

	writeFourcc(file, 0, 'RIFF');
	view.setUint32(4, 4 + bodyLength, true);
	writeFourcc(file, 8, 'WEBP');

	// VP8X: animation (0x02) + alpha (0x10).
	writeFourcc(file, 12, 'VP8X');
	view.setUint32(16, 10, true);
	view.setUint8(20, 0x02 | 0x10);
	uint24(view, 24, width - 1);
	uint24(view, 27, height - 1);

	// ANIM: transparent background + loop count (0 = forever).
	writeFourcc(file, 30, 'ANIM');
	view.setUint32(34, 6, true);
	view.setUint32(38, 0, true);
	view.setUint16(42, repeat === 0 ? 0 : repeat < 0 ? 1 : Math.min(65_535, repeat + 1), true);

	let offset = 44;
	for (const frame of parsed) {
		const payloadLength = 16 + frame.total;
		writeFourcc(file, offset, 'ANMF');
		view.setUint32(offset + 4, payloadLength, true);
		// Offset 0, 0; full canvas; no blending, so each frame replaces the last.
		uint24(view, offset + 14, width - 1);
		uint24(view, offset + 17, height - 1);
		uint24(view, offset + 20, frame.duration);
		view.setUint8(offset + 23, 0x02);
		let at = offset + 24;
		for (const slice of frame.slices) {
			file.set(slice, at);
			at += slice.length;
		}
		offset += 8 + payloadLength + (payloadLength % 2);
	}
	return file;
}
