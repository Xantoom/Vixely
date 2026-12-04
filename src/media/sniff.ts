import type { MediaKind } from '@/editors/registry';

export interface Sniffed {
	kind: MediaKind;
	format: string;
}

const utf8 = new TextDecoder('utf-8');

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
	if (bytes.length < prefix.length) return false;
	for (let i = 0; i < prefix.length; i++) {
		if (bytes[i] !== prefix[i]) return false;
	}
	return true;
}

function asciiAt(bytes: Uint8Array, start: number, text: string): boolean {
	if (start + text.length > bytes.length) return false;
	for (let i = 0; i < text.length; i++) {
		if (bytes[start + i] !== text.charCodeAt(i)) return false;
	}
	return true;
}

function containsBytes(haystack: Uint8Array, limit: number, needle: readonly number[]): boolean {
	const end = Math.min(haystack.length, limit) - needle.length;
	outer: for (let i = 0; i <= end; i++) {
		for (let j = 0; j < needle.length; j++) {
			if (haystack[i + j] !== needle[j]) continue outer;
		}
		return true;
	}
	return false;
}

const WEBM = [0x77, 0x65, 0x62, 0x6d]; // "webm"
const OPUS_HEAD = [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]; // "OpusHead"
const THEORA = [0x80, 0x74, 0x68, 0x65, 0x6f, 0x72, 0x61]; // "\x80theora"

/** An APNG declares an `acTL` chunk before its first `IDAT`. */
function pngIsAnimated(bytes: Uint8Array): boolean {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let pos = 8;
	while (bytes.length - pos >= 8) {
		const len = view.getUint32(pos, false);
		if (asciiAt(bytes, pos + 4, 'acTL')) return true;
		if (asciiAt(bytes, pos + 4, 'IDAT')) return false;
		const next = pos + 12 + len;
		if (next <= pos || next > bytes.length) return false;
		pos = next;
	}
	return false;
}

/** Extended WebP files (`VP8X`) carry an animation flag in their first flags byte. */
function webpIsAnimated(bytes: Uint8Array): boolean {
	return bytes.length > 20 && asciiAt(bytes, 12, 'VP8X') && ((bytes[20] ?? 0) & 0x02) !== 0;
}

function sniffIsoBmff(bytes: Uint8Array): Sniffed {
	const brand = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
	if (brand === 'avif' || brand === 'avis') return { kind: 'image', format: 'avif' };
	if (
		brand === 'heic' ||
		brand === 'heix' ||
		brand === 'heim' ||
		brand === 'heis' ||
		brand === 'hevc' ||
		brand === 'mif1' ||
		brand === 'msf1'
	) {
		return { kind: 'image', format: 'heic' };
	}
	if (brand === 'M4A ' || brand === 'M4B ' || brand === 'M4P ') return { kind: 'audio', format: 'm4a' };
	if (brand === 'qt  ') return { kind: 'video', format: 'mov' };
	return { kind: 'video', format: 'mp4' };
}

function isSrtTime(value: string): boolean {
	if (value.length !== 12) return false;
	for (let i = 0; i < 12; i++) {
		const code = value.charCodeAt(i);
		if (i === 2 || i === 5) {
			if (code !== 0x3a) return false; // ':'
		} else if (i === 8) {
			if (code !== 0x2c && code !== 0x2e) return false; // ',' or '.'
		} else if (code < 0x30 || code > 0x39) {
			return false;
		}
	}
	return true;
}

function isSrtTiming(line: string): boolean {
	const arrow = line.indexOf('-->');
	if (arrow === -1) return false;
	const start = line.slice(0, arrow).trim();
	const end =
		line
			.slice(arrow + 3)
			.trim()
			.split(/\s+/, 1)[0] ?? '';
	return isSrtTime(start) && isSrtTime(end);
}

function sniffTextSubtitles(bytes: Uint8Array): Sniffed | null {
	const text = utf8
		.decode(bytes)
		.replace(/^\uFEFF/, '')
		.trimStart();
	if (text.startsWith('WEBVTT')) return { kind: 'subtitles', format: 'vtt' };
	if (text.includes('[Script Info]')) return { kind: 'subtitles', format: 'ass' };
	let first: string | null = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		if (first === null) {
			first = line;
		} else {
			if (/^\d+$/.test(first) && isSrtTiming(line)) return { kind: 'subtitles', format: 'srt' };
			return null;
		}
	}
	return null;
}

/** Identifies media type and container format from the first bytes of a file (zero WASM load). */
export function sniffBytes(bytes: Uint8Array): Sniffed | null {
	if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
		return pngIsAnimated(bytes) ? { kind: 'gif', format: 'apng' } : { kind: 'image', format: 'png' };
	}
	if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: 'image', format: 'jpeg' };
	if (asciiAt(bytes, 0, 'GIF87a') || asciiAt(bytes, 0, 'GIF89a')) return { kind: 'gif', format: 'gif' };
	if (bytes.length >= 12 && asciiAt(bytes, 0, 'RIFF')) {
		if (asciiAt(bytes, 8, 'WEBP')) {
			return webpIsAnimated(bytes) ? { kind: 'gif', format: 'webp' } : { kind: 'image', format: 'webp' };
		}
		if (asciiAt(bytes, 8, 'WAVE')) return { kind: 'audio', format: 'wav' };
		if (asciiAt(bytes, 8, 'AVI ')) return { kind: 'video', format: 'avi' };
	}
	if (bytes.length >= 12 && asciiAt(bytes, 4, 'ftyp')) return sniffIsoBmff(bytes);
	if (
		startsWith(bytes, [0xff, 0x0a]) ||
		startsWith(bytes, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])
	) {
		return { kind: 'image', format: 'jxl' };
	}
	if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
		return containsBytes(bytes, 64, WEBM) ? { kind: 'video', format: 'webm' } : { kind: 'video', format: 'mkv' };
	}
	if (asciiAt(bytes, 0, 'OggS')) {
		if (containsBytes(bytes, bytes.length, OPUS_HEAD)) return { kind: 'audio', format: 'opus' };
		if (containsBytes(bytes, bytes.length, THEORA)) return { kind: 'video', format: 'ogv' };
		return { kind: 'audio', format: 'ogg' };
	}
	if (asciiAt(bytes, 0, 'fLaC')) return { kind: 'audio', format: 'flac' };
	if (asciiAt(bytes, 0, 'ID3')) return { kind: 'audio', format: 'mp3' };
	if (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) {
		return ((bytes[1] ?? 0) & 0x06) === 0 ? { kind: 'audio', format: 'aac' } : { kind: 'audio', format: 'mp3' };
	}
	if (bytes.length > 204 && bytes[0] === 0x47 && (bytes[188] === 0x47 || bytes[204] === 0x47)) {
		return { kind: 'video', format: 'ts' };
	}
	if (bytes.length > 196 && bytes[4] === 0x47 && bytes[196] === 0x47) return { kind: 'video', format: 'm2ts' };
	if (bytes.length >= 12 && asciiAt(bytes, 0, 'FORM') && (asciiAt(bytes, 8, 'AIFF') || asciiAt(bytes, 8, 'AIFC'))) {
		return { kind: 'audio', format: 'aiff' };
	}
	if (asciiAt(bytes, 0, 'FLV')) return { kind: 'video', format: 'flv' };
	if (startsWith(bytes, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) return { kind: 'video', format: 'wmv' };
	if (startsWith(bytes, [0x00, 0x00, 0x01, 0xba])) return { kind: 'video', format: 'mpeg' };
	if (asciiAt(bytes, 0, 'BM') && bytes.length >= 14) return { kind: 'image', format: 'bmp' };
	if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) {
		return { kind: 'image', format: 'tiff' };
	}
	if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return { kind: 'image', format: 'ico' };
	if (asciiAt(bytes, 0, 'PG') && bytes.length >= 13) return { kind: 'subtitles', format: 'pgs' };
	return sniffTextSubtitles(bytes);
}
