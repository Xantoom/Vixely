/**
 * Runs video transcoding (`convertVideo`) and stream-copying (`copyTracks`) off the main thread
 * inside the unified Mediabunny worker. Output chunks are transferred back to the main thread
 * with per-chunk acknowledgement so memory stays bounded.
 */
import { StreamTarget, type StreamTargetChunk } from 'mediabunny';
import type { Range } from '@/document/timemap';
import { type CopyJob, copyTracks } from '@/editors/video/copy-tracks';
import { type ConvertJob, convertVideoCore, EncoderMissing } from '@/editors/video/export';

export type VideoExportRequest =
	| { type: 'convert'; job: ConvertJob }
	| { type: 'copy'; job: CopyJob }
	| { type: 'ack'; id: number; error?: string }
	| { type: 'abort' };

export type VideoExportResponse =
	| { type: 'chunk'; id: number; chunk: StreamTargetChunk }
	| { type: 'progress'; share: number }
	| { type: 'done'; ranges?: Range[] | null }
	| { type: 'error'; message: string; aborted?: boolean; encoderMissing?: 'video' | 'audio' };

const CHUNK_SIZE = 4 * 1024 * 1024;

let controller: AbortController | null = null;
const pendingAcks = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
let nextChunkId = 1;

function post(message: VideoExportResponse, transfer: Transferable[] = []) {
	self.postMessage(message, { transfer });
}

async function sendChunk(chunk: StreamTargetChunk): Promise<void> {
	const id = nextChunkId++;
	return new Promise<void>((resolve, reject) => {
		pendingAcks.set(id, { resolve, reject });
		post({ type: 'chunk', id, chunk }, [chunk.data.buffer]);
	});
}

function onMessage(event: MessageEvent<VideoExportRequest>) {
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
	const onProgress = (share: number) => {
		post({ type: 'progress', share });
	};

	const work: Promise<Range[] | null | undefined> =
		message.type === 'convert'
			? convertVideoCore(message.job, target, onProgress, controller.signal).then(() => undefined)
			: copyTracks(message.job, target, onProgress, controller.signal);

	void work.then(
		(ranges) => {
			post({ type: 'done', ranges });
		},
		(error: unknown) => {
			const aborted = error instanceof DOMException && error.name === 'AbortError';
			const encoderMissing = error instanceof EncoderMissing ? error.kind : undefined;
			post({
				type: 'error',
				message: error instanceof Error ? error.message : String(error),
				aborted,
				encoderMissing,
			});
		},
	);
}

export function attachVideoExportWorker() {
	self.addEventListener('message', onMessage);
}
