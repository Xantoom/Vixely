import { AudioLines, ChevronFirst, ChevronLast, type LucideIcon, Pause, Play } from 'lucide-react';
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from 'react';
import { codecName, formatPreciseTime } from '@/lib/format';
import { channelLayout, trackName } from '@/lib/language';
import type { AudioTrackInfo } from '@/media/audio-tracks';
import { usePlayback, usePlaybackLength } from '@/media/playback';
import { m } from '@/paraglide/messages.js';
import { Menu, type MenuItem } from '@/ui/Menu';
import { useAudioBitrates } from './use-audio-bitrates';

/**
 * The play button of every player: round, in the editor's colours, the icon swapping with a
 * short turn.
 */
function PlayButton({
	playing,
	onToggle,
	disabled = false,
	size = 'md',
}: {
	playing: boolean;
	onToggle: () => void;
	disabled?: boolean;
	size?: 'md' | 'lg';
}) {
	const box = size === 'lg' ? 'size-11' : 'size-10';
	const icon = size === 'lg' ? 18 : 16;
	return (
		<button
			type="button"
			aria-label={playing ? m.pause() : m.play()}
			data-tip={playing ? m.pause() : m.play()}
			disabled={disabled}
			onClick={onToggle}
			className={`bg-ed text-ed-ink ease-out relative grid ${box} flex-none place-items-center rounded-full transition-[transform,filter] duration-200 motion-safe:enabled:hover:scale-[1.06] enabled:hover:brightness-[1.06] motion-safe:enabled:active:scale-[0.94] disabled:opacity-45 motion-reduce:transition-none`}
		>
			<Play
				size={icon}
				fill="currentColor"
				strokeWidth={0}
				aria-hidden="true"
				className={`ease-out absolute translate-x-px transition-[transform,opacity] duration-200 ${playing ? 'scale-50 -rotate-90 opacity-0' : ''}`}
			/>
			<Pause
				size={icon}
				fill="currentColor"
				strokeWidth={0}
				aria-hidden="true"
				className={`ease-out absolute transition-[transform,opacity] duration-200 ${playing ? '' : 'scale-50 rotate-90 opacity-0'}`}
			/>
		</button>
	);
}

/** A player's menu, as an icon in the bar of the player. */
export function PlayerMenu<T extends string>({
	icon: Icon,
	label,
	value,
	items,
	onChange,
	active = false,
}: {
	icon: LucideIcon;
	label: string;
	value: T | null;
	items: MenuItem<T>[];
	onChange: (value: T) => void;
	/** Something is on (subtitles shown): a mark under the icon, as players do. */
	active?: boolean;
}) {
	return (
		<Menu
			label={label}
			title={label}
			value={value}
			items={items}
			onChange={onChange}
			rows={4}
			buttonClassName="text-fg-faint"
		>
			<span className="relative grid place-items-center">
				<Icon size={18} aria-hidden="true" />
				{active && (
					<span className="bg-ed absolute -bottom-[5px] h-[2.5px] w-3.5 rounded-full" aria-hidden="true" />
				)}
			</span>
		</Menu>
	);
}

/** `English, Director's commentary`. */
export function audioTrackLabel(track: AudioTrackInfo): string {
	return trackName(track.language, track.name);
}

/** `AAC, 5.1, 192 kb/s`: the bitrate once measured. */
export function audioTrackDetail(track: AudioTrackInfo, bitrate?: number): string {
	return [
		track.codec ? codecName(track.codec) : null,
		channelLayout(track.channels),
		bitrate ? `${bitrate} kb/s` : null,
	]
		.filter(Boolean)
		.join(', ');
}

/** Which audio track plays. Always offered, even for one track, so the user sees what they hear. */
export function AudioTrackMenu() {
	const own = usePlayback((state) => state.details?.audioTracks ?? null);
	const added = usePlayback((state) => state.addedAudio);
	const hidden = usePlayback((state) => state.hiddenAudio);
	const file = usePlayback((state) => state.file);
	const addedFiles = usePlayback((state) => state.addedFiles);
	const current = usePlayback((state) => state.audioTrack);
	const setAudioTrack = usePlayback((state) => state.setAudioTrack);
	const tracks = own ? [...own, ...added].filter((track) => !hidden.has(track.id)) : [];
	// Sound added from another file is that file's main track.
	const bitrates = useAudioBitrates(
		tracks.flatMap((track) => {
			const from = track.id < 0 ? addedFiles.get(track.id) : file;
			return from ? [{ key: track.id, file: from, id: track.id < 0 ? null : track.id }] : [];
		}),
	);
	if (tracks.length === 0) return null;
	return (
		<PlayerMenu
			icon={AudioLines}
			label={m.player_audio_track()}
			value={current === null ? null : String(current)}
			items={tracks.map((track) => ({
				value: String(track.id),
				label: audioTrackLabel(track),
				description: audioTrackDetail(track, bitrates.get(track.id)),
				disabled: !track.playable,
			}))}
			onChange={(value) => {
				setAudioTrack(Number(value));
			}}
		/>
	);
}

/** Where playback is, over how long the result lasts. */
export function PlayTime({
	time,
	length,
	short = false,
}: {
	time: number;
	length: number;
	/** The time alone, without the length: for a bar too narrow for both. */
	short?: boolean;
}) {
	const now = formatPreciseTime(Math.min(time, length), length);
	return (
		<span
			role="timer"
			aria-label={m.playhead()}
			className="text-sm x-tabular whitespace-nowrap [text-box:trim-both_cap_alphabetic]"
		>
			<span className="text-fg font-medium">
				{length < 3600 ? (
					now
				) : (
					// Hours leave no room for the milliseconds in a narrow bar.
					<>
						{now.slice(0, -4)}
						<span className="@max-[540px]/player:hidden">{now.slice(-4)}</span>
					</>
				)}
			</span>
			{/* In a narrow bar the time alone fits without crowding the centre controls. */}
			{!short && (
				<span className="text-fg-faint max-sm:hidden @max-[540px]/player:hidden">
					{' '}
					/ {formatPreciseTime(length)}
				</span>
			)}
		</span>
	);
}

/** Seconds moved by the arrow keys on the bar; ten times more with Shift. */
const KEY_STEP = 1;

/**
 * The position bar: click or drag anywhere to go there. The part played fills with the editor's
 * colours; hovering shows the time under the pointer.
 */
function SeekBar() {
	const seek = usePlayback((state) => state.seek);
	const length = usePlaybackLength();
	const sliderRef = useRef<HTMLDivElement>(null);
	const trackRef = useRef<HTMLDivElement>(null);
	const fillRef = useRef<HTMLDivElement>(null);
	const thumbRef = useRef<HTMLDivElement>(null);
	const hoverFillRef = useRef<HTMLDivElement>(null);
	const hoverTipRef = useRef<HTMLSpanElement>(null);
	const [dragging, setDragging] = useState(false);

	// Drive playback position imperatively via compositor-only transforms so 60-120fps playback
	// triggers zero React re-renders.
	useEffect(() => {
		const sync = (time: number) => {
			const shown = Math.min(time, length);
			const ratio = length > 0 ? shown / length : 0;
			if (fillRef.current) fillRef.current.style.transform = `scaleX(${ratio})`;
			if (thumbRef.current) thumbRef.current.style.left = `${ratio * 100}%`;
			if (sliderRef.current) {
				sliderRef.current.setAttribute('aria-valuenow', String(Math.round(shown * 1000) / 1000));
				sliderRef.current.setAttribute('aria-valuetext', formatPreciseTime(shown));
			}
		};
		sync(usePlayback.getState().time);
		return usePlayback.subscribe((state, previous) => {
			if (state.time !== previous.time) sync(state.time);
		});
	}, [length]);

	const at = (clientX: number) => {
		const rect = trackRef.current?.getBoundingClientRect();
		if (!rect || rect.width === 0) return 0;
		return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * length;
	};

	const showHover = (moment: number | null) => {
		const visible = moment !== null && length > 0;
		if (hoverFillRef.current) {
			hoverFillRef.current.style.opacity = visible ? '1' : '0';
			if (visible) hoverFillRef.current.style.transform = `scaleX(${moment / length})`;
		}
		if (hoverTipRef.current) {
			hoverTipRef.current.style.opacity = visible ? '1' : '0';
			if (visible) {
				hoverTipRef.current.style.left = `${(moment / length) * 100}%`;
				hoverTipRef.current.textContent = formatPreciseTime(moment);
			}
		}
	};

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		setDragging(true);
		seek(at(event.clientX));
	};
	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const moment = at(event.clientX);
		showHover(moment);
		if (dragging) seek(moment);
	};
	const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		const shown = Math.min(usePlayback.getState().time, length);
		const step = (event.shiftKey ? 10 : 1) * KEY_STEP;
		const target =
			event.key === 'ArrowLeft' || event.key === 'ArrowDown'
				? shown - step
				: event.key === 'ArrowRight' || event.key === 'ArrowUp'
					? shown + step
					: event.key === 'Home'
						? 0
						: event.key === 'End'
							? length
							: null;
		if (target === null) return;
		event.preventDefault();
		seek(Math.min(length, Math.max(0, target)));
	};

	useEffect(() => {
		if (!dragging) return;
		const stop = () => {
			setDragging(false);
		};
		window.addEventListener('pointerup', stop);
		window.addEventListener('pointercancel', stop);
		return () => {
			window.removeEventListener('pointerup', stop);
			window.removeEventListener('pointercancel', stop);
		};
	}, [dragging]);

	return (
		<div
			ref={sliderRef}
			role="slider"
			tabIndex={0}
			aria-label={m.playhead()}
			aria-valuemin={0}
			aria-valuemax={Math.round(length * 1000) / 1000}
			aria-valuenow={0}
			aria-valuetext={formatPreciseTime(0)}
			data-dragging-seek={dragging || undefined}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerLeave={() => {
				showHover(null);
			}}
			onKeyDown={onKeyDown}
			className="group/seek relative flex h-6 min-w-16 cursor-pointer touch-none items-center rounded-full"
		>
			<div
				ref={trackRef}
				className="ease-out relative h-1.5 bg-[var(--x-line-strong)] w-full rounded-full transition-transform duration-150 group-hover/seek:scale-y-[1.33] group-data-dragging-seek/seek:scale-y-[1.33] motion-reduce:transition-none"
			>
				<div
					ref={hoverFillRef}
					className="pointer-events-none absolute inset-0 origin-left rounded-full bg-[color-mix(in_srgb,var(--x-fg)_22%,transparent)] opacity-0"
					style={{ transform: 'scaleX(0)' }}
				/>
				<div
					ref={fillRef}
					className="bg-ed pointer-events-none absolute inset-0 origin-left rounded-full"
					style={{ transform: 'scaleX(0)' }}
				/>
			</div>
			<div
				ref={thumbRef}
				className="ease-out pointer-events-none absolute top-1/2 left-0 size-3.5 -translate-x-1/2 -translate-y-1/2 scale-75 rounded-full bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.15),0_2px_6px_rgb(0_0_0/0.3)] transition-transform duration-150 group-hover/seek:scale-100 group-focus-visible/seek:scale-100 group-data-dragging-seek/seek:scale-110 motion-reduce:transition-none"
			/>
			<span
				ref={hoverTipRef}
				className="bg-fg text-bg x-tabular pointer-events-none absolute bottom-full left-0 mb-1 -translate-x-1/2 rounded-sm px-1.5 py-0.5 text-xs font-medium whitespace-nowrap opacity-0"
			/>
		</div>
	);
}

/** Goes one frame back or forward, paused, as editors do with the comma and period keys. */
function StepButton({
	direction,
	onStep,
	disabled,
	className = '',
}: {
	direction: -1 | 1;
	onStep: () => void;
	disabled: boolean;
	className?: string;
}) {
	const label = direction < 0 ? m.frame_back() : m.frame_forward();
	return (
		<button
			type="button"
			aria-label={label}
			data-tip={label}
			disabled={disabled}
			onClick={onStep}
			className={`text-fg-muted enabled:hover:bg-sunken enabled:hover:text-fg x-touch-target relative grid size-9 place-items-center rounded-full transition-colors disabled:opacity-45 max-sm:size-8 @max-[540px]/player:size-8 ${className}`}
		>
			{direction < 0 ? (
				<ChevronFirst className="size-[1.15rem]" aria-hidden="true" />
			) : (
				<ChevronLast className="size-[1.15rem]" aria-hidden="true" />
			)}
		</button>
	);
}

/**
 * The bar of every player, the same in each editor: where playback is on the left, frame
 * back, play and frame forward in the middle, and what the editor adds on the right (volume, tracks,
 * capture, comparison, zoom). Its icons line up with the edges of the timeline under it.
 */
export function PlayerBar({
	time,
	fit,
	playing,
	onToggle,
	onStep,
	around,
	disabled = false,
	children,
}: {
	/** Where playback is over the final length, on the left. */
	time?: ReactNode;
	/** Back to the timeline's default zoom, beside the time while zoomed. */
	fit?: ReactNode;
	playing: boolean;
	onToggle: () => void;
	/** One frame back or forward; left out where there are no frames (sound). */
	onStep?: (direction: -1 | 1) => void;
	/** On a phone, what takes the place of the frame buttons on either side of play. */
	around?: [ReactNode, ReactNode];
	disabled?: boolean;
	children?: ReactNode;
}) {
	const stepClass = around ? '@max-[560px]/player:hidden' : '';
	return (
		<div className="@container/player min-w-0">
			{/* Play stays in the middle while both sides fit; in a narrow bar it gives way to the fuller one. */}
			<div className="grid grid-cols-[minmax(min-content,1fr)_auto_minmax(min-content,1fr)] items-center gap-3 @max-[540px]/player:gap-1.5 @max-[300px]/player:gap-0.5">
				{/* All on one line above the timeline, the time lined up with its start. */}
				<div className="group/start flex min-w-0 items-center gap-1.5 @max-[300px]/player:gap-0">
					{time && (
						<div className="flex min-w-0 items-center gap-2 overflow-x-clip @max-[540px]/player:gap-1.5">
							{time}
						</div>
					)}
					{fit}
				</div>
				<div className="flex items-center gap-1.5 @max-[540px]/player:gap-0.5 @max-[300px]/player:gap-0">
					{around && <div className="hidden @max-[560px]/player:flex">{around[0]}</div>}
					{onStep && (
						<StepButton
							direction={-1}
							disabled={disabled}
							className={stepClass}
							onStep={() => {
								onStep(-1);
							}}
						/>
					)}
					<PlayButton playing={playing} onToggle={onToggle} disabled={disabled} />
					{onStep && (
						<StepButton
							direction={1}
							disabled={disabled}
							className={stepClass}
							onStep={() => {
								onStep(1);
							}}
						/>
					)}
					{around && <div className="hidden @max-[560px]/player:flex">{around[1]}</div>}
				</div>
				<div className="-me-2 flex min-w-0 items-center justify-end gap-0.5 @max-[360px]/player:gap-0">
					{children}
				</div>
			</div>
		</div>
	);
}

/**
 * The player's bar bound to the shared player, with the volume on the left. A position bar joins
 * it where no timeline below does that job.
 */
export function PlayerControls({
	children,
	time,
	fit,
	seek = true,
	frameRate = 30,
	around,
}: {
	children?: ReactNode;
	time?: ReactNode;
	fit?: ReactNode;
	around?: [ReactNode, ReactNode];
	/** Shows the position bar; left out over a timeline, whose playhead already does it. */
	seek?: boolean;
	frameRate?: number;
}) {
	const playing = usePlayback((state) => state.playing);
	const toggle = usePlayback((state) => state.toggle);
	return (
		<div className="grid min-w-0 gap-1">
			{seek && <SeekBar />}
			<PlayerBar
				time={time}
				fit={fit}
				playing={playing}
				onToggle={toggle}
				around={around}
				onStep={(direction) => {
					const playback = usePlayback.getState();
					playback.pause();
					playback.seek(Math.max(0, playback.time + direction / frameRate));
				}}
			>
				{children}
			</PlayerBar>
		</div>
	);
}

/**
 * The picture of the playing file, contained in `size` and drawn by the shared player, with
 * whatever the editor lays on top (subtitles). Shows black while nothing plays.
 */
export function PlayerPicture({ width, height, children }: { width: number; height: number; children?: ReactNode }) {
	const player = usePlayback((state) => state.player);
	const video = usePlayback((state) => state.details?.video ?? null);
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || !player || !video || width === 0) return;
		const ratio = Math.min(window.devicePixelRatio || 1, 2);
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(height * ratio);
		return player.attach(canvas);
	}, [player, video, width, height]);

	return (
		<div
			className="stage-picture absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 overflow-hidden bg-black"
			style={{ width, height }}
		>
			{video && <canvas ref={canvasRef} className="absolute inset-0 size-full" />}
			{children}
		</div>
	);
}
