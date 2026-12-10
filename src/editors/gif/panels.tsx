import { useEffect, useId, useState } from 'react';
import { Radios } from 'xantoom-design/react';
import { PanelTitle } from '@/editor/EditorLayout';
import { Row } from '@/editor/facts';
import { FilePanel } from '@/editor/Inspector';
import { TrimRow } from '@/editor/KeptPanel';
import { Group, ResetButton, Section, SpeedChoices } from '@/editor/panel-parts';
import { decimal, formatFrameRate } from '@/lib/format';
import { type GifInfo, readGifInfo } from '@/media/gif-info';
import type { OpenedFile } from '@/media/session';
import { m } from '@/paraglide/messages.js';
import { FieldRow, Select, Slider } from '@/ui/fields';
import {
	type Direction,
	type FadeColor,
	FRAME_RATES,
	frameAt,
	frameLayout,
	NO_FADE,
	SPEEDS,
	setTrim,
} from './document';
import type { GifEngine } from './engine';
import { useGifDoc, useGifEditor } from './store';

export { ExportFooter, ExportPanel } from './ExportPanel';
export function TrimPanel({ engine }: { engine: GifEngine }) {
	const doc = useGifDoc();
	const apply = useGifEditor((state) => state.apply);
	// The source moment of the frame on screen, read when a button is pressed.
	const playheadSource = () => frameAt(engine.frames, useGifEditor.getState().playhead)?.source ?? 0;
	return (
		<>
			<PanelTitle
				action={
					<ResetButton
						disabled={doc.trim.start === 0 && doc.trim.end === doc.duration}
						onClick={() => {
							apply((current) => ({ ...current, trim: { start: 0, end: current.duration } }));
						}}
					/>
				}
			>
				{m.trim_title()}
			</PanelTitle>
			<div className="grid gap-3">
				<TrimRow
					label={m.trim_start()}
					value={doc.trim.start}
					max={doc.duration}
					hereLabel={m.trim_start_here()}
					onCommit={(start) => {
						apply((current) => setTrim(current, { ...current.trim, start }));
					}}
					onHere={() => {
						apply((current) => setTrim(current, { ...current.trim, start: playheadSource() }));
					}}
				/>
				<TrimRow
					label={m.trim_end()}
					value={doc.trim.end}
					max={doc.duration}
					hereLabel={m.trim_end_here()}
					onCommit={(end) => {
						apply((current) => setTrim(current, { ...current.trim, end }));
					}}
					onHere={() => {
						apply((current) => setTrim(current, { ...current.trim, end: playheadSource() }));
					}}
				/>
			</div>
			<SpeedSection animated={Boolean(engine.source?.timing)} />
			<FadeSection length={engine.length} />
		</>
	);
}

const FADE_COLORS: { value: FadeColor; label: () => string }[] = [
	{ value: 'black', label: () => m.color_black() },
	{ value: 'white', label: () => m.color_white() },
	{ value: 'transparent', label: () => m.color_transparent() },
];

/** Fades in from a colour at the start and out to it at the end. */
function FadeSection({ length }: { length: number }) {
	const doc = useGifDoc();
	const apply = useGifEditor((state) => state.apply);
	const preview = useGifEditor((state) => state.preview);
	const settle = useGifEditor((state) => state.settle);
	// Tenths of a second, at most half the animation each.
	const most = Math.max(1, Math.min(50, Math.floor((length / 2) * 10)));
	const slider = (edge: 'in' | 'out', label: string) => (
		<Slider
			label={label}
			value={Math.round(doc.fade[edge] * 10)}
			min={0}
			max={most}
			format={(tenths) => `${decimal(tenths / 10, 1)} s`}
			onChange={(tenths) => {
				preview((current) => ({ ...current, fade: { ...current.fade, [edge]: tenths / 10 } }));
			}}
			onEnd={settle}
		/>
	);
	return (
		<Group
			title={m.fade_title()}
			changed={doc.fade.in > 0 || doc.fade.out > 0}
			onReset={() => {
				apply((current) => ({ ...current, fade: NO_FADE }));
			}}
		>
			{slider('in', m.fade_in())}
			{slider('out', m.fade_out())}
			<Radios
				hideLegend
				legend={m.fade_color()}
				value={doc.fade.color}
				options={FADE_COLORS.map((color) => ({ value: color.value, label: color.label() }))}
				onChange={(color) => {
					apply((current) => ({ ...current, fade: { ...current.fade, color } }));
				}}
			/>
		</Group>
	);
}

const BAND_SHAPES = ['1:1', '4:5', '9:16', '16:9', '21:9'] as const;

const BAND_COLORS: { value: string; label: () => string; color: string | null }[] = [
	{ value: 'black', label: () => m.color_black(), color: '#000000' },
	{ value: 'white', label: () => m.color_white(), color: '#ffffff' },
	{ value: 'transparent', label: () => m.color_transparent(), color: null },
];

function ratioOf(aspect: string): number {
	const [w = 1, h = 1] = aspect.split(':').map(Number);
	return w / h;
}

/**
 * Bands around the picture to give the frame another shape without cutting anything: a square
 * for a sticker, a tall frame for a story.
 */
export function BandsSection({ width, height }: { width: number; height: number }) {
	const doc = useGifDoc();
	const apply = useGifEditor((state) => state.apply);
	const shapeId = useId();
	const colorId = useId();
	const current = doc.bands;
	const shape = current ? (BAND_SHAPES.find((id) => ratioOf(id) === current.ratio) ?? 'none') : 'none';
	const colour = current ? (BAND_COLORS.find((option) => option.color === current.color)?.value ?? 'black') : 'black';
	const layout = frameLayout(doc, { width, height }, null);
	return (
		<Section title={m.bands_title()}>
			<FieldRow label={m.bands_shape()} htmlFor={shapeId}>
				<Select
					id={shapeId}
					value={shape}
					options={[
						{ value: 'none', label: m.bands_none() },
						...BAND_SHAPES.map((id) => ({ value: id, label: id })),
					]}
					onChange={(value) => {
						apply((doc) => ({
							...doc,
							bands:
								value === 'none'
									? null
									: { ratio: ratioOf(value), color: doc.bands ? doc.bands.color : '#000000' },
						}));
					}}
				/>
			</FieldRow>
			{current && (
				<FieldRow label={m.bands_color()} htmlFor={colorId}>
					<Select
						id={colorId}
						value={colour}
						options={BAND_COLORS.map((option) => ({ value: option.value, label: option.label() }))}
						onChange={(value) => {
							const color = BAND_COLORS.find((option) => option.value === value)?.color ?? null;
							apply((doc) => ({ ...doc, bands: doc.bands && { ...doc.bands, color } }));
						}}
					/>
				</FieldRow>
			)}
			{current && (
				<p className="text-xs text-fg-faint x-tabular">
					{layout.width} × {layout.height} px
				</p>
			)}
		</Section>
	);
}

const SKIPS = [1, 2, 3, 4];

const DIRECTIONS: { value: Direction; label: () => string }[] = [
	{ value: 'forward', label: () => m.direction_forward() },
	{ value: 'reverse', label: () => m.direction_reverse() },
	{ value: 'pingpong', label: () => m.direction_pingpong() },
];

/** Faster or slower, forwards or back, at a frame rate of choice: a part of the trim panel. */
function SpeedSection({ animated }: { animated: boolean }) {
	const doc = useGifDoc();
	const apply = useGifEditor((state) => state.apply);
	const rateId = useId();
	const skipId = useId();
	const changed = doc.speed !== 1 || doc.direction !== 'forward' || doc.skip !== 1 || (animated && doc.fps !== null);

	return (
		<Group
			title={m.tool_speed()}
			changed={changed}
			onReset={() => {
				apply((current) => ({
					...current,
					speed: 1,
					direction: 'forward',
					skip: 1,
					fps: animated ? null : current.fps,
				}));
			}}
		>
			<SpeedChoices
				speeds={SPEEDS}
				value={doc.speed}
				onChange={(choice) => {
					apply((current) => ({ ...current, speed: choice }));
				}}
			/>
			<Radios
				hideLegend
				legend={m.direction()}
				value={doc.direction}
				options={DIRECTIONS.map((direction) => ({ value: direction.value, label: direction.label() }))}
				onChange={(direction) => {
					apply((current) => ({ ...current, direction }));
				}}
			/>
			<FieldRow label={m.info_frame_rate()} htmlFor={rateId}>
				<Select
					id={rateId}
					value={doc.fps === null ? 'original' : String(doc.fps)}
					options={[
						...(animated ? [{ value: 'original', label: m.fps_original() }] : []),
						...FRAME_RATES.map((rate) => ({ value: String(rate), label: `${rate} fps` })),
					]}
					onChange={(value) => {
						apply((current) => ({ ...current, fps: value === 'original' ? null : Number(value) }));
					}}
				/>
			</FieldRow>
			<FieldRow label={m.skip_frames()} htmlFor={skipId}>
				<Select
					id={skipId}
					value={String(doc.skip)}
					options={SKIPS.map((skip) => ({
						value: String(skip),
						label: skip === 1 ? m.skip_none() : m.skip_one_in({ count: skip }),
					}))}
					onChange={(value) => {
						apply((current) => ({ ...current, skip: Number(value) }));
					}}
				/>
			</FieldRow>
		</Group>
	);
}

const gifInfoCache = new WeakMap<File, GifInfo | null>();

/** The file's details, and for an animation, how its frames are timed and, for a GIF, coloured. */
export function GifInfoPanel({ engine, opened }: { engine: GifEngine; opened: OpenedFile | null }) {
	const [info, setInfo] = useState<GifInfo | null>(() =>
		opened?.file && opened.format === 'gif' ? (gifInfoCache.get(opened.file) ?? null) : null,
	);
	const file = opened?.file ?? null;
	const isGif = opened?.format === 'gif';
	useEffect(() => {
		if (!file || !isGif) {
			setInfo(null);
			return;
		}
		if (gifInfoCache.has(file)) {
			setInfo(gifInfoCache.get(file) ?? null);
			return;
		}
		setInfo(null);
		let live = true;
		void file.arrayBuffer().then((buffer) => {
			const parsed = readGifInfo(new Uint8Array(buffer));
			gifInfoCache.set(file, parsed);
			if (live) setInfo(parsed);
		});
		return () => {
			live = false;
		};
	}, [file, isGif]);
	const timing = engine.source?.timing ?? null;
	const delays = timing?.map((frame) => Math.round(frame.duration * 1000)) ?? [];
	const total = timing ? timing.reduce((sum, frame) => sum + frame.duration, 0) : 0;
	const rows: [string, string][] = [];
	if (timing && delays.length > 0) {
		let minDelay = delays[0] ?? 0;
		let maxDelay = minDelay;
		for (let i = 1; i < delays.length; i++) {
			const delay = delays[i] ?? 0;
			if (delay < minDelay) minDelay = delay;
			if (delay > maxDelay) maxDelay = delay;
		}
		rows.push(
			[m.analysis_frames(), String(delays.length)],
			[
				m.analysis_delays(),
				minDelay === maxDelay ? `${minDelay} ms` : m.analysis_delay_range({ min: minDelay, max: maxDelay }),
			],
			[m.analysis_rate(), formatFrameRate(delays.length / Math.max(total, 1e-3)).replace(' fps', '')],
		);
	}
	if (info) {
		rows.push(
			[m.analysis_palette(), String(info.globalColors)],
			...(info.localPalettes > 0
				? [[m.analysis_palette_local(), String(info.localPalettes)] as [string, string]]
				: []),
			[m.analysis_transparency(), info.transparent ? m.yes() : m.no()],
			[
				m.loop(),
				info.loops === null
					? m.loop_once()
					: info.loops === 0
						? m.loop_forever()
						: m.loop_times({ count: info.loops + 1 }),
			],
		);
		// Browsers show delays under 20 ms as 100 ms.
		const slowed = info.delays.filter((delay) => delay < 20).length;
		if (slowed > 0) rows.push([m.analysis_slowed(), String(slowed)]);
	}
	return (
		<>
			<FilePanel opened={opened} />
			{rows.length > 0 && (
				<Section title={m.analysis_title()}>
					<dl className="grid gap-2">
						{rows.map(([label, value]) => (
							<Row key={label} label={label} value={value} />
						))}
					</dl>
				</Section>
			)}
		</>
	);
}
