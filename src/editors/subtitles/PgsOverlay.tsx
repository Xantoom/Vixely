import { useEffect, useRef, useState } from 'react';
import { usePlayback } from '@/media/playback';
import { useBoxSize } from '@/ui/use-box-size';
import type { SubtitleDoc } from './document';
import { pictureBitmap } from './pgs';

type CuePicture = NonNullable<SubtitleDoc['cues'][number]['picture']>;

function pictureAt(doc: SubtitleDoc, time: number): CuePicture | undefined {
	const ms = time * 1000;
	const { cues } = doc;
	// Scan backwards from the end (or use sorted start order) without allocating an intermediate array.
	for (let i = cues.length - 1; i >= 0; i--) {
		const cue = cues[i];
		if (cue && !cue.comment && cue.picture && cue.start <= ms && ms < cue.end) return cue.picture;
	}
	return undefined;
}

/**
 * PGS pictures at the playhead, drawn where the disc places them. Positions refer to the video
 * size of the subtitles, scaled to the frame on screen. It fills its parent.
 */
export function PgsOverlay({ doc, time }: { doc: SubtitleDoc; time?: number }) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const box = useBoxSize(canvasRef);
	const size = doc.pgsSize ?? { width: 1920, height: 1080 };
	const [livePicture, setLivePicture] = useState<CuePicture | undefined>(() =>
		time === undefined ? pictureAt(doc, usePlayback.getState().time) : undefined,
	);

	useEffect(() => {
		if (time !== undefined) return;
		const sync = (at: number) => {
			const next = pictureAt(doc, at);
			setLivePicture((prev) => (prev === next ? prev : next));
		};
		sync(usePlayback.getState().time);
		return usePlayback.subscribe((state, prev) => {
			if (state.time !== prev.time) sync(state.time);
		});
	}, [doc, time]);

	// The last line starting wins: PGS shows one composition at a time.
	const picture = time === undefined ? livePicture : pictureAt(doc, time);

	useEffect(() => {
		const canvas = canvasRef.current;
		const context = canvas?.getContext('2d');
		if (!canvas || !context || box.width === 0 || box.height === 0) return;
		const ratio = Math.min(window.devicePixelRatio || 1, 2);
		const width = Math.max(1, Math.round(box.width * ratio));
		const height = Math.max(1, Math.round(box.height * ratio));
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		context.clearRect(0, 0, width, height);
		if (!picture) return;
		let current = true;
		void pictureBitmap(picture).then((bitmap) => {
			if (!current || !bitmap || bitmap.width === 0) return;
			// Positions refer to the disc's frame; a cropped video still gets them inside its picture.
			const sx = width / size.width;
			const sy = height / size.height;
			context.clearRect(0, 0, width, height);
			context.imageSmoothingQuality = 'high';
			context.drawImage(bitmap, picture.x * sx, picture.y * sy, picture.width * sx, picture.height * sy);
		});
		return () => {
			current = false;
		};
	}, [picture, size.width, size.height, box.width, box.height]);

	return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 size-full" aria-hidden="true" />;
}
