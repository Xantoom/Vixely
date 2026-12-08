/**
 * Off-main-thread video playback & scrubbing worker (role `'video-play'` in `media.worker.ts`).
 * Demuxes the container, runs WebCodecs (or ProRes WASM) decoding with hardware-to-software
 * fallback and keyframe-first scrubbing, and transfers zero-copy `VideoFrame` handles to the main
 * thread with tight credit-based backpressure (at most 3 GPU frames in flight).
 */
import {
	ALL_FORMATS,
	BlobSource,
	EncodedPacketSink,
	Input,
	type InputVideoTrack,
	type Rotation,
	type VideoSample,
	VideoSampleSink,
} from 'mediabunny';
import { canDecode } from '@/media/decoders';

export type VideoPlayRequest =
	| { type: 'open'; file: File }
	| { type: 'still'; time: number; fast: boolean }
	| { type: 'play'; run: number; from: number }
	| { type: 'ack'; run: number }
	| { type: 'stop' };

export interface TransferredFrame {
	frame: VideoFrame;
	width: number;
	height: number;
	rotation: Rotation;
	timestamp: number;
	duration: number;
}

export type VideoPlayResponse =
	| { type: 'opened'; video: { width: number; height: number } | null; firstPicture: number }
	| ({ type: 'still' } & TransferredFrame)
	| ({ type: 'frame'; run: number } & TransferredFrame)
	| { type: 'end'; run: number };

/** Keep at most 3 decoded GPU VideoFrames queued ahead of display (safe even at 4K). */
const MAX_IN_FLIGHT = 3;

function toTransferred(sample: VideoSample): TransferredFrame {
	const frame = sample.toVideoFrame();
	return {
		frame,
		width: sample.squarePixelWidth,
		height: sample.squarePixelHeight,
		rotation: sample.rotation,
		timestamp: sample.timestamp,
		duration: sample.duration,
	};
}

export function attachVideoPlayWorker() {
	let input: Input | null = null;
	let track: InputVideoTrack | null = null;
	let sink: VideoSampleSink | null = null;
	let packets: EncodedPacketSink | null = null;
	let software = false;
	let firstPicture = 0;

	let activeRun = 0;
	let inFlight = 0;
	let wake: (() => void) | null = null;

	let stillRequest: { time: number; fast: boolean } | null = null;
	let stillBusy = false;
	let lastKeyTimestamp: number | null = null;
	let ready: Promise<void> = Promise.resolve();

	const post = (message: VideoPlayResponse, transfer: Transferable[] = []) => {
		self.postMessage(message, { transfer });
	};

	const notifyRoom = () => {
		wake?.();
		wake = null;
	};

	const waitRoom = async (run: number) => {
		while (inFlight >= MAX_IN_FLIGHT && run === activeRun) {
			await new Promise<void>((resolve) => {
				wake = resolve;
			});
		}
	};

	const fallBack = (error: unknown): boolean => {
		console.error('[player-worker] decoding failed', software ? '(software)' : '(default decoder)', error);
		if (software || !track) return false;
		software = true;
		sink = new VideoSampleSink(track, { hardwareAcceleration: 'prefer-software' });
		return true;
	};

	async function open(file: File) {
		input?.dispose();
		input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
		track = null;
		sink = null;
		packets = null;
		software = false;
		firstPicture = 0;
		lastKeyTimestamp = null;
		try {
			const video = await input.getPrimaryVideoTrack();
			if (video && (await canDecode(video))) {
				track = video;
				sink = new VideoSampleSink(video);
				packets = new EncodedPacketSink(video);
				const [width, height, first] = await Promise.all([
					video.getDisplayWidth(),
					video.getDisplayHeight(),
					video.getFirstTimestamp(),
				]);
				firstPicture = Math.max(0, first);
				post({ type: 'opened', video: { width, height }, firstPicture });
				return;
			}
		} catch {
			// Unreadable or undecodable video track.
		}
		post({ type: 'opened', video: null, firstPicture: 0 });
	}

	function pumpStill() {
		if (stillBusy) return;
		stillBusy = true;
		void (async () => {
			try {
				await ready;
				while (stillRequest !== null) {
					const { time, fast } = stillRequest;
					const at = Math.max(time, firstPicture);
					stillRequest = null;
					try {
						let decodeAt = at;
						if (fast && packets) {
							const key = await packets.getKeyPacket(at, { metadataOnly: true }).catch(() => null);
							if (key) {
								if (lastKeyTimestamp === key.timestamp) continue;
								decodeAt = key.timestamp;
								lastKeyTimestamp = key.timestamp;
							}
						} else {
							lastKeyTimestamp = null;
						}
						const sample = await sink?.getSample(decodeAt);
						if (sample) {
							try {
								const payload = toTransferred(sample);
								post({ type: 'still', ...payload }, [payload.frame]);
							} finally {
								sample.close();
							}
						}
					} catch (error) {
						lastKeyTimestamp = null;
						if (fallBack(error)) stillRequest ??= { time: at, fast };
					}
				}
			} finally {
				stillBusy = false;
			}
		})();
	}

	async function pumpPlay(run: number, from: number) {
		await ready;
		if (run !== activeRun || !sink) return;
		const samples = sink.samples(Math.max(from, firstPicture));
		let next: VideoSample | null = null;
		let lastTime = from;
		try {
			while (run === activeRun && (next = (await samples.next()).value ?? null)) {
				lastTime = next.timestamp;
				await waitRoom(run);
				if (run !== activeRun) break;
				const payload = toTransferred(next);
				next.close();
				next = null;
				inFlight += 1;
				post({ type: 'frame', run, ...payload }, [payload.frame]);
			}
			if (run === activeRun) post({ type: 'end', run });
		} catch (error) {
			if (fallBack(error) && run === activeRun) {
				void pumpPlay(run, lastTime);
			}
		} finally {
			next?.close();
			await samples.return().catch(() => undefined);
		}
	}

	self.addEventListener('message', (event: MessageEvent<VideoPlayRequest>) => {
		const message = event.data;
		if (message.type === 'open') {
			ready = open(message.file);
		} else if (message.type === 'still') {
			stillRequest = { time: message.time, fast: message.fast };
			pumpStill();
		} else if (message.type === 'play') {
			activeRun = message.run;
			inFlight = 0;
			lastKeyTimestamp = null;
			notifyRoom();
			void pumpPlay(message.run, message.from);
		} else if (message.type === 'ack') {
			if (message.run === activeRun) {
				inFlight = Math.max(0, inFlight - 1);
				notifyRoom();
			}
		} else {
			activeRun += 1;
			inFlight = 0;
			notifyRoom();
		}
	});
}
