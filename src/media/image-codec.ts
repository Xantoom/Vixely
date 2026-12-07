import { createRpcWorker } from '@/workers/client';

/**
 * Client for the image codec worker: jpegli, PNG (lossless or palette), WebP, AVIF and JPEG XL
 * encoding, and decoding of formats browsers can't read. The worker and its WebAssembly modules
 * load on first use only and are terminated when idle so WASM linear memory is reclaimed.
 */

interface EncodeBase {
	id: number;
	op: 'encode';
	rgba: Uint8Array;
	width: number;
	height: number;
	/** 1 to 100. */
	quality: number;
	/** EXIF to embed, as a TIFF structure. Empty for none. */
	exif: Uint8Array;
}

export type EncodeRequest =
	| (EncodeBase & { format: 'jpeg' })
	| (EncodeBase & { format: 'png'; lossless: boolean })
	| (EncodeBase & { format: 'webp' })
	| (EncodeBase & { format: 'avif'; speed: number })
	| (EncodeBase & { format: 'jxl'; effort: number })
	| (EncodeBase & { format: 'bmp' })
	| (EncodeBase & { format: 'tiff' });

export type CodecRequest =
	| EncodeRequest
	| { id: number; op: 'decode'; bytes: Uint8Array; format: string }
	| { id: number; op: 'decode-heic'; bytes: Uint8Array };

export type CodecResponse =
	| { id: number; ok: true; bytes: Uint8Array; width?: number; height?: number }
	| { id: number; ok: false; error: string };

const call = createRpcWorker<CodecRequest, Extract<CodecResponse, { ok: true }>>(
	() => new Worker(new URL('../workers/image-codec.worker.ts', import.meta.url), { type: 'module' }),
);

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** Encodes straight RGBA pixels. The pixel buffer is handed over to the worker. */
export async function encodeImage(request: WithoutId<EncodeRequest>): Promise<Uint8Array> {
	const response = await call(request, [request.rgba.buffer]);
	return response.bytes;
}

/**
 * Decodes an image the browser can't read into straight RGBA pixels: TIFF, BMP, ICO and JPEG XL
 * with vixely-image / vixely-jxl, HEIC and HEIF (iPhone photos) with libheif.
 */
export async function decodeImage(bytes: Uint8Array, format: string): Promise<ImageData> {
	const request =
		format === 'heic' ? ({ op: 'decode-heic', bytes } as const) : ({ op: 'decode', bytes, format } as const);
	const response = await call(request, [bytes.buffer]);
	const { width = 0, height = 0 } = response;
	const pixels =
		response.bytes.buffer instanceof ArrayBuffer
			? new Uint8ClampedArray(response.bytes.buffer, response.bytes.byteOffset, response.bytes.byteLength)
			: new Uint8ClampedArray(response.bytes);
	return new ImageData(pixels, width, height);
}
