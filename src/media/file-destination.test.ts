import { describe, expect, it } from 'bun:test';
import { unzipSync } from 'fflate';
import { createStreamingZip } from './file-destination';

describe('createStreamingZip', () => {
	it('streams stored entries that unzip identically', async () => {
		const chunks: Uint8Array[] = [];
		const zip = createStreamingZip(async (chunk) => {
			chunks.push(chunk);
			return Promise.resolve();
		});
		const first = new Uint8Array([1, 2, 3, 4, 5]);
		const second = new TextEncoder().encode('hello vixely');
		await zip.add('a.bin', first);
		await zip.add('b.txt', second);
		await zip.finish();

		const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
		const archive = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			archive.set(chunk, offset);
			offset += chunk.byteLength;
		}
		const files = unzipSync(archive);
		expect(files['a.bin']).toEqual(first);
		expect(files['b.txt']).toEqual(second);
	});
});
