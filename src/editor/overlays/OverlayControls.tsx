import { ArrowDownToLine, ArrowUpToLine, Copy, Trash2 } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { Section } from '@/editor/panel-parts';
import { formatPercent } from '@/lib/format';
import { m } from '@/paraglide/messages.js';
import { Button, IconButton } from '@/ui/Button';
import { ColorPopover } from '@/ui/ColorPopover';
import { FieldRow, Slider, Switch, TimeField } from '@/ui/fields';
import { type OverlayEditing, type OverlayTiming, placeOverlay, useOverlaySelection } from './editing';
import { duplicate, type Overlay, SWATCHES } from './model';

/** A button that stays pressed: bold, italic, alignment. */
export function Toggle({
	label,
	pressed,
	onClick,
	children,
}: {
	label: string;
	pressed: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<IconButton
			label={label}
			aria-pressed={pressed}
			onClick={onClick}
			className="aria-pressed:bg-ed-soft aria-pressed:text-ed-text"
		>
			{children}
		</IconButton>
	);
}

/** A few colours in one click, and the chooser for any other. */
export function ColorPicker({
	label,
	value,
	onChange,
}: {
	label: string;
	value: string;
	onChange: (color: string) => void;
}) {
	const current = value.slice(0, 7).toLowerCase();
	return (
		<div className="grid gap-2">
			<span className="text-sm text-fg-muted">{label}</span>
			<div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-1.5">
				{SWATCHES.map((swatch) => (
					<button
						key={swatch}
						type="button"
						role="radio"
						aria-checked={current === swatch}
						aria-label={swatch}
						data-tip={swatch}
						onClick={() => {
							onChange(swatch);
						}}
						style={{ background: swatch }}
						className="ease-out x-touch-target relative size-7 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)] transition-transform duration-200 motion-safe:hover:scale-110 aria-checked:shadow-[0_0_0_2px_var(--x-bg),0_0_0_4px_var(--ed)] motion-reduce:transition-none"
					/>
				))}
				<ColorPopover
					label={m.color_other()}
					value={current}
					onChange={onChange}
					// x-lint-ignore raw-colour: a colour wheel
					className={`ease-out size-7 rounded-full bg-[conic-gradient(#ff3b30,#ffe14d,#34c759,#00c7be,#0a84ff,#bf5af2,#ff3b30)] shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)] transition-transform duration-200 motion-safe:hover:scale-110 aria-expanded:shadow-[0_0_0_2px_var(--x-bg),0_0_0_4px_var(--ed)] ${SWATCHES.includes(current) ? '' : 'shadow-[0_0_0_2px_var(--x-bg),0_0_0_4px_var(--ed)]'}`}
				>
					{!SWATCHES.includes(current) && (
						<span
							// x-lint-ignore raw-colour: a ring that stands out on any colour of the wheel
							className="m-auto block size-3.5 rounded-full shadow-[0_0_0_2px_#fff]"
							style={{ background: current }}
							aria-hidden="true"
						/>
					)}
				</ColorPopover>
			</div>
		</div>
	);
}

/** Length an overlay first shows for when limited to a part of the video, from the playhead. */
const FIRST_SPAN = 3;

/** When the overlay shows over a video: all along, or between two times. */
function Timing({ editing, overlay, timing }: { editing: OverlayEditing; overlay: Overlay; timing: OverlayTiming }) {
	const ids = { start: useId(), end: useId() };
	const { duration, playhead } = timing;
	const span = overlay.span ?? null;
	const setSpan = (next: { start: number; end: number } | null) => {
		editing.apply(placeOverlay(overlay.id, { span: next }));
	};
	return (
		<Section title={m.overlay_timing()}>
			<Switch
				label={m.overlay_whole_video()}
				checked={span === null}
				onChange={(whole) => {
					if (whole) setSpan(null);
					else {
						const start = Math.min(playhead(), Math.max(0, duration - FIRST_SPAN));
						setSpan({ start, end: Math.min(duration, start + FIRST_SPAN) });
					}
				}}
			/>
			{span && (
				<div className="grid gap-2.5">
					<FieldRow label={m.overlay_from()} htmlFor={ids.start}>
						<TimeField
							id={ids.start}
							value={span.start}
							min={0}
							max={span.end}
							onCommit={(start) => {
								setSpan({ ...span, start });
							}}
						/>
					</FieldRow>
					<FieldRow label={m.overlay_to()} htmlFor={ids.end}>
						<TimeField
							id={ids.end}
							value={span.end}
							min={span.start}
							max={duration}
							onCommit={(end) => {
								setSpan({ ...span, end });
							}}
						/>
					</FieldRow>
					<div className="grid grid-cols-2 gap-2">
						<Button
							onClick={() => {
								// Past the end, the end moves along.
								const start = playhead();
								setSpan({
									start,
									end: start < span.end ? span.end : Math.min(duration, start + FIRST_SPAN),
								});
							}}
						>
							{m.overlay_from_here()}
						</Button>
						<Button
							onClick={() => {
								// Before the start, the start moves along.
								const end = playhead();
								setSpan({ start: end > span.start ? span.start : Math.max(0, end - FIRST_SPAN), end });
							}}
						>
							{m.overlay_to_here()}
						</Button>
					</div>
				</div>
			)}
		</Section>
	);
}

/** Size, angle, opacity and order of the selected overlay, and removing or copying it. */
export function Arrange({ editing, overlay }: { editing: OverlayEditing; overlay: Overlay }) {
	const select = useOverlaySelection((state) => state.select);
	const index = editing.overlays.findIndex((candidate) => candidate.id === overlay.id);
	const place = (change: Parameters<typeof placeOverlay>[1]) => {
		editing.preview(placeOverlay(overlay.id, change));
	};
	const move = (to: number) => {
		editing.apply((list) => {
			const next = list.filter((candidate) => candidate.id !== overlay.id);
			next.splice(to, 0, overlay);
			return next;
		});
	};
	return (
		<>
			<Section title={m.overlay_arrange()}>
				<Slider
					label={m.overlay_size()}
					value={Math.round(overlay.size * 100)}
					min={1}
					max={150}
					defaultValue={Math.round(overlay.size * 100)}
					format={(value) => formatPercent(value)}
					onChange={(value) => {
						place({ size: value / 100 });
					}}
					onEnd={editing.settle}
				/>
				{overlay.kind !== 'zone' && (
					<Slider
						label={m.overlay_rotation()}
						value={Math.round(overlay.rotation)}
						min={-180}
						max={180}
						format={(value) => `${value}°`}
						onChange={(rotation) => {
							place({ rotation });
						}}
						onEnd={editing.settle}
					/>
				)}
				{overlay.kind !== 'zone' && (
					<Slider
						label={m.overlay_opacity()}
						value={Math.round(overlay.opacity * 100)}
						min={0}
						max={100}
						defaultValue={100}
						format={(value) => formatPercent(value)}
						onChange={(value) => {
							place({ opacity: value / 100 });
						}}
						onEnd={editing.settle}
					/>
				)}
				<div className="flex gap-1">
					<IconButton
						label={m.overlay_front()}
						disabled={index === editing.overlays.length - 1}
						onClick={() => {
							move(editing.overlays.length - 1);
						}}
					>
						<ArrowUpToLine className="size-5" />
					</IconButton>
					<IconButton
						label={m.overlay_back()}
						disabled={index === 0}
						onClick={() => {
							move(0);
						}}
					>
						<ArrowDownToLine className="size-5" />
					</IconButton>
					<IconButton
						label={m.overlay_duplicate()}
						onClick={() => {
							const copy = duplicate(overlay);
							editing.apply((list) => [...list, copy]);
							select(copy.id);
						}}
					>
						<Copy className="size-5" />
					</IconButton>
					<IconButton
						label={m.overlay_delete()}
						onClick={() => {
							editing.apply((list) => list.filter((candidate) => candidate.id !== overlay.id));
							select(null);
						}}
						className="ms-auto"
					>
						<Trash2 className="size-5" />
					</IconButton>
				</div>
			</Section>
			{editing.timing && <Timing editing={editing} overlay={overlay} timing={editing.timing} />}
		</>
	);
}
