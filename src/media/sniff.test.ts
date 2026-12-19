import { describe, expect, it } from 'bun:test';
import { sniffBytes } from './sniff';

const enc = (text: string) => new TextEncoder().encode(text);

describe('sniffBytes', () => {
	it('recognises images and animated images', () => {
		expect(sniffBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ kind: 'image', format: 'jpeg' });
		expect(sniffBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({
			kind: 'image',
			format: 'png',
		});
		// PNG with acTL chunk before IDAT -> apng
		expect(
			sniffBytes(
				new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c]),
			),
		).toEqual({ kind: 'gif', format: 'apng' });
		expect(sniffBytes(enc('GIF89a'))).toEqual({ kind: 'gif', format: 'gif' });
		expect(sniffBytes(enc('RIFF\0\0\0\0WEBP'))).toEqual({ kind: 'image', format: 'webp' });
		const animWebp = new Uint8Array(24);
		animWebp.set(enc('RIFF\0\0\0\0WEBPVP8X'), 0);
		animWebp[20] = 0x02;
		expect(sniffBytes(animWebp)).toEqual({ kind: 'gif', format: 'webp' });
		expect(sniffBytes(new Uint8Array([0xff, 0x0a]))).toEqual({ kind: 'image', format: 'jxl' });
	});

	it('recognises video, audio and transport streams', () => {
		expect(sniffBytes(enc('\0\0\0\x18ftypisom'))).toEqual({ kind: 'video', format: 'mp4' });
		expect(sniffBytes(enc('\0\0\0\x18ftypqt  '))).toEqual({ kind: 'video', format: 'mov' });
		expect(sniffBytes(enc('\0\0\0\x18ftypM4A '))).toEqual({ kind: 'audio', format: 'm4a' });
		expect(sniffBytes(enc('\0\0\0\x18ftypavif'))).toEqual({ kind: 'image', format: 'avif' });
		expect(sniffBytes(enc('\0\0\0\x18ftypheic'))).toEqual({ kind: 'image', format: 'heic' });
		expect(sniffBytes(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...enc('matroska')]))).toEqual({
			kind: 'video',
			format: 'mkv',
		});
		expect(sniffBytes(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...enc('webm')]))).toEqual({
			kind: 'video',
			format: 'webm',
		});
		expect(sniffBytes(enc('fLaC'))).toEqual({ kind: 'audio', format: 'flac' });
		expect(sniffBytes(enc('ID3'))).toEqual({ kind: 'audio', format: 'mp3' });
		const ts = new Uint8Array(205);
		ts[0] = 0x47;
		ts[188] = 0x47;
		expect(sniffBytes(ts)).toEqual({ kind: 'video', format: 'ts' });
		const m2ts = new Uint8Array(197);
		m2ts[4] = 0x47;
		m2ts[196] = 0x47;
		expect(sniffBytes(m2ts)).toEqual({ kind: 'video', format: 'm2ts' });
	});

	it('recognises subtitles and returns null for unknown input', () => {
		expect(sniffBytes(enc('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi'))).toEqual({
			kind: 'subtitles',
			format: 'vtt',
		});
		expect(sniffBytes(enc('[Script Info]\nTitle: Test'))).toEqual({ kind: 'subtitles', format: 'ass' });
		expect(sniffBytes(enc('1\n00:00:01,000 --> 00:00:02,000\nHello'))).toEqual({
			kind: 'subtitles',
			format: 'srt',
		});
		expect(sniffBytes(new Uint8Array(0))).toBeNull();
	});
});
