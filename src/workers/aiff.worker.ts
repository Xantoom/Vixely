/**
 * Converts AIFF files to disk-backed WAV off the main thread so large PCM files never stall the UI.
 */
import { aiffToWavInline } from '@/media/readable';

export type AiffResponse = { ok: true; file: File } | { ok: false; message: string };

self.addEventListener('message', (event: MessageEvent<File>) => {
	void aiffToWavInline(event.data).then(
		(file) => {
			self.postMessage({ ok: true, file } satisfies AiffResponse);
		},
		(error: unknown) => {
			self.postMessage({
				ok: false,
				message: error instanceof Error ? error.message : String(error),
			} satisfies AiffResponse);
		},
	);
});
