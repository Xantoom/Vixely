import { readGifInfo } from '@/media/gif-info';
import type { SourceTiming } from './document';

export const ANIMATION_MIME: Record<'gif' | 'webp' | 'apng', string> = {
	gif: 'image/gif',
	webp: 'image/webp',
	apng: 'image/png',
};

/** Index of the frame showing at a time, by binary search. */
export function frameIndex(frames: readonly SourceTiming[], time: number): number {
	let low = 0;
	let high = frames.length - 1;
	while (low < high) {
		const middle = (low + high + 1) >> 1;
		if ((frames[middle]?.start ?? 0) <= time) low = middle;
		else high = middle - 1;
	}
	return low;
}

/**
 * Delays as browsers play them: 10 ms or less shows as 100 ms in any format, and a GIF's 10 ms
 * steps make that anything under 20 ms (gifski's output too, so the preview does the same). An
 * APNG or WebP keeps its finer delays: 17 ms stays 17 ms.
 */
export function effectiveDelay(milliseconds: number, format: 'gif' | 'webp' | 'apng'): number {
	const fastest = format === 'gif' ? 20 : 11;
	return (milliseconds < fastest ? 100 : milliseconds) / 1000;
}

/** Reads per-frame durations (ms) from an animated WebP's ANMF chunks without decoding pixels. */
function readWebpDelays(bytes: Uint8Array): number[] | null {
	if (bytes.length < 12) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57454250) return null;
	const delays: number[] = [];
	let offset = 12;
	while (offset + 8 <= bytes.length) {
		const id = view.getUint32(offset, false);
		const size = view.getUint32(offset + 4, true);
		const body = offset + 8;
		if (body + size > bytes.length) break;
		if (id === 0x414e4d46 && size >= 16) {
			const ms = (bytes[body + 12] ?? 0) | ((bytes[body + 13] ?? 0) << 8) | ((bytes[body + 14] ?? 0) << 16);
			delays.push(ms);
		}
		offset = body + size + (size & 1);
	}
	return delays.length > 0 ? delays : null;
}

/** Reads per-frame durations (ms) from an APNG's fcTL chunks without decoding pixels. */
function readApngDelays(bytes: Uint8Array): number[] | null {
	if (bytes.length < 8) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, false) !== 0x89504e47 || view.getUint32(4, false) !== 0x0d0a1a0a) return null;
	const delays: number[] = [];
	let offset = 8;
	while (offset + 12 <= bytes.length) {
		const size = view.getUint32(offset, false);
		const type = view.getUint32(offset + 4, false);
		const body = offset + 8;
		if (body + size + 4 > bytes.length) break;
		if (type === 0x6663544c && size >= 26) {
			const num = view.getUint16(body + 20, false);
			const den = view.getUint16(body + 22, false) || 100;
			delays.push((num / den) * 1000);
		}
		offset = body + size + 4;
	}
	return delays.length > 0 ? delays : null;
}

export function readContainerDelays(bytes: Uint8Array, kind: 'gif' | 'webp' | 'apng'): number[] | null {
	if (kind === 'gif') return readGifInfo(bytes)?.delays ?? null;
	if (kind === 'webp') return readWebpDelays(bytes);
	return readApngDelays(bytes);
}
