/**
 * AIFF files turned into WAV as they are opened: the Mac's WAV is the same PCM stored big-endian,
 * so its sound data is byte-swapped in chunks into OPFS private storage on disk (O(1) RAM even
 * for multi-gigabyte files) with its ID3 tags and cover preserved. Apple Lossless (ALAC) streams
 * directly through Mediabunny via `src/media/alac.ts` without needing conversion.
 */
import { loadAudio } from '@/wasm/audio';
import type { AiffResponse } from '@/workers/aiff.worker';
import { openScratchFile } from './save-target';

const converted = new WeakMap<File, Promise<File>>();

async function aiffToWavInWorker(file: File): Promise<File> {
	if (typeof Worker === 'undefined') return aiffToWavInline(file);
	return new Promise<File>((resolve, reject) => {
		const worker = new Worker(new URL('../workers/aiff.worker.ts', import.meta.url), { type: 'module' });
		const finish = (callback: () => void) => {
			worker.terminate();
			callback();
		};
		worker.addEventListener('message', (event: MessageEvent<AiffResponse>) => {
			const response = event.data;
			finish(() => {
				if (response.ok) resolve(response.file);
				else reject(new Error(response.message));
			});
		});
		worker.addEventListener('error', (event) => {
			finish(() => {
				reject(new Error(event.message || 'AIFF worker failed'));
			});
		});
		worker.postMessage(file);
	});
}

/** The file as the editors can read it: itself, or a disk-backed WAV for AIFF. */
export async function readableFile(file: File, format: string): Promise<File> {
	if (format !== 'aiff') return file;
	let pending = converted.get(file);
	if (!pending) {
		pending = aiffToWavInWorker(file).catch((error: unknown) => {
			converted.delete(file);
			throw error;
		});
		converted.set(file, pending);
	}
	return pending;
}

async function bytes(file: Blob, start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

function ascii(data: Uint8Array, at: number): string {
	return String.fromCharCode(...data.subarray(at, at + 4));
}

/**
 * AIFF: its sound data, byte-swapped a piece at a time, streamed into an OPFS scratch WAV file
 * so memory stays flat. Its ID3 tags (title, artist, cover) go along as the WAV's own.
 */
export async function aiffToWavInline(file: File): Promise<File> {
	const compressed = ascii(await bytes(file, 8, 12), 0) === 'AIFC';
	let comm: Uint8Array | null = null;
	let sound: { start: number; length: number } | null = null;
	let tags: Blob | null = null;
	for (let at = 12; at + 8 <= file.size;) {
		// Sequential on purpose: each chunk says where the next starts. A file has only a few.
		const head = await bytes(file, at, at + 8);
		const size = new DataView(head.buffer).getUint32(4);
		const body = at + 8;
		const id = ascii(head, 0);
		if (id === 'COMM') {
			if (size > 4096) throw new Error('AIFF: COMM chunk too large');
			comm = await bytes(file, body, body + size);
		} else if (id === 'SSND') {
			const offset = new DataView((await bytes(file, body, body + 4)).buffer).getUint32(0);
			const start = body + 8 + offset;
			const length = Math.max(0, Math.min(size - 8 - offset, file.size - start));
			sound = { start, length };
		} else if (id === 'ID3 ' || id === 'id3 ') {
			tags = file.slice(body, body + size);
		}
		at = body + size + (size % 2);
	}
	if (!comm || !sound) throw new Error('AIFF: no sound');
	const audio = await loadAudio();
	const trailing = tags ? 8 + tags.size + (tags.size % 2) : 0;
	const converter = new audio.AiffWav(comm, compressed, sound.length, trailing);
	const scratch = await openScratchFile(file.name, 'audio/wav');
	try {
		const length = converter.data_length();
		await scratch.append(converter.header());
		const piece = converter.sample_bytes() << 20;
		for (let at = 0; at < length; at += piece) {
			const data = await bytes(file, sound.start + at, sound.start + Math.min(length, at + piece));
			converter.convert(data);
			await scratch.append(data);
		}
		if (length % 2) await scratch.append(new Uint8Array(1));
		if (tags) {
			const head = new Uint8Array(8);
			for (let k = 0; k < 4; k++) head[k] = 'ID3 '.charCodeAt(k);
			new DataView(head.buffer).setUint32(4, tags.size, true);
			await scratch.append(head);
			await scratch.append(new Uint8Array(await tags.arrayBuffer()));
			if (tags.size % 2) await scratch.append(new Uint8Array(1));
		}
		const wav = await scratch.file();
		return new File([wav], file.name, { type: 'audio/wav', lastModified: file.lastModified });
	} catch (error) {
		await scratch.remove();
		throw error;
	} finally {
		converter.free();
	}
}
