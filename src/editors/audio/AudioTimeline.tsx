import { AudioLines, RotateCcw } from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type Range, toOutput } from '@/document/timemap';
import { FitButton } from '@/editor/FitButton';
import { audioTrackDetail, audioTrackLabel, PlayerBar, PlayerMenu, PlayTime } from '@/editor/PlayerControls';
import { Playhead } from '@/editor/Playhead';
import { SelectionBar } from '@/editor/SelectionBar';
import { percent, timeAt, zoomView } from '@/editor/timeline-view';
import { TimeRuler } from '@/editor/TimeRuler';
import { TrimHandle } from '@/editor/TrimHandle';
import { useAudioBitrates } from '@/editor/use-audio-bitrates';
import { ViewScroll } from '@/editor/ViewScroll';
import { VolumeControl } from '@/editor/VolumeControl';
import { panDelta, wheelIntent } from '@/editor/wheel';
import { formatPreciseTime } from '@/lib/format';
import { type AudioTrackInfo, listAudioTracks } from '@/media/audio-tracks';
import { withSharedInput } from '@/media/container-cache';
import { useSession } from '@/media/session';
import { m } from '@/paraglide/messages.js';
import { useCssColors } from '@/ui/css-colors';
import { useBoxSize } from '@/ui/use-box-size';
import { type AudioDoc, audioLength, envelope, keptRanges, restoreCut, setTrim, speedOf } from './document';
import type { AudioEngine } from './engine';
import { useAudioDoc, useAudioEditor } from './store';

/** Waveform, removed audio, and audio pushed past full scale. */
const WAVE_COLORS = ['--audio-1', '--line-2', '--danger'] as const;

/** Which audio track of a video is edited, when it has several. */
function AudioTrackPicker() {
	const file = useSession((state) => state.opened.audio?.file ?? null);
	const track = useAudioEditor((state) => state.audioTrack);
	const setAudioTrack = useAudioEditor((state) => state.setAudioTrack);
	const [found, setFound] = useState<{ file: File; tracks: AudioTrackInfo[]; primary: number | null } | null>(null);

	useEffect(() => {
		if (!file) return;
		let active = true;
		void withSharedInput(file, async (input) => Promise.all([listAudioTracks(input), input.getPrimaryAudioTrack()]))
			.then(([tracks, primary]) => {
				if (active) setFound({ file, tracks, primary: primary?.id ?? null });
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [file]);

	const shown = found && found.file === file ? found : null;
	const bitrates = useAudioBitrates(
		shown ? shown.tracks.map((option) => ({ key: option.id, file: shown.file, id: option.id })) : [],
	);
	if (!shown || shown.tracks.length < 2) return null;
	return (
		<PlayerMenu
			icon={AudioLines}
			label={m.player_audio_track()}
			value={String(track ?? shown.primary ?? '')}
			items={shown.tracks.map((option) => ({
				value: String(option.id),
				label: audioTrackLabel(option),
				description: audioTrackDetail(option, bitrates.get(option.id)),
				disabled: !option.playable,
			}))}
			onChange={(value) => {
				setAudioTrack(Number(value) === shown.primary ? null : Number(value));
			}}
		/>
	);
}

/** Where playback is in the sound as it will be exported, over its final length. */
function AudioTime() {
	const doc = useAudioDoc();
	const playhead = useAudioEditor((state) => state.playhead);
	const ranges = useMemo(() => keptRanges(doc), [doc]);
	return <PlayTime time={toOutput(ranges, playhead) / speedOf(doc)} length={audioLength(doc)} />;
}

function Transport({ engine }: { engine: AudioEngine }) {
	const doc = useAudioDoc();
	const playing = useAudioEditor((state) => state.playing);
	const view = useAudioEditor((state) => state.view);
	const setView = useAudioEditor((state) => state.setView);
	const { peaks, version, failed } = engine.waveform;
	// Reading `version` tells React Compiler to recompute progress as chunks arrive on mutated `peaks`.
	const progress = peaks && version >= 0 ? peaks.progress() : 0;
	const span = view.end - view.start;

	return (
		<>
			<PlayerBar
				time={
					<span className="flex min-w-0 items-center gap-3">
						<AudioTime />
						{failed ? (
							<span className="text-sm text-danger truncate @max-[540px]/player:max-w-18">
								{m.waveform_failed()}
							</span>
						) : (
							progress < 1 &&
							peaks && (
								<span className="text-xs text-fg-faint x-tabular truncate @max-[540px]/player:max-w-18">
									{m.waveform_reading({ percent: Math.floor(progress * 100) })}
								</span>
							)
						)}
					</span>
				}
				fit={
					<FitButton
						zoomed={span < doc.duration}
						onFit={() => {
							setView({ start: 0, end: doc.duration });
						}}
					/>
				}
				playing={playing}
				onToggle={engine.togglePlay}
				disabled={!engine.player || failed}
			>
				<VolumeControl />
				<AudioTrackPicker />
			</PlayerBar>
		</>
	);
}

/** The playhead of the sound playing, which can be dragged to scrub. */
function AudioPlayhead({ engine, view, duration }: { engine: AudioEngine; view: Range; duration: number }) {
	const playhead = useAudioEditor((state) => state.playhead);
	return <Playhead time={playhead} view={view} duration={duration} onSeek={engine.seek} />;
}

/** Handle at one end of the kept audio, bound to the audio document. */
function AudioTrimHandle({ side, doc, view }: { side: 'start' | 'end'; doc: AudioDoc; view: Range }) {
	const preview = useAudioEditor((state) => state.preview);
	const settle = useAudioEditor((state) => state.settle);
	return (
		<TrimHandle
			label={side === 'start' ? m.trim_handle_start() : m.trim_handle_end()}
			time={doc.trim[side]}
			duration={doc.duration}
			view={view}
			onMove={(time) => {
				preview((current) => setTrim(current, { ...current.trim, [side]: time }));
			}}
			onEnd={settle}
		/>
	);
}

/** The waveform, with what is kept, removed and selected, and the trim handles. */
function WaveArea({ engine, trimmable, fill }: { engine: AudioEngine; trimmable: boolean; fill: boolean }) {
	// Drawn as it sounds: with normalization, the gain comes from the measured loudness.
	const doc = engine.resolved;
	const view = useAudioEditor((state) => state.view);
	const selection = useAudioEditor((state) => state.selection);
	const setSelection = useAudioEditor((state) => state.setSelection);
	const setView = useAudioEditor((state) => state.setView);
	const apply = useAudioEditor((state) => state.apply);
	const areaRef = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const size = useBoxSize(areaRef);
	const [wave = '', muted = '', clip = ''] = useCssColors(WAVE_COLORS);
	const drag = useRef<{ x: number; time: number; moved: boolean } | null>(null);
	const { peaks, version } = engine.waveform;

	// Drawn column by column: each device pixel shows the loudest and quietest moment it covers,
	// scaled by the volume curve, so gain and fades are visible before they are heard.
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
		const middle = height / 2;
		const half = middle - 2 * ratio;
		context.fillStyle = muted;
		context.fillRect(0, Math.round(middle - ratio / 2), width, Math.max(1, Math.round(ratio)));
		if (!peaks) return;

		const ranges = keptRanges(doc);
		const points = envelope(doc);
		const span = view.end - view.start;
		const out = { min: 0, max: 0 };
		let fill = '';
		// Monotonic cursors across kept ranges and envelope points: O(width + R + P) instead of O(width * (R + P)).
		let rangeIndex = 0;
		let outputBefore = 0;
		let envIndex = 0;
		const gainAtOutput = (outTime: number): number => {
			const first = points[0];
			if (!first) return 1;
			if (outTime <= first.time) return first.gain;
			while (
				envIndex + 1 < points.length &&
				(points[envIndex + 1]?.time ?? Number.POSITIVE_INFINITY) <= outTime
			) {
				envIndex += 1;
			}
			const a = points[envIndex];
			const b = points[envIndex + 1];
			if (!a) return 1;
			if (!b || b.time <= a.time) return a.gain;
			return a.gain + ((outTime - a.time) / (b.time - a.time)) * (b.gain - a.gain);
		};
		for (let x = 0; x < width; x++) {
			const from = view.start + (x / width) * span;
			const to = view.start + ((x + 1) / width) * span;
			if (!peaks.range(from, to, out)) continue;
			const mid = (from + to) / 2;
			while (rangeIndex < ranges.length && (ranges[rangeIndex]?.end ?? 0) < mid) {
				const skipped = ranges[rangeIndex];
				if (skipped) outputBefore += skipped.end - skipped.start;
				rangeIndex += 1;
			}
			const active = ranges[rangeIndex];
			const gain =
				active && mid >= active.start && mid <= active.end
					? gainAtOutput(outputBefore + (mid - active.start))
					: null;
			const scale = gain ?? 1;
			const top = out.max * scale;
			const bottom = out.min * scale;
			const color = gain === null ? muted : top > 1 || bottom < -1 ? clip : wave;
			if (color !== fill) {
				context.fillStyle = color;
				fill = color;
			}
			const y = middle - Math.min(1, top) * half;
			const h = Math.max(ratio, middle - Math.max(-1, bottom) * half - y);
			context.fillRect(x, y, 1, h);
		}
	}, [peaks, version, doc, view, size, wave, muted, clip]);

	// The wheel zooms around the pointer; Shift + wheel scrolls a zoomed timeline.
	useEffect(() => {
		const area = areaRef.current;
		if (!area) return;
		const onWheel = (event: WheelEvent) => {
			const state = useAudioEditor.getState();
			const current = state.view;
			const duration = state.history.present.duration;
			const span = current.end - current.start;
			if (wheelIntent(event) === 'zoom') {
				event.preventDefault();
				const anchor = timeAt(area, event.clientX, current, duration);
				state.setView(zoomView(current, Math.exp(event.deltaY * 0.0025), anchor));
				return;
			}
			if (span >= duration) return;
			const delta = panDelta(event);
			if (delta === 0) return;
			event.preventDefault();
			const shift = (delta / area.clientWidth) * span;
			state.setView({ start: current.start + shift, end: current.end + shift });
		};
		area.addEventListener('wheel', onWheel, { passive: false });
		return () => {
			area.removeEventListener('wheel', onWheel);
		};
	}, [setView]);

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = {
			x: event.clientX,
			time: timeAt(event.currentTarget, event.clientX, view, doc.duration),
			moved: false,
		};
	};
	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const current = drag.current;
		if (!current) return;
		if (!trimmable || (!current.moved && Math.abs(event.clientX - current.x) < 4)) return;
		current.moved = true;
		const time = timeAt(event.currentTarget, event.clientX, view, doc.duration);
		setSelection({ start: Math.min(current.time, time), end: Math.max(current.time, time) });
	};
	const onPointerUp = () => {
		const current = drag.current;
		drag.current = null;
		if (!current) return;
		if (!current.moved) {
			setSelection(null);
			engine.seek(current.time);
			return;
		}
		// Playback then starts from the selection, unless it is already running.
		const selected = useAudioEditor.getState().selection;
		if (selected && !engine.player?.playing) engine.seek(selected.start);
	};

	const visible = (range: Range) => range.end > view.start && range.start < view.end;
	const box = (range: Range) => ({
		left: percent(Math.max(range.start, view.start), view),
		width: `${((Math.min(range.end, view.end) - Math.max(range.start, view.start)) / (view.end - view.start)) * 100}%`,
	});
	const outside = [
		{ start: 0, end: doc.trim.start },
		{ start: doc.trim.end, end: doc.duration },
	].filter((range) => range.end > range.start && visible(range));

	return (
		<div
			ref={areaRef}
			role="group"
			aria-label={m.waveform()}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={() => {
				drag.current = null;
			}}
			className={`relative cursor-text touch-none rounded-md bg-[color-mix(in_srgb,var(--audio-1)_6%,var(--x-bg))] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--audio-1)_22%,transparent)] select-none ${fill ? 'min-h-32 flex-1' : 'h-24 max-md:h-auto max-md:min-h-24 max-md:flex-1 lg:h-32'}`}
		>
			<canvas ref={canvasRef} className="absolute inset-0 size-full" />
			{outside.map((range) => (
				<div
					key={range.start}
					className="bg-stage/65 pointer-events-none absolute inset-y-0"
					style={box(range)}
				/>
			))}
			{doc.cuts.map((removed, index) =>
				visible(removed) ? (
					<div
						key={`${removed.start}-${removed.end}`}
						className="bg-stage/65 absolute inset-y-0 bg-[repeating-linear-gradient(135deg,transparent_0_6px,color-mix(in_srgb,var(--x-fg)_12%,transparent)_6px_7px)] shadow-[inset_1px_0_0_var(--x-line-strong),inset_-1px_0_0_var(--x-line-strong)]"
						style={box(removed)}
					>
						<button
							type="button"
							aria-label={m.removed_restore_label({
								start: formatPreciseTime(removed.start),
								end: formatPreciseTime(removed.end),
							})}
							data-tip={m.removed_restore()}
							onPointerDown={(event) => {
								event.stopPropagation();
							}}
							onClick={() => {
								apply((current) => restoreCut(current, index));
							}}
							className="bg-raised text-fg-muted hover:text-fg x-touch-target absolute top-1.5 left-1/2 grid size-6 -translate-x-1/2 place-items-center rounded-full shadow-[0_0_0_1px_var(--x-line-strong)] transition-colors"
						>
							<RotateCcw size={12} strokeWidth={2.4} />
						</button>
					</div>
				) : null,
			)}
			{selection && visible(selection) && (
				<div
					className="bg-fg/10 pointer-events-none absolute inset-y-0 shadow-[inset_1px_0_0_var(--x-fg),inset_-1px_0_0_var(--x-fg)]"
					style={box(selection)}
				/>
			)}
			{selection && visible(selection) && (
				<SelectionBar
					selection={selection}
					view={view}
					apply={apply}
					onClear={() => {
						useAudioEditor.getState().setSelection(null);
					}}
				/>
			)}
			{trimmable && <AudioTrimHandle side="start" doc={doc} view={view} />}
			{trimmable && <AudioTrimHandle side="end" doc={doc} view={view} />}
			<AudioPlayhead engine={engine} view={view} duration={doc.duration} />
		</div>
	);
}

function AudioViewScroll() {
	const view = useAudioEditor((state) => state.view);
	const duration = useAudioEditor((state) => state.history.present.duration);
	const setView = useAudioEditor((state) => state.setView);
	return <ViewScroll view={view} duration={duration} onView={setView} controls="audio-waveform" />;
}

/**
 * Timeline of the audio editor. It shows the whole source: removed audio stays visible, greyed
 * out, so any edit can be seen and undone. `trimmable` is false in a batch, where cutting doesn't
 * apply: the waveform is for listening only. With `fill`, the waveform takes all the height given.
 */
export function AudioTimeline({
	engine,
	trimmable,
	fill = false,
}: {
	engine: AudioEngine;
	trimmable: boolean;
	fill?: boolean;
}) {
	const view = useAudioEditor((state) => state.view);

	// While playing, the view turns the page when the playhead leaves it.
	useEffect(
		() =>
			useAudioEditor.subscribe((state, previous) => {
				if (!state.playing || state.playhead === previous.playhead) return;
				const { start, end } = state.view;
				if (state.playhead >= start && state.playhead <= end) return;
				const span = end - start;
				state.setView({ start: state.playhead - span * 0.02, end: state.playhead + span * 0.98 });
			}),
		[],
	);

	return (
		<section
			aria-label={m.timeline()}
			className={
				fill
					? 'flex min-h-0 flex-1 flex-col gap-1 px-4 pt-4 pb-4 md:px-8 md:pt-6 md:pb-7'
					: // On a phone the stage is a fixed share of the screen: the waveform takes what the cover leaves.
						'border-line grid gap-1 border-t px-4 pt-2 pb-4 max-md:flex max-md:min-h-0 max-md:flex-1 max-md:flex-col'
			}
		>
			<Transport engine={engine} />
			<div
				id="audio-waveform"
				className={
					fill
						? 'flex min-h-0 flex-1 flex-col gap-1'
						: 'grid gap-1 max-md:flex max-md:min-h-0 max-md:flex-1 max-md:flex-col'
				}
			>
				<TimeRuler view={view} onSeek={engine.seek} />
				<WaveArea engine={engine} trimmable={trimmable} fill={fill} />
				<AudioViewScroll />
			</div>
		</section>
	);
}
