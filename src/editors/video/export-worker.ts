/**
 * Main-thread bridge for running `convertVideo` and `copyTracks` off the main thread in the
 * unified Mediabunny worker. Falls back to inline execution when Web Workers are unavailable
 * (tests), when the destination has no chunked writer, or when painted overlays / burned
 * subtitles require DOM fonts, SVG stickers, or JASSUB.
 */
import type { StreamTargetChunk, Target } from 'mediabunny';
import type { Range } from '@/document/timemap';
import type { VideoExportRequest, VideoExportResponse } from '@/workers/video-export.worker';
import { type CopyJob, copyTracks } from './copy-tracks';
import { type ConvertJob, convertVideo, EncoderMissing } from './export';

export interface VideoSink {
	target: Target;
	writeChunk?: (chunk: StreamTargetChunk) => Promise<void>;
}

async function runInWorker<T>(
	request: Extract<VideoExportRequest, { type: 'convert' | 'copy' }>,
	writeChunk: (chunk: StreamTargetChunk) => Promise<void>,
	onProgress: (share: number) => void,
	signal: AbortSignal,
	extract: (response: Extract<VideoExportResponse, { type: 'done' }>) => T,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		if (signal.aborted) {
			reject(new DOMException('Stopped', 'AbortError'));
			return;
		}
		const worker = new Worker(new URL('../../workers/media.worker.ts', import.meta.url), {
			type: 'module',
			name: 'video-export',
		});
		let settled = false;
		const finish = (callback: () => void) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener('abort', onAbort);
			worker.terminate();
			callback();
		};
		const onAbort = () => {
			worker.postMessage({ type: 'abort' } satisfies VideoExportRequest);
			finish(() => {
				reject(new DOMException('Stopped', 'AbortError'));
			});
		};
		signal.addEventListener('abort', onAbort, { once: true });

		worker.addEventListener('message', (event: MessageEvent<VideoExportResponse>) => {
			const message = event.data;
			if (message.type === 'progress') {
				onProgress(message.share);
				return;
			}
			if (message.type === 'chunk') {
				void writeChunk(message.chunk).then(
					() => {
						if (!settled) worker.postMessage({ type: 'ack', id: message.id } satisfies VideoExportRequest);
					},
					(error: unknown) => {
						if (!settled) {
							worker.postMessage({
								type: 'ack',
								id: message.id,
								error: error instanceof Error ? error.message : String(error),
							} satisfies VideoExportRequest);
						}
					},
				);
				return;
			}
			if (message.type === 'done') {
				finish(() => {
					resolve(extract(message));
				});
				return;
			}
			finish(() => {
				if (message.aborted) reject(new DOMException('Stopped', 'AbortError'));
				else if (message.encoderMissing) reject(new EncoderMissing(message.encoderMissing));
				else reject(new Error(message.message));
			});
		});

		worker.addEventListener('error', (event) => {
			finish(() => {
				reject(new Error(event.message || 'Video export worker failed'));
			});
		});

		worker.postMessage(request);
	});
}

export async function convertVideoInWorker(
	job: ConvertJob,
	sink: VideoSink,
	onProgress: (share: number) => void,
	signal: AbortSignal,
): Promise<void> {
	const hasDomOverlays = job.doc.picture.overlays.some((overlay) => overlay.kind !== 'zone');
	if (typeof Worker === 'undefined' || !sink.writeChunk || hasDomOverlays || job.burn) {
		return convertVideo(job, sink.target, onProgress, signal);
	}
	return runInWorker({ type: 'convert', job }, sink.writeChunk, onProgress, signal, () => undefined);
}

export async function copyTracksInWorker(
	job: CopyJob,
	sink: VideoSink,
	onProgress: (share: number) => void,
	signal: AbortSignal,
): Promise<Range[] | null> {
	if (typeof Worker === 'undefined' || !sink.writeChunk) {
		return copyTracks(job, sink.target, onProgress, signal);
	}
	return runInWorker({ type: 'copy', job }, sink.writeChunk, onProgress, signal, (done) => done.ranges ?? null);
}
