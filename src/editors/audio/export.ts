import { ALL_FORMATS, BlobSource, EncodedAudioPacketSource, EncodedPacketSink, Input, Output } from 'mediabunny';
import { totalLength } from '@/document/timemap';
import { findAudioTrack } from '@/media/audio-tracks';
import type { AudioExportRequest, AudioExportResponse } from '@/workers/audio-export.worker';
import { keptRanges } from './document';
import { copyBlocker, copyTarget, type ExportAudioOptions, outputTags } from './formats';

export {
	AUDIO_FORMAT_ORDER,
	AUDIO_FORMATS,
	type AudioExportSettings,
	type AudioFormat,
	type AudioFormatInfo,
	canExport,
	copyBlocker,
	type ExportAudioOptions,
	outputChannels,
	outputRate,
	outputType,
	readSourceFormat,
	type SourceFormat,
	settingsFromSource,
} from './formats';

/** Exports the audio as edited, copying the original encoding when the settings allow it. */
export async function exportAudio(options: ExportAudioOptions) {
	const { doc, settings, source } = options;
	if (settings.mode === 'copy' && copyBlocker(doc, source) === null) {
		await copyAudio(options);
		return;
	}
	await encodeAudio(options);
}

/**
 * Keeps the original encoding: the audio packets of the kept ranges are copied into a new file,
 * with no decoding and no loss. Cuts fall on packet edges (about 20 ms for MP3, AAC and Opus); a
 * packet belongs to a range when its middle does.
 */
async function copyAudio({
	file,
	track: trackId,
	doc,
	settings,
	source,
	save,
	signal,
	onProgress,
}: ExportAudioOptions) {
	const codec = source.codec;
	const target = codec ? copyTarget(codec) : null;
	if (!codec || !target) throw new Error('This audio cannot be copied as it is.');
	const ranges = keptRanges(doc);
	const total = totalLength(ranges);
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const output = new Output({ format: target.create(), target: save.target });
	try {
		const track = await findAudioTrack(input, trackId);
		if (!track) throw new Error('The file has no audio track.');
		const packets = new EncodedAudioPacketSource(codec);
		output.addAudioTrack(packets);
		output.setMetadataTags(await outputTags(input, settings));
		await output.start();
		const decoderConfig = (await track.getDecoderConfig()) ?? undefined;
		const sink = new EncodedPacketSink(track);
		const firstPacket = await sink.getFirstPacket();
		let written = 0;
		// An untouched start keeps its original timestamps, encoder delay included.
		let outputTime = firstPacket && (ranges[0]?.start ?? 0) <= 0 ? Math.min(0, firstPacket.timestamp) : 0;
		const startTime = outputTime;
		for (const range of ranges) {
			const start = (await sink.getPacket(range.start)) ?? firstPacket;
			if (!start) continue;
			// Ranges are copied in order, each after the previous one.
			for await (const packet of sink.packets(start)) {
				if (signal.aborted) throw new DOMException('The export was stopped.', 'AbortError');
				const middle = packet.timestamp + packet.duration / 2;
				if (middle >= range.end) break;
				if (middle < range.start) continue;
				const copy = packet.clone({ timestamp: outputTime });
				await packets.add(copy, written === 0 ? { decoderConfig } : undefined);
				written += 1;
				outputTime += packet.duration;
				onProgress(Math.min(1, (outputTime - startTime) / total));
			}
		}
		await output.finalize();
		await save.commit();
	} catch (error) {
		await output.cancel().catch(() => undefined);
		await save.discard().catch(() => undefined);
		throw error;
	} finally {
		input.dispose();
	}
}

/**
 * Encodes audio off the main thread in the unified Mediabunny worker, keeping the UI responsive at
 * 120 fps while streaming encoded chunks straight to `save.writeChunk`.
 */
async function encodeAudio(options: ExportAudioOptions): Promise<void> {
	const { save, signal, onProgress } = options;
	const writeChunk = save.writeChunk;
	if (typeof Worker === 'undefined' || !writeChunk) {
		throw new Error('Audio encoding requires Web Worker support.');
	}
	const worker = new Worker(new URL('../../workers/media.worker.ts', import.meta.url), {
		type: 'module',
		name: 'audio-export',
	});
	const post = (message: AudioExportRequest) => {
		worker.postMessage(message);
	};
	return new Promise<void>((resolve, reject) => {
		let settled = false;
		let writing: Promise<void> = Promise.resolve();
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener('abort', onAbort);
			worker.terminate();
			fn();
		};
		const onAbort = () => {
			post({ type: 'abort' });
			void writing
				.catch(() => undefined)
				.then(async () => save.discard())
				.catch(() => undefined)
				.finally(() => {
					finish(() => {
						reject(new DOMException('The export was stopped.', 'AbortError'));
					});
				});
		};
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener('abort', onAbort, { once: true });
		worker.onmessage = (event: MessageEvent<AudioExportResponse>) => {
			const message = event.data;
			if (message.type === 'progress') {
				onProgress(message.fraction);
			} else if (message.type === 'chunk') {
				writing = writing.then(async () => {
					if (settled) return;
					try {
						await writeChunk(message.chunk);
						if (!settled) post({ type: 'ack', id: message.id });
					} catch (error: unknown) {
						if (!settled)
							post({
								type: 'ack',
								id: message.id,
								error: error instanceof Error ? error.message : String(error),
							});
					}
				});
			} else if (message.type === 'done') {
				void writing
					.then(async () => save.commit())
					.then(
						() => {
							finish(resolve);
						},
						(error: unknown) => {
							void save
								.discard()
								.catch(() => undefined)
								.finally(() => {
									finish(() => {
										reject(error instanceof Error ? error : new Error(String(error)));
									});
								});
						},
					);
			} else {
				void save
					.discard()
					.catch(() => undefined)
					.finally(() => {
						finish(() => {
							reject(
								message.aborted
									? new DOMException('The export was stopped.', 'AbortError')
									: new Error(message.message),
							);
						});
					});
			}
		};
		worker.onerror = (event) => {
			void save
				.discard()
				.catch(() => undefined)
				.finally(() => {
					finish(() => {
						reject(new Error(event.message || 'Audio export worker failed.'));
					});
				});
		};
		post({
			type: 'start',
			file: options.file,
			track: options.track,
			doc: options.doc,
			settings: options.settings,
			source: options.source,
		});
	});
}
