/**
 * Runs audio encoding off the main thread: decoding, `vixely-audio` SIMD DSP (denoise,
 * compressor, equalizer, WSOLA speed/pitch, TPDF dither), and Mediabunny encoding. Output chunks
 * are transferred back to the main thread with per-chunk acknowledgement for bounded memory.
 */
import { StreamTarget, type StreamTargetChunk } from 'mediabunny';
import type { AudioDoc } from '@/editors/audio/document';
import { encodeAudioInline } from '@/editors/audio/encode';
import type { AudioExportSettings, SourceFormat } from '@/editors/audio/formats';
import type { SaveTarget } from '@/media/save-target';

export type AudioExportRequest =
	| {
			type: 'start';
			file: File;
			track: number | null;
			doc: AudioDoc;
			settings: AudioExportSettings;
			source: SourceFormat;
	  }
	| { type: 'ack'; id: number; error?: string }
	| { type: 'abort' };

export type AudioExportResponse =
	| { type: 'chunk'; id: number; chunk: StreamTargetChunk }
	| { type: 'progress'; fraction: number }
	| { type: 'done' }
	| { type: 'error'; message: string; aborted?: boolean };

const CHUNK_SIZE = 4 * 1024 * 1024;

let controller: AbortController | null = null;
const pendingAcks = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
let nextChunkId = 1;

function post(message: AudioExportResponse, transfer: Transferable[] = []) {
	self.postMessage(message, { transfer });
}

async function sendChunk(chunk: StreamTargetChunk): Promise<void> {
	const id = nextChunkId++;
	return new Promise<void>((resolve, reject) => {
		pendingAcks.set(id, { resolve, reject });
		post({ type: 'chunk', id, chunk }, [chunk.data.buffer]);
	});
}

function onMessage(event: MessageEvent<AudioExportRequest>) {
	const message = event.data;
	if (message.type === 'ack') {
		const waiting = pendingAcks.get(message.id);
		if (!waiting) return;
		pendingAcks.delete(message.id);
		if (message.error) waiting.reject(new Error(message.error));
		else waiting.resolve();
		return;
	}
	if (message.type === 'abort') {
		controller?.abort();
		for (const waiting of pendingAcks.values()) waiting.reject(new DOMException('Stopped', 'AbortError'));
		pendingAcks.clear();
		return;
	}

	controller = new AbortController();
	const writable = new WritableStream<StreamTargetChunk>({ write: async (chunk) => sendChunk(chunk) });
	const target = new StreamTarget(writable, { chunked: true, chunkSize: CHUNK_SIZE });
	const save: SaveTarget = {
		target,
		append: async () => Promise.resolve(),
		commit: async () => Promise.resolve(),
		discard: async () => Promise.resolve(),
	};

	void encodeAudioInline({
		file: message.file,
		track: message.track,
		doc: message.doc,
		settings: message.settings,
		source: message.source,
		save,
		signal: controller.signal,
		onProgress: (fraction) => {
			post({ type: 'progress', fraction });
		},
	}).then(
		() => {
			post({ type: 'done' });
		},
		(error: unknown) => {
			const aborted = error instanceof DOMException && error.name === 'AbortError';
			post({ type: 'error', message: error instanceof Error ? error.message : String(error), aborted });
		},
	);
}

export function attachAudioExportWorker() {
	self.addEventListener('message', onMessage);
}
