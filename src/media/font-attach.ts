/**
 * Fonts carried inside a subtitle file or a video, so players draw the subtitles with them: the
 * `[Fonts]` section of an ASS script, the attachments of a Matroska file. Players read TrueType and
 * OpenType there; web fonts are turned into TrueType first.
 */

export interface FontAttachment {
	/** File name, with its extension: players tell fonts by it. */
	name: string;
	bytes: Uint8Array;
}

// ── WOFF to TrueType ──

const WOFF = 0x774f4646; // 'wOFF'

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream('deflate'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The TrueType (or OpenType) font inside a WOFF file: its tables, unpacked, behind a new table
 * directory. Null when the bytes aren't WOFF.
 */
export async function woffToSfnt(woff: Uint8Array): Promise<Uint8Array | null> {
	const view = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
	if (woff.byteLength < 44 || view.getUint32(0) !== WOFF) return null;
	const flavor = view.getUint32(4);
	const count = view.getUint16(12);
	const tables = await Promise.all(
		Array.from({ length: count }, async (_, index) => {
			const entry = 44 + index * 20;
			const offset = view.getUint32(entry + 4);
			const packed = view.getUint32(entry + 8);
			const length = view.getUint32(entry + 12);
			const stored = woff.subarray(offset, offset + packed);
			return {
				tag: view.getUint32(entry),
				checksum: view.getUint32(entry + 16),
				data: packed < length ? await inflate(stored) : stored,
			};
		}),
	);
	const padded = (length: number) => (length + 3) & ~3;
	const size = 12 + count * 16 + tables.reduce((sum, table) => sum + padded(table.data.byteLength), 0);
	const out = new Uint8Array(size);
	const write = new DataView(out.buffer);
	// Binary search fields of the table directory, as the format asks.
	const power = 2 ** Math.floor(Math.log2(count));
	write.setUint32(0, flavor);
	write.setUint16(4, count);
	write.setUint16(6, power * 16);
	write.setUint16(8, Math.log2(power));
	write.setUint16(10, count * 16 - power * 16);
	let at = 12 + count * 16;
	for (const [index, table] of tables.entries()) {
		const record = 12 + index * 16;
		write.setUint32(record, table.tag);
		write.setUint32(record + 4, table.checksum);
		write.setUint32(record + 8, at);
		write.setUint32(record + 12, table.data.byteLength);
		out.set(table.data, at);
		at += padded(table.data.byteLength);
	}
	return out;
}

// ── ASS ──

const asciiDecoder = new TextDecoder('ascii');

/** A font as the `[Fonts]` section of an ASS script stores it: its name, then its bytes in text. */
export function assFontEntry(font: FontAttachment): string {
	const { bytes } = font;
	const fullGroups = Math.floor(bytes.length / 3);
	const left = bytes.length - fullGroups * 3;
	const chars = fullGroups * 4 + (left > 0 ? left + 1 : 0);
	const lines = chars > 0 ? Math.ceil(chars / 80) : 0;
	const out = new Uint8Array(chars + Math.max(0, lines - 1));
	let write = 0;
	let col = 0;
	const push = (code: number) => {
		if (col === 80) {
			out[write++] = 10;
			col = 0;
		}
		out[write++] = code;
		col += 1;
	};
	let index = 0;
	for (; index + 3 <= bytes.length; index += 3) {
		const value = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
		push((value >> 18) + 33);
		push(((value >> 12) & 63) + 33);
		push(((value >> 6) & 63) + 33);
		push((value & 63) + 33);
	}
	// One or two bytes left are written as two or three characters.
	if (left > 0) {
		const value = ((bytes[index] ?? 0) << 16) | (left > 1 ? (bytes[index + 1] ?? 0) << 8 : 0);
		push((value >> 18) + 33);
		push(((value >> 12) & 63) + 33);
		if (left > 1) push(((value >> 6) & 63) + 33);
	}
	const body = asciiDecoder.decode(out.subarray(0, write));
	return body ? `fontname: ${font.name}\n${body}` : `fontname: ${font.name}`;
}

/** `script` with `fonts` in its `[Fonts]` section, made before the events when it has none. */
export function withAssFonts(script: string, fonts: readonly FontAttachment[]): string {
	const present = new Set([...script.matchAll(/^fontname:\s*(.+?)\s*$/gim)].map((match) => match[1]?.toLowerCase()));
	const entries = fonts.filter((font) => !present.has(font.name.toLowerCase())).map(assFontEntry);
	if (entries.length === 0) return script;
	const newline = script.includes('\r\n') ? '\r\n' : '\n';
	const block = entries.join('\n').replaceAll('\n', newline) + newline;
	const section = /^\[Fonts\][^\S\r\n]*\r?\n/im.exec(script);
	if (section) {
		const at = section.index + section[0].length;
		return script.slice(0, at) + block + script.slice(at);
	}
	const events = /^\[Events\]/im.exec(script);
	const at = events ? events.index : script.length;
	return `${script.slice(0, at)}[Fonts]${newline}${block}${newline}${script.slice(at)}`;
}

// ── Matroska ──

/** MIME type of an attached font file, from its extension. */
export function fontMediaType(name: string): string {
	const extension = name.toLowerCase().split('.').pop();
	if (extension === 'otf') return 'font/otf';
	if (extension === 'ttc') return 'font/collection';
	return 'font/ttf';
}
