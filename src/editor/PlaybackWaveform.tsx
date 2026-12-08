import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Range } from '@/document/timemap';
import { type Peaks, sharedPeaks } from '@/media/peaks';
import { usePlayback } from '@/media/playback';
import { useCssColors } from '@/ui/css-colors';
import { useBoxSize } from '@/ui/use-box-size';

/** Neutral, so the lines laid over it in the subtitle colour stand out. */
const WAVE_COLORS = ['--muted'] as const;

export function usePlaybackPeaks(): { peaks: Peaks | null; version: number } {
	const file = usePlayback((state) => state.file);
	const duration = usePlayback((state) => state.details?.duration ?? null);
	const track = usePlayback((state) => state.audioTrack);
	// Sound added from another file is read from that file, over the video's length.
	const added = usePlayback((state) => (track === null ? undefined : state.addedFiles.get(track)));
	const [version, setVersion] = useState(0);
	const [peaks, setPeaks] = useState<Peaks | null>(null);

	useEffect(() => {
		if (!file || duration === null || track === null || (track < 0 && !added)) {
			setPeaks(null);
			return;
		}
		// Read once per file and track, and kept when the editor is left and reopened.
		// Video & subtitle timelines only need waveform peaks, not EBU R128 loudness filtering.
		const { reader, release } = sharedPeaks(
			added ?? file,
			duration,
			added ? null : track,
			() => {
				setVersion((value) => value + 1);
			},
			false,
		);
		setPeaks(reader.peaks);
		return release;
	}, [file, duration, track, added]);

	return { peaks, version };
}

export function Waveform({ peaks, version, view }: { peaks: Peaks | null; version: number; view: Range }) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const size = useBoxSize(canvasRef);
	const [color = ''] = useCssColors(WAVE_COLORS);
	useEffect(() => {
		if (!peaks || peaks.complete) return;
		peaks.prioritize(view.start, view.end);
	}, [peaks, view.start, view.end]);

	useLayoutEffect(() => {
		const canvas = canvasRef.current;
		const context = canvas?.getContext('2d');
		if (!canvas || !context || size.width === 0) return;
		const ratio = window.devicePixelRatio || 1;
		const width = Math.round(size.width * ratio);
		const height = Math.round(size.height * ratio);
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		context.clearRect(0, 0, width, height);
		if (!peaks) return;
		const middle = height / 2;
		const span = view.end - view.start;
		const out = { min: 0, max: 0 };
		context.fillStyle = color;
		for (let x = 0; x < width; x++) {
			const from = view.start + (x / width) * span;
			if (!peaks.range(from, from + span / width, out)) continue;
			const y = middle - out.max * middle * 0.94;
			context.fillRect(x, y, 1, Math.max(ratio, middle - out.min * middle * 0.94 - y));
		}
	}, [peaks, version, view, size, color]);
	return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 size-full" aria-hidden="true" />;
}
