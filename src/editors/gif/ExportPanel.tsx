import { Check } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { ItemStatus } from '@/editor/BatchList';
import { PanelTitle } from '@/editor/EditorLayout';
import { ExportAnnounce } from '@/editor/ExportAnnounce';
import { FormatGroups } from '@/editor/FormatGroups';
import { Group } from '@/editor/panel-parts';
import { fitRatio } from '@/editor/picture/crop';
import { orientedSize } from '@/editor/picture/document';
import { useExportRunner } from '@/editor/use-export-runner';
import { formatBytes } from '@/lib/format';
import { type FileDestination, openFileDestination } from '@/media/file-destination';
import { outputName, saveFile } from '@/media/save';
import type { BatchFile } from '@/media/session';
import { m } from '@/paraglide/messages.js';
import { Button } from '@/ui/Button';
import { FieldRow, OptionList, Select, Slider, Switch } from '@/ui/fields';
import { exportGifBatch } from './batch-export';
import type { GifEngine } from './engine';
import { browserEncodesWebp, copyBlocker, exportLayout, exportWithinLimit, FORMAT_FILES, videoCodec } from './export';
import { GIF_PRESET_GROUPS, GIF_PRESETS, type GifPreset } from './presets';
import { type AnimationFormat, useGifDoc, useGifEditor } from './store';

/** Size limits offered: what chats, forums and mail commonly accept. */
const SIZE_LIMITS = [25_000_000, 15_000_000, 10_000_000, 8_000_000, 5_000_000, 2_000_000, 1_000_000];

const FORMATS: { value: AnimationFormat; label: () => string }[] = [
	{ value: 'gif', label: () => 'GIF' },
	{ value: 'apng', label: () => 'APNG' },
	{ value: 'webp', label: () => 'WebP' },
	{ value: 'video', label: () => m.anim_video() },
	{ value: 'frames', label: () => m.anim_frames() },
];

/** What this browser can encode: WebP itself, and H.264 for video. Both change a note, not a choice. */
function useEncoders(width: number, height: number): { webp: boolean; h264: boolean } {
	const [encoders, setEncoders] = useState({ webp: true, h264: true });
	useEffect(() => {
		let active = true;
		void Promise.all([browserEncodesWebp(), videoCodec(width, height)]).then(([webp, codec]) => {
			if (active) setEncoders({ webp, h264: codec === 'avc' });
		});
		return () => {
			active = false;
		};
	}, [width, height]);
	return encoders;
}

export function ExportPanel({ engine, isGif }: { engine: GifEngine; isGif: boolean }) {
	const doc = useGifDoc();
	const settings = useGifEditor((state) => state.exportSettings);
	const setExport = useGifEditor((state) => state.setExport);
	const loopId = useId();
	const limitId = useId();
	const source = engine.source;
	const width = source?.width ?? 1;
	const height = source?.height ?? 1;
	const output = exportLayout(doc, { width, height }, settings);
	const encoders = useEncoders(output.width, output.height);
	const blocker = source ? copyBlocker(doc, settings, source, isGif) : 'source';
	const copying = settings.mode === 'copy' && blocker === null;
	const note =
		settings.format === 'webp' && !encoders.webp
			? m.webp_lossless_note()
			: settings.format === 'video' && !encoders.h264
				? m.video_webm_note()
				: null;

	return (
		<>
			<PanelTitle>{m.export()}</PanelTitle>

			<div className="grid gap-2">
				<OptionList
					label={m.export_encoding()}
					value={copying ? 'copy' : 'encode'}
					options={[
						{
							value: 'copy',
							label: m.encoding_copy(),
							detail: 'GIF',
							disabled: blocker !== null,
							reason:
								blocker === 'frames'
									? m.encoding_copy_frames()
									: blocker === 'source'
										? m.encoding_copy_not_gif()
										: undefined,
						},
						{ value: 'encode', label: m.encoding_convert() },
					]}
					onChange={(mode) => {
						setExport({ mode });
					}}
				/>
			</div>

			{/* Only when converting: keeping the original has nothing to set but its loop. */}
			{!copying && (
				<div className="grid gap-6">
					<div className="grid gap-2">
						<OptionList
							label={m.export_format()}
							value={settings.format}
							options={FORMATS.map((option) => ({
								value: option.value,
								label: option.label(),
								detail:
									option.value === 'video'
										? encoders.h264 && !settings.alpha
											? '.mp4'
											: '.webm'
										: `.${FORMAT_FILES[option.value].extension}`,
							}))}
							onChange={(value) => {
								setExport({ format: value });
							}}
						/>
						{note && <p className="text-small text-ed-text font-medium">{note}</p>}
					</div>

					<div className="grid gap-4">
						{settings.format !== 'apng' && settings.format !== 'frames' && (
							<Slider
								label={m.export_quality()}
								value={settings.quality}
								min={1}
								max={100}
								defaultValue={90}
								format={String}
								onChange={(quality) => {
									setExport({ quality });
								}}
								onEnd={() => {}}
							/>
						)}
						{settings.format === 'gif' && (
							<Slider
								label={m.gif_compression()}
								value={settings.compression}
								min={0}
								max={100}
								defaultValue={0}
								format={String}
								onChange={(compression) => {
									setExport({ compression });
								}}
								onEnd={() => {}}
							/>
						)}
						{settings.format === 'gif' && (
							<Switch
								label={m.gif_dither()}
								checked={settings.dither}
								onChange={(dither) => {
									setExport({ dither });
								}}
							/>
						)}
						{settings.format === 'video' && (
							<Switch
								label={m.video_alpha()}
								checked={settings.alpha}
								onChange={(alpha) => {
									setExport({ alpha });
								}}
							/>
						)}
						<div className="grid gap-1.5">
							<FieldRow label={m.max_size()} htmlFor={limitId}>
								<Select
									id={limitId}
									value={String(settings.maxBytes ?? 'none')}
									options={[
										{ value: 'none', label: m.max_size_none() },
										...SIZE_LIMITS.map((bytes) => ({
											value: String(bytes),
											label: formatBytes(bytes),
										})),
									]}
									onChange={(value) => {
										setExport({ maxBytes: value === 'none' ? null : Number(value) });
									}}
								/>
							</FieldRow>
						</div>
					</div>
				</div>
			)}

			{(copying || (settings.format !== 'video' && settings.format !== 'frames')) && (
				<FieldRow label={m.loop()} htmlFor={loopId}>
					<Select
						id={loopId}
						value={String(settings.repeat)}
						options={[
							{ value: '0', label: m.loop_forever() },
							{ value: '-1', label: m.loop_once() },
							// The source's own count, when it is none of the usual ones.
							...[...new Set([2, 3, 5, settings.repeat + 1])]
								.filter((count) => count > 1)
								.toSorted((a, b) => a - b)
								.map((count) => ({ value: String(count - 1), label: m.loop_times({ count }) })),
						]}
						onChange={(value) => {
							setExport({ repeat: Number(value) });
						}}
					/>
				</FieldRow>
			)}

			{/* Last, folded: a shortcut that sets the above for a platform. */}
			<Group title={m.export_platform()} defaultOpen={settings.preset !== null}>
				<GifPlatformFormats engine={engine} />
			</Group>
		</>
	);
}

export function ExportFooter({
	engine,
	file,
	isGif,
	batch,
	onStatus,
	onRunning,
}: {
	engine: GifEngine;
	file: File;
	isGif: boolean;
	/** Set in batch mode: every file is exported with the same settings. */
	batch: BatchFile[] | null;
	onStatus: (id: number, status: ItemStatus | null) => void;
	onRunning: (running: boolean) => void;
}) {
	const doc = useGifDoc();
	const settings = useGifEditor((state) => state.exportSettings);
	const runner = useExportRunner();
	const [retry, setRetry] = useState<number | null>(null);
	const [fit, setFit] = useState<{ width: number; size: number; fits: boolean } | null>(null);
	const [exported, setExported] = useState(0);

	const runBatch = async (items: BatchFile[]) => {
		let destination: FileDestination;
		try {
			destination = await openFileDestination('pictures', 'vixely-animations.zip');
		} catch {
			return;
		}
		for (const item of items) onStatus(item.id, null);
		const signal = runner.begin();
		onRunning(true);
		try {
			const count = await exportGifBatch({
				items,
				settings,
				destination,
				signal,
				onStatus,
				onProgress: runner.setProgress,
			});
			setExported(count);
			runner.finish(signal.aborted ? 'idle' : count > 0 ? 'saved' : 'failed');
		} catch {
			runner.finish('failed');
		} finally {
			onRunning(false);
		}
	};

	const run = async () => {
		if (batch) {
			await runBatch(batch);
			return;
		}
		const source = engine.source;
		if (!source) return;
		const signal = runner.begin();
		setRetry(null);
		setFit(null);
		try {
			const { blob, fittedWidth, fits } = await exportWithinLimit(
				{ file, isGif, source, doc, settings, signal, onProgress: runner.setProgress },
				(width) => {
					setRetry(width);
					runner.setProgress(0);
				},
			);
			if (fittedWidth !== null) setFit({ width: fittedWidth, size: blob.size, fits });
			const extension =
				blob.type === 'video/webm'
					? 'webm'
					: FORMAT_FILES[
							copyBlocker(doc, settings, source, isGif) === null && settings.mode === 'copy'
								? 'gif'
								: settings.format
						].extension;
			const saved = await saveFile(blob, outputName(file.name, extension));
			runner.finish(saved ? 'saved' : 'idle');
		} catch (error) {
			runner.finish(error instanceof DOMException && error.name === 'AbortError' ? 'idle' : 'failed');
		}
	};

	const { status, progress } = runner;

	const label = () => {
		if (status === 'saving' && batch) return m.exporting_percent({ percent: Math.floor((progress ?? 1) * 100) });
		if (status === 'saving') {
			if (retry !== null) return m.exporting_retry({ width: retry });
			return progress === null ? m.encoding_gif() : m.exporting_frames({ percent: Math.floor(progress * 100) });
		}
		if (status === 'saved') {
			return (
				<>
					<Check size={17} strokeWidth={2.4} aria-hidden="true" />
					{batch ? m.batch_saved_audio({ count: exported }) : m.saved()}
				</>
			);
		}
		if (batch) return m.export_batch_audio_button({ count: batch.length });
		const source = engine.source;
		const copying =
			source !== null && settings.mode === 'copy' && copyBlocker(doc, settings, source, isGif) === null;
		const name = copying
			? 'GIF'
			: settings.format === 'video'
				? m.anim_video()
				: settings.format === 'frames'
					? m.anim_frames()
					: settings.format.toUpperCase().replace('WEBP', 'WebP');
		return m.export_as({ format: name });
	};

	return (
		<>
			{status === 'saving' && (
				<div className="bg-sunken-2 h-1 overflow-hidden rounded-full" aria-hidden="true">
					<div
						className={`bg-ed h-full origin-left transition-transform duration-200 ${progress === null ? 'animate-pulse' : ''}`}
						style={{ transform: `scaleX(${progress ?? 1})` }}
					/>
				</div>
			)}
			<div className="flex gap-2">
				<Button
					variant="primary"
					className="h-11 flex-1"
					onClick={() => void run()}
					disabled={!engine.source}
					busy={status === 'saving'}
				>
					{label()}
				</Button>
				{status === 'saving' && (
					<Button className="h-11" onClick={runner.cancel}>
						{m.stop()}
					</Button>
				)}
			</div>
			<ExportAnnounce status={status} />
			{status === 'failed' && (
				<p role="alert" className="text-small text-danger">
					{m.export_gif_failed()}
				</p>
			)}
			{fit && status !== 'saving' && (
				<p role="status" className={`text-small font-medium ${fit.fits ? 'text-ed-text' : 'text-danger'}`}>
					{fit.fits
						? m.size_fitted({ width: fit.width, size: formatBytes(settings.maxBytes ?? fit.size) })
						: m.size_unreachable({ width: fit.width, size: formatBytes(fit.size) })}
				</p>
			)}
		</>
	);
}

/**
 * What platforms ask for, one click each: the frame's width, a square crop for emotes and
 * stickers, the format and the size limit.
 */
function GifPlatformFormats({ engine }: { engine: GifEngine }) {
	const chosen = useGifEditor((state) => state.exportSettings.preset);
	const setExport = useGifEditor((state) => state.setExport);
	const apply = useGifEditor((state) => state.apply);
	const setAspect = useGifEditor((state) => state.setCropAspect);
	const { source } = engine;

	const choose = (preset: GifPreset) => {
		if (!source) return;
		apply((doc) => {
			const bounds = orientedSize(source, doc.picture.rotation);
			const crop = preset.square ? fitRatio({ x: 0, y: 0, ...bounds }, 1) : doc.picture.crop;
			// A video is sampled at the preset's rate; an animation keeps its own frames.
			return {
				...doc,
				picture: { ...doc.picture, crop },
				bands: null,
				fps: source.timing ? doc.fps : preset.fps,
			};
		});
		if (preset.square) setAspect('1:1');
		setExport({
			mode: 'encode',
			format: preset.format,
			width: preset.width,
			exact: null,
			maxBytes: preset.maxBytes,
			preset: preset.id,
		});
	};

	return (
		<FormatGroups
			groups={GIF_PRESET_GROUPS.map((group) => ({
				title: group.title(),
				logo: group.logo,
				choices: group.presets.map((preset) => ({
					id: preset.id,
					label: preset.label(),
					detail: `${preset.square ? `${preset.width} × ${preset.width}` : `${preset.width} px`} · ${FORMAT_FILES[preset.format].extension.toUpperCase()}${preset.maxBytes ? ` · ≤ ${formatBytes(preset.maxBytes)}` : ''}`,
					// Square, or the shape of the animation as it is.
					width: preset.square ? 1 : (source?.width ?? 16),
					height: preset.square ? 1 : (source?.height ?? 9),
				})),
			}))}
			chosen={chosen}
			onChoose={(id) => {
				const preset = GIF_PRESETS.find((item) => item.id === id);
				if (preset) choose(preset);
			}}
		/>
	);
}
