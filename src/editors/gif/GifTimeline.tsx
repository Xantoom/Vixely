import { useEffect, useRef, useState } from 'react';
import { clampView, type Range } from '@/document/timemap';
import { FitButton } from '@/editor/FitButton';
import { PlayerBar, PlayTime } from '@/editor/PlayerControls';
import { Playhead } from '@/editor/Playhead';
import { TimeRuler } from '@/editor/TimeRuler';
import { TrimHandle } from '@/editor/TrimHandle';
import { panDelta, wheelIntent } from '@/editor/wheel';
import { CompareButtons, useStageZoom } from '@/editor/ZoomStage';
import { m } from '@/paraglide/messages.js';
import { useBoxSize } from '@/ui/use-box-size';
import { frameAt, type OutputFrame, setTrim } from './document';
import type { GifEngine } from './engine';
import { exportLayout } from './export';
import type { FrameSource } from './source';
import { useGifDoc, useGifEditor } from './store';

/** Height of the filmstrip, in CSS pixels: the video editor's. */
const STRIP_HEIGHT = 72;

/** The output time that shows a source time: the frame whose picture is closest. */
function outputTimeOf(frames: readonly OutputFrame[], source: number): number {
	let best: OutputFrame | null = null;
	for (const frame of frames) {
		if (!best || Math.abs(frame.source - source) < Math.abs(best.source - source)) best = frame;
	}
	return best?.start ?? 0;
}

/** Pictures of the whole source side by side, so a moment can be found by eye. */
function Filmstrip({ source, width, view }: { source: FrameSource; width: number; view: Range }) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		const canvas = canvasRef.current;
		const context = canvas?.getContext('2d');
		if (!canvas || !context || width === 0) return;
		const ratio = Math.min(window.devicePixelRatio || 1, 2);
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(STRIP_HEIGHT * ratio);
		const thumbWidth = (source.width / source.height) * canvas.height;
		const count = Math.ceil(canvas.width / thumbWidth);
		let active = true;
		void (async () => {
			for (let i = 0; i < count; i++) {
				const time = view.start + ((i + 0.5) * thumbWidth * (view.end - view.start)) / canvas.width;
				// Thumbnails are read one by one, left to right.
				const picture = await source.fetch(Math.min(time, source.duration - 1e-3));
				if (!active) return;
				// A picture freed while switching files has no size left: it is skipped.
				if (picture && !(picture instanceof ImageBitmap && picture.width === 0)) {
					context.drawImage(picture, i * thumbWidth, 0, thumbWidth, canvas.height);
				}
			}
		})().catch(() => undefined);
		return () => {
			active = false;
		};
	}, [source, width, view.start, view.end]);
	return <canvas ref={canvasRef} className="absolute inset-0 size-full" aria-hidden="true" />;
}

/** Where playback is, drawn again on its own as it moves. */
function GifTime({ length }: { length: number }) {
	const playhead = useGifEditor((state) => state.playhead);
	return <PlayTime time={playhead} length={length} />;
}

/** The GIF playhead: isolated so frame ticks do not re-render the rest of GifTimeline. */
function GifPlayhead({
	frames,
	view,
	duration,
	onSeek,
}: {
	frames: readonly OutputFrame[];
	view: Range;
	duration: number;
	onSeek: (time: number) => void;
}) {
	const shown = useGifEditor((state) => frameAt(frames, state.playhead));
	if (!shown) return null;
	return (
		<Playhead time={shown.source} view={view} duration={duration} onSeek={onSeek} className="-top-1 -bottom-1" />
	);
}

/**
 * Timeline of the GIF editor: the whole source as a filmstrip, the kept part between two handles,
 * and a playhead following the frame on screen.
 */
export function GifTimeline({ engine }: { engine: GifEngine }) {
	const doc = useGifDoc();
	const playing = useGifEditor((state) => state.playing);
	const preview = useGifEditor((state) => state.preview);
	const settle = useGifEditor((state) => state.settle);
	const stripRef = useRef<HTMLDivElement>(null);
	const { width } = useBoxSize(stripRef);
	const { source, frames } = engine;
	const [zoom, setZoom] = useState<Range | null>(null);
	useEffect(() => {
		setZoom(null);
	}, [source]);
	const view = clampView(zoom ?? { start: 0, end: doc.duration }, doc.duration);
	const span = view.end - view.start;
	const comparable = useStageZoom((state) => state.comparable);
	const settings = useGifEditor((state) => state.exportSettings);
	// The size of the animation as it will be saved.
	const output = exportLayout(doc, { width: source?.width ?? 1, height: source?.height ?? 1 }, settings);
	const percent = (time: number) => `${((time - view.start) / span) * 100}%`;
	const length = (time: number) => `${(time / span) * 100}%`;
	const seekSource = (time: number) => {
		engine.seek(outputTimeOf(frames, time));
	};
	const wheelState = useRef({ view, span, duration: doc.duration });
	useEffect(() => {
		wheelState.current = { view, span, duration: doc.duration };
	}, [view, span, doc.duration]);

	// The wheel zooms around the pointer; Shift + wheel scrolls a zoomed strip.
	useEffect(() => {
		const strip = stripRef.current;
		if (!strip) return;
		const onWheel = (event: WheelEvent) => {
			const { view: current, span: currentSpan, duration } = wheelState.current;
			const rect = strip.getBoundingClientRect();
			const at = current.start + ((event.clientX - rect.left) / rect.width) * currentSpan;
			if (wheelIntent(event) === 'zoom') {
				event.preventDefault();
				const factor = Math.exp(event.deltaY * 0.0025);
				setZoom(
					clampView(
						{ start: at - (at - current.start) * factor, end: at + (current.end - at) * factor },
						duration,
					),
				);
				return;
			}
			if (currentSpan >= duration) return;
			const delta = panDelta(event);
			if (delta === 0) return;
			event.preventDefault();
			const shift = (delta / rect.width) * currentSpan;
			setZoom(clampView({ start: current.start + shift, end: current.end + shift }, duration));
		};
		strip.addEventListener('wheel', onWheel, { passive: false });
		return () => {
			strip.removeEventListener('wheel', onWheel);
		};
	}, []);

	return (
		<section aria-label={m.timeline()} className="border-line grid gap-1 border-t px-4 pt-2 pb-1">
			<PlayerBar
				time={
					<span className="flex items-center gap-3 whitespace-nowrap">
						<GifTime length={engine.length} />
						<span className="text-small text-fg-faint x-tabular @max-[680px]/player:hidden">
							{output.width} × {output.height} px
						</span>
					</span>
				}
				fit={
					<FitButton
						zoomed={span < doc.duration}
						onFit={() => {
							setZoom(null);
						}}
					/>
				}
				playing={playing}
				onToggle={engine.togglePlay}
				disabled={!source}
				onStep={(direction) => {
					if (playing) engine.togglePlay();
					const current = frameAt(frames, useGifEditor.getState().playhead);
					const index = current ? frames.indexOf(current) : 0;
					const frame = frames[Math.min(frames.length - 1, Math.max(0, index + direction))];
					if (frame) engine.seek(frame.start);
				}}
			>
				{comparable && <CompareButtons className="@max-[420px]/player:hidden" />}
			</PlayerBar>
			<div className="mt-1 grid gap-1">
				<TimeRuler view={view} onSeek={seekSource} />
				<div
					ref={stripRef}
					role="group"
					aria-label={m.filmstrip()}
					// Focusable, so the keyboard reaches it: the arrows step through the frames.
					tabIndex={0}
					className="focus-visible:outline-ed-text relative cursor-pointer touch-none overflow-visible rounded-md bg-[color-mix(in_srgb,var(--gif-1)_16%,var(--x-bg))] select-none"
					style={{ height: STRIP_HEIGHT }}
					onPointerDown={(event) => {
						if (event.button !== 0) return;
						const rect = event.currentTarget.getBoundingClientRect();
						seekSource(view.start + ((event.clientX - rect.left) / rect.width) * span);
					}}
				>
					{/* Everything drawn to the timeline scale is clipped to the strip when zoomed in. */}
					<div className="absolute inset-0 overflow-hidden rounded-md">
						{source && <Filmstrip source={source} width={width} view={view} />}
						{[
							{ start: 0, end: doc.trim.start },
							{ start: doc.trim.end, end: doc.duration },
						]
							.filter((range) => range.end > range.start)
							.map((range) => (
								<div
									key={range.start}
									className="bg-canvas/75 pointer-events-none absolute inset-y-0"
									style={{ left: percent(range.start), width: length(range.end - range.start) }}
								/>
							))}
						<div
							className="shadow-[inset_0_0_0_2px_var(--ed)] pointer-events-none absolute inset-y-0 rounded-md"
							style={{ left: percent(doc.trim.start), width: length(doc.trim.end - doc.trim.start) }}
						/>
					</div>
					{(['start', 'end'] as const).map((side) => (
						<TrimHandle
							key={side}
							label={side === 'start' ? m.trim_handle_start() : m.trim_handle_end()}
							time={doc.trim[side]}
							duration={doc.duration}
							view={view}
							onMove={(time) => {
								preview((current) => setTrim(current, { ...current.trim, [side]: time }));
							}}
							onEnd={settle}
						/>
					))}
					<GifPlayhead frames={frames} view={view} duration={doc.duration} onSeek={seekSource} />
				</div>
			</div>
		</section>
	);
}
