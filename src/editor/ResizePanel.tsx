import { Link2, Unlink2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Radios } from 'xantoom-design/react';
import type { Size } from '@/editor/picture/document';
import type { Sampling } from '@/editor/picture/renderer';
import { m } from '@/paraglide/messages.js';
import { IconButton } from '@/ui/Button';
import { NumberField } from '@/ui/fields';
import { PanelTitle } from './EditorLayout';
import { ResetButton, Section } from './panel-parts';
import { ScaleChoices } from './ResizeParts';

interface SharedResizePanelProps {
	/** Unresized dimensions (after crop/rotation). */
	natural: Size;
	/** Effective output dimensions right now. */
	current: Size;
	/** Whether neither exact size nor preset step is set. */
	untouched: boolean;
	/** Maximum allowed side in pixels. */
	maxSide: number;
	sampling: Sampling;
	onSetSize: (size: Size) => void;
	onOriginal: () => void;
	onReset: () => void;
	onSampling: (sampling: Sampling) => void;
	/** Editor-specific common size choices (steps or widths). */
	common: ReactNode;
}

/**
 * Shared resize panel used by both the image and GIF editors: scale buttons, linked width/height
 * inputs, editor-specific common size presets, and scaling filter choice.
 */
export function SharedResizePanel({
	natural,
	current,
	untouched,
	maxSide,
	sampling,
	onSetSize,
	onOriginal,
	onReset,
	onSampling,
	common,
}: SharedResizePanelProps) {
	const [linked, setLinked] = useState(true);
	const scale = untouched ? 100 : Math.round((current.width / natural.width) * 100);

	const setWidth = (width: number) => {
		const height = linked ? Math.max(1, Math.round((width * current.height) / current.width)) : current.height;
		onSetSize({ width, height: Math.min(height, maxSide) });
	};
	const setHeight = (height: number) => {
		const width = linked ? Math.max(1, Math.round((height * current.width) / current.height)) : current.width;
		onSetSize({ width: Math.min(width, maxSide), height });
	};
	const scaleTo = (percent: number) => {
		onSetSize({
			width: Math.min(maxSide, Math.max(1, Math.round((natural.width * percent) / 100))),
			height: Math.min(maxSide, Math.max(1, Math.round((natural.height * percent) / 100))),
		});
	};

	return (
		<>
			<PanelTitle action={<ResetButton disabled={untouched && sampling === 'smooth'} onClick={onReset} />}>
				{m.tool_resize()}
			</PanelTitle>

			<Section title={m.resize_dimensions()}>
				<ScaleChoices scale={scale} untouched={untouched} onScale={scaleTo} onOriginal={onOriginal} />
				<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
					<div className="grid gap-2">
						<label className="grid grid-cols-[minmax(min-content,1fr)_minmax(112px,136px)] items-center gap-2">
							<span className="text-sm text-fg-muted">{m.field_width()}</span>
							<NumberField value={current.width} unit="px" min={1} max={maxSide} onCommit={setWidth} />
						</label>
						<label className="grid grid-cols-[minmax(min-content,1fr)_minmax(112px,136px)] items-center gap-2">
							<span className="text-sm text-fg-muted">{m.field_height()}</span>
							<NumberField value={current.height} unit="px" min={1} max={maxSide} onCommit={setHeight} />
						</label>
					</div>
					<IconButton
						label={m.size_link()}
						aria-pressed={linked}
						onClick={() => {
							setLinked((value) => !value);
						}}
					>
						{linked ? <Link2 className="size-5" /> : <Unlink2 className="size-5" />}
					</IconButton>
				</div>
			</Section>

			{common}

			<Section title={m.resize_sampling()}>
				<Radios
					hideLegend
					legend={m.resize_sampling()}
					value={sampling}
					options={[
						{ value: 'smooth', label: m.sampling_smooth(), detail: m.sampling_smooth_detail() },
						{ value: 'pixel', label: m.sampling_pixel(), detail: m.sampling_pixel_detail() },
					]}
					onChange={onSampling}
				/>
			</Section>
		</>
	);
}
