import { ArrowLeftFromLine, ArrowRightFromLine, AudioLines, SquarePlay } from 'lucide-react';
import {
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	type WheelEvent as ReactWheelEvent,
	useEffect,
	useRef,
	useState,
} from 'react';
import { clampView, type Range } from '@/document/timemap';
import { FitButton } from '@/editor/FitButton';
import { usePlaybackPeaks, Waveform } from '@/editor/PlaybackWaveform';
import { AudioTrackMenu, PlayerControls, PlayTime } from '@/editor/PlayerControls';
import { TimeRuler } from '@/editor/TimeRuler';
import { ViewScroll } from '@/editor/ViewScroll';
import { VolumeControl } from '@/editor/VolumeControl';
import { panDelta, wheelIntent } from '@/editor/wheel';
import { usePlayback, usePlaybackLength } from '@/media/playback';
import { m } from '@/paraglide/messages.js';
import { IconButton } from '@/ui/Button';
import { useBoxSize } from '@/ui/use-box-size';
import { addCue, type Cue, findCue, MIN_CUE, setCueTimes } from './document';
import { cueLabel } from './labels';
import { hasError } from './quality';
import { useLineIssues } from './QualityBar';
import { useSubtitleDoc, useSubtitleEditor } from './store';

/** Seconds shown at first: a few lines, enough to hear each one start and end. */
const DEFAULT_SPAN = 12;
const MIN_SPAN = 1;
/** Played before or after a line with Q and W, in seconds. */
export const AROUND = 0.5;
/** Distance within which an edge snaps to the playhead or another line, in CSS pixels. */
const SNAP = 8;

interface Drag {
	/** Moving an edge of the line, or marking a new range. */
	mode: 'start' | 'end' | 'range';
	/** Time where the pointer went down, in milliseconds. */
	anchor: number;
	moved: boolean;
}

/** The playhead, moved on every frame without redrawing the rest. */
function PlayheadLine({ view }: { view: Range }) {
	const time = usePlayback((state) => state.time);
	const left = ((time - view.start) / (view.end - view.start)) * 100;
	if (left < 0 || left > 100) return null;
	return (
		<div
			className="bg-fg pointer-events-none absolute inset-y-0 w-px"
			style={{ left: `${left}%` }}
			aria-hidden="true"
		/>
	);
}

/**
 * The sound around the line being edited, as in Aegisub: the line's start and end sit on the
 * waveform and are set by clicking (left for the start, right for the end), dragging an edge, or
 * dragging across a spoken passage. Neighbouring lines show in the background.
 */
/** Where playback is, over the length of the video or sound, drawn again on its own as it moves. */
/** Narrower than this, in pixels, the playback bar shows the time without the length. */
const SHORT_BAR = 380;

/** The playback bar on its own, for under the picture: the time, play and the sound. */
export function SubtitlePlayer() {
	const ref = useRef<HTMLDivElement>(null);
	const { width } = useBoxSize(ref);
	return (
		<div ref={ref}>
			<PlayerControls seek={false} time={<SubtitleTime short={width > 0 && width < SHORT_BAR} />}>
				<VolumeControl />
				<AudioTrackMenu />
			</PlayerControls>
		</div>
	);
}

function SubtitleTime({ short = false }: { short?: boolean }) {
	const time = usePlayback((state) => state.time);
	const length = usePlaybackLength();
	return <PlayTime time={time} length={length} short={short} />;
}

/**
 * The sound under the lines, with the playback bar above it; `transport` left off when the bar is
 * under the picture instead, which keeps only the buttons that play around the line.
 */
export function AudioBox({ transport = true }: { transport?: boolean }) {
	const doc = useSubtitleDoc();
	const { issues } = useLineIssues();
	const active = useSubtitleEditor((state) => state.active);
	const preview = useSubtitleEditor((state) => state.preview);
	const settle = useSubtitleEditor((state) => state.settle);
	const apply = useSubtitleEditor((state) => state.apply);
	const select = useSubtitleEditor((state) => state.select);
	const file = usePlayback((state) => state.file);
	const hasAudio = usePlayback((state) => state.audioTrack !== null);
	const seek = usePlayback((state) => state.seek);
	const playRange = usePlayback((state) => state.playRange);
	const length = usePlaybackLength();
	const { peaks, version } = usePlaybackPeaks();
	const areaRef = useRef<HTMLDivElement>(null);
	const { width } = useBoxSize(areaRef);
	const [view, setViewState] = useState<Range>({ start: 0, end: DEFAULT_SPAN });
	const drag = useRef<Drag | null>(null);
	const cue = active === null ? undefined : findCue(doc, active);
	const span = view.end - view.start;
	const setView = (next: Range) => {
		setViewState(clampView(next, Math.max(length, MIN_SPAN)));
	};

	// The view never reaches past the end: a 10 s video fills the lane rather than 10 s of 12.
	useEffect(() => {
		if (length > 0) setViewState((current) => clampView(current, Math.max(length, MIN_SPAN)));
	}, [length]);

	// The line picked elsewhere comes into view, with some room around it.
	useEffect(() => {
		if (!cue) return;
		const start = cue.start / 1000;
		const end = cue.end / 1000;
		setViewState((current) => {
			const currentSpan = current.end - current.start;
			if (start >= current.start && end <= current.end) return current;
			const room = Math.max(0, (currentSpan - (end - start)) / 2);
			return clampView({ start: start - room, end: start - room + currentSpan }, Math.max(length, MIN_SPAN));
		});
		// Only a new line moves the view, not every edit of its times.
		// oxlint-disable-next-line react-hooks/exhaustive-deps
	}, [cue?.id]);

	const viewRef = useRef(view);
	useEffect(() => {
		viewRef.current = view;
	}, [view]);

	// While playing, the view turns the page when the playhead leaves it.
	useEffect(
		() =>
			usePlayback.subscribe((state) => {
				if (!state.playing) return;
				const current = viewRef.current;
				if (state.time < current.end && state.time >= current.start) return;
				const currentSpan = current.end - current.start;
				setViewState(
					clampView({ start: state.time, end: state.time + currentSpan }, Math.max(length, MIN_SPAN)),
				);
			}),
		[length],
	);

	const timeAtRect = (clientX: number, rect: DOMRect | undefined): number => {
		if (!rect || rect.width === 0) return 0;
		return Math.max(0, (view.start + ((clientX - rect.left) / rect.width) * span) * 1000);
	};
	const timeAt = (clientX: number): number => timeAtRect(clientX, areaRef.current?.getBoundingClientRect());

	/** Snaps a time to the playhead or the edges of other lines, unless Alt is held. */
	const snap = (time: number, alt: boolean): number => {
		if (alt || width === 0) return time;
		const limit = (SNAP / width) * span * 1000;
		let best = time;
		let distance = limit;
		const consider = (target: number) => {
			const d = Math.abs(target - time);
			if (d < distance) {
				best = target;
				distance = d;
			}
		};
		consider(usePlayback.getState().time * 1000);
		for (const other of doc.cues) {
			if (other.id === cue?.id || other.comment) continue;
			consider(other.start);
			consider(other.end);
		}
		return best;
	};

	const setTimes = (target: Cue, start: number, end: number) => {
		preview((current) => setCueTimes(current, target.id, Math.round(start), Math.round(end)));
	};

	const edgeUnderRect = (clientX: number, rect: DOMRect | undefined): 'start' | 'end' | null => {
		if (!cue || width === 0) return null;
		const pixels = (time: number) => ((time / 1000 - view.start) / span) * width;
		const x = clientX - (rect?.left ?? 0);
		if (Math.abs(x - pixels(cue.start)) <= 6) return 'start';
		if (Math.abs(x - pixels(cue.end)) <= 6) return 'end';
		return null;
	};

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 && event.button !== 2) return;
		const rect = areaRef.current?.getBoundingClientRect();
		const time = snap(timeAtRect(event.clientX, rect), event.altKey);
		if (event.button === 2) {
			// Right click sets the end, as in Aegisub.
			if (cue) apply((current) => setCueTimes(current, cue.id, cue.start, Math.max(time, cue.start + MIN_CUE)));
			return;
		}
		event.currentTarget.setPointerCapture(event.pointerId);
		const edge = edgeUnderRect(event.clientX, rect);
		drag.current = { mode: edge ?? 'range', anchor: time, moved: false };
	};

	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const state = drag.current;
		const rect = areaRef.current?.getBoundingClientRect();
		const edge = state ? null : edgeUnderRect(event.clientX, rect);
		const nextCursor = state || edge ? 'ew-resize' : 'crosshair';
		if (event.currentTarget.style.cursor !== nextCursor) event.currentTarget.style.cursor = nextCursor;
		if (!state) return;
		const time = snap(timeAtRect(event.clientX, rect), event.altKey);
		if (!state.moved && Math.abs(time - state.anchor) < (3 / Math.max(width, 1)) * span * 1000) return;
		state.moved = true;
		if (state.mode === 'start' && cue) setTimes(cue, Math.min(time, cue.end - MIN_CUE), cue.end);
		else if (state.mode === 'end' && cue) setTimes(cue, cue.start, Math.max(time, cue.start + MIN_CUE));
		else if (cue)
			setTimes(
				cue,
				Math.min(state.anchor, time),
				Math.max(state.anchor, time, Math.min(state.anchor, time) + MIN_CUE),
			);
	};

	const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
		const state = drag.current;
		drag.current = null;
		if (!state) return;
		if (state.moved) {
			if (!cue && state.mode === 'range') {
				const time = snap(timeAt(event.clientX), event.altKey);
				let created = 0;
				apply((current) => {
					const result = addCue(current, Math.min(state.anchor, time));
					created = result.id;
					return setCueTimes(
						result.doc,
						result.id,
						Math.min(state.anchor, time),
						Math.max(state.anchor, time),
					);
				});
				select([created]);
			}
			settle();
			return;
		}
		// A click sets the start, as in Aegisub; without a line, it moves the playhead.
		if (cue && state.mode === 'range') {
			apply((current) => setCueTimes(current, cue.id, state.anchor, Math.max(cue.end, state.anchor + MIN_CUE)));
		} else if (!cue) {
			seek(state.anchor / 1000);
		}
	};

	const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
		if (wheelIntent(event) === 'zoom') {
			const anchor = timeAt(event.clientX) / 1000;
			const factor = event.deltaY > 0 ? 1.25 : 0.8;
			const next = Math.min(Math.max(span * factor, MIN_SPAN), Math.max(length, MIN_SPAN));
			const ratio = (anchor - view.start) / span;
			setView({ start: anchor - ratio * next, end: anchor - ratio * next + next });
			return;
		}
		const delta = panDelta(event);
		setView({
			start: view.start + (delta / Math.max(width, 1)) * span,
			end: view.end + (delta / Math.max(width, 1)) * span,
		});
	};

	// The wheel zooms here: neither the page nor the browser's zoom may move with it.
	useEffect(() => {
		const area = areaRef.current;
		if (!area) return;
		const block = (event: WheelEvent) => {
			event.preventDefault();
		};
		area.addEventListener('wheel', block, { passive: false });
		return () => {
			area.removeEventListener('wheel', block);
		};
	}, []);

	const zoom = (factor: number) => {
		const next = Math.min(Math.max(span * factor, MIN_SPAN), Math.max(length, MIN_SPAN));
		const middle = cue ? (cue.start + cue.end) / 2000 : view.start + span / 2;
		setView({ start: middle - next / 2, end: middle + next / 2 });
	};

	// Ten seconds around the line, or the whole file when shorter.
	const defaultSpan = Math.min(DEFAULT_SPAN, Math.max(length, MIN_SPAN));
	const fit = () => {
		zoom(defaultSpan / span);
	};
	const zoomed = Math.abs(span - defaultSpan) > 0.01;
	// What plays around the line: the half second before, the line, the half second after. Set in
	// a group of their own, with their own icons, so they don't pass for the player's buttons.
	const playBefore = (small = false) => (
		<IconButton
			label={m.subs_play_before()}
			size={small ? 'sm' : 'md'}
			className="enabled:hover:bg-sunken-strong!"
			disabled={!cue}
			onClick={() => {
				if (cue) playRange(Math.max(0, cue.start / 1000 - AROUND), cue.start / 1000);
			}}
		>
			<ArrowLeftFromLine size={17} />
		</IconButton>
	);
	const playLine = (small = false) => (
		<IconButton
			label={m.subs_play_line()}
			size={small ? 'sm' : 'md'}
			className="enabled:hover:bg-sunken-strong!"
			disabled={!cue}
			onClick={() => {
				if (cue) playRange(cue.start / 1000, cue.end / 1000);
			}}
		>
			<SquarePlay size={17} />
		</IconButton>
	);
	const playAfter = (small = false) => (
		<IconButton
			label={m.subs_play_after()}
			size={small ? 'sm' : 'md'}
			className="enabled:hover:bg-sunken-strong!"
			disabled={!cue}
			onClick={() => {
				if (cue) playRange(cue.end / 1000, cue.end / 1000 + AROUND);
			}}
		>
			<ArrowRightFromLine size={17} />
		</IconButton>
	);
	const lineButtons = (
		<div
			role="group"
			aria-label={m.subs_play_around()}
			className="bg-sunken flex flex-none items-center gap-0.5 rounded-lg p-0.5"
		>
			{playBefore()}
			{playLine()}
			{playAfter()}
		</div>
	);

	const toX = (time: number) => ((time / 1000 - view.start) / span) * 100;
	// A line's text where it is wide enough to be read, past 40 pixels.
	// Pictures have no text to show: the list beside shows them.
	const shortLabel = (line: Cue) =>
		!line.picture && width > 0 && ((line.end - line.start) / 1000 / span) * width > 40
			? cueLabel(line, doc.format).replace(/\n/g, ' ')
			: '';
	const visible = doc.cues.filter(
		(line) => !line.comment && line.end / 1000 > view.start && line.start / 1000 < view.end,
	);

	return (
		<div className="flex h-full min-h-0 flex-col gap-1.5">
			{transport ? (
				<PlayerControls
					seek={false}
					time={<SubtitleTime />}
					fit={<FitButton zoomed={zoomed} onFit={fit} />}
					// In a narrow bar there is no room for a group of its own: what plays before and
					// after the line takes the place of the frame buttons, the line itself goes right.
					around={[playBefore(true), playAfter(true)]}
				>
					<div className="me-1.5 flex @max-[560px]/player:hidden">{lineButtons}</div>
					<span className="hidden @max-[560px]/player:flex">{playLine(true)}</span>
					{/* The narrowest phones have their own volume buttons. */}
					<div className="flex @max-[330px]/player:hidden">
						<VolumeControl />
					</div>
					<AudioTrackMenu />
				</PlayerControls>
			) : (
				// The playback bar is under the picture: here, only what plays around the line.
				<div className="flex min-w-0 items-center gap-0.5">
					{lineButtons}
					<span className="flex-1" />
					<FitButton zoomed={zoomed} onFit={fit} />
				</div>
			)}
			<TimeRuler view={view} onSeek={seek} />
			<div
				ref={areaRef}
				id="subtitle-audio"
				role="application"
				aria-label={m.subs_audio()}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={() => {
					drag.current = null;
					settle();
				}}
				onContextMenu={(event: ReactMouseEvent) => {
					event.preventDefault();
				}}
				onWheel={onWheel}
				className="bg-sunken relative min-h-16 flex-1 cursor-crosshair touch-none overflow-hidden rounded-sm shadow-[inset_0_0_0_1px_var(--x-line)] select-none"
			>
				{visible.map((line) =>
					line.id === cue?.id ? null : (
						<div
							key={line.id}
							className={`absolute inset-y-0 border-x ${
								hasError(issues.get(line.id))
									? 'border-danger/60 bg-[color-mix(in_srgb,var(--x-danger)_12%,transparent)] shadow-[inset_0_2px_0_var(--x-danger)]'
									: 'bg-ed/10 border-ed/40'
							}`}
							style={{ left: `${toX(line.start)}%`, width: `${toX(line.end) - toX(line.start)}%` }}
						>
							<span className="text-xs text-fg-muted absolute top-1 right-1 left-1 truncate">
								{shortLabel(line)}
							</span>
						</div>
					),
				)}
				{cue && (
					<div
						className="bg-ed/20 absolute inset-y-0"
						style={{ left: `${toX(cue.start)}%`, width: `${toX(cue.end) - toX(cue.start)}%` }}
					>
						{/* Clear of the handles at the top of its edges. */}
						<span className="text-xs text-fg absolute top-1 right-2.5 left-2.5 truncate">
							{shortLabel(cue)}
						</span>
					</div>
				)}
				<Waveform peaks={peaks} version={version} view={view} />
				{cue && (
					<>
						<div
							className="bg-ed absolute inset-y-0 w-0.5 -translate-x-1/2"
							style={{ left: `${toX(cue.start)}%` }}
						>
							<span className="bg-ed absolute top-0 left-0 h-3 w-2 rounded-r-[2px]" />
						</div>
						<div
							className="bg-ed absolute inset-y-0 w-0.5 -translate-x-1/2"
							style={{ left: `${toX(cue.end)}%` }}
						>
							<span className="bg-ed absolute top-0 right-0 h-3 w-2 rounded-l-[2px]" />
						</div>
					</>
				)}
				<PlayheadLine view={view} />
				{(!file || !hasAudio) && (
					<span
						role="img"
						className="text-fg-faint pointer-events-none absolute right-2 bottom-2"
						data-tip={m.subs_no_audio()}
						aria-label={m.subs_no_audio()}
					>
						<AudioLines size={16} aria-hidden="true" />
					</span>
				)}
			</div>
			<ViewScroll view={view} duration={Math.max(length, MIN_SPAN)} onView={setView} controls="subtitle-audio" />
		</div>
	);
}
