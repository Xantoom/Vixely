/**
 * Unified Mediabunny worker entrypoint: peaks, timeline thumbnails, audio/video playback, and
 * audio/video export all spawn this single worker script with a role in `WorkerOptions.name`.
 * Sharing one worker entrypoint lets Vite emit a single Mediabunny runtime and a single copy of
 * each lazy codec bundle (`dts`, `ac3`, `aac-encoder`, `mp3-encoder`, `flac-encoder`, `prores`)
 * across all workers.
 */

const buffered: unknown[] = [];
const bufferListener = (event: MessageEvent<unknown>) => {
	buffered.push(event.data);
};
self.addEventListener('message', bufferListener);

async function boot(role: string): Promise<void> {
	let attach: () => void;
	switch (role) {
		case 'peaks':
			attach = (await import('./peaks.worker')).attachPeaksWorker;
			break;
		case 'thumbnails':
			attach = (await import('./thumbnails.worker')).attachThumbnailsWorker;
			break;
		case 'audio-play':
			attach = (await import('./audio-play.worker')).attachAudioPlayWorker;
			break;
		case 'video-play':
			attach = (await import('./video-play.worker')).attachVideoPlayWorker;
			break;
		case 'audio-export':
			attach = (await import('./audio-export.worker')).attachAudioExportWorker;
			break;
		case 'video-export':
			attach = (await import('./video-export.worker')).attachVideoExportWorker;
			break;
		default:
			throw new Error(`Unknown media worker role: ${role}`);
	}
	self.removeEventListener('message', bufferListener);
	attach();
	for (const data of buffered.splice(0)) self.dispatchEvent(new MessageEvent('message', { data }));
}

void boot(self.name);
