import { Droplets, Grid3x3 } from 'lucide-react';
import { useEffect } from 'react';
import { Section } from '@/editor/panel-parts';
import { formatPercent } from '@/lib/format';
import { m } from '@/paraglide/messages.js';
import { Slider, Switch } from '@/ui/fields';
import { type OverlayEditing, updateZone, useBrush } from './editing';
import {
	createShape,
	createSticker,
	type Overlay,
	type ShapeId,
	SHAPES,
	type ZoneEffect,
	type ZoneOverlay,
} from './model';
import { ColorPicker } from './OverlayControls';
import { STICKER_GROUPS } from './sticker-list';

const STICKER_GROUP_IDS: (keyof typeof STICKER_GROUPS)[] = [
	'faces',
	'hands',
	'hearts',
	'symbols',
	'nature',
	'food',
	'activities',
];

export const SHAPE_LABELS: Record<ShapeId, () => string> = {
	arrow: () => m.shape_arrow(),
	circle: () => m.shape_circle(),
	square: () => m.shape_square(),
	star: () => m.shape_star(),
	heart: () => m.shape_heart(),
	bubble: () => m.shape_bubble(),
};

export const SHAPE_ICONS: Record<ShapeId, string> = {
	arrow: 'M2 9h13V5l7 7-7 7v-4H2z',
	circle: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 3a6 6 0 1 1 0 12 6 6 0 0 1 0-12z',
	square: 'M3 3h18v18H3zm3 3v12h12V6z',
	star: 'M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4.5L5.5 21l2-7.5L2 9h7z',
	heart: 'M12 21C3 14 2 9 5 6s6-1 7 1c1-2 4-4 7-1s2 8-7 15z',
	bubble: 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10l-5 4v-4H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
};

const GROUP_LABELS: Record<keyof typeof STICKER_GROUPS, () => string> = {
	faces: () => m.stickers_faces(),
	hands: () => m.stickers_hands(),
	hearts: () => m.stickers_hearts(),
	symbols: () => m.stickers_symbols(),
	nature: () => m.stickers_nature(),
	food: () => m.stickers_food(),
	activities: () => m.stickers_activities(),
};

export function ShapePicker({ color, onAdd }: { color: string; onAdd: (overlay: Overlay) => void }) {
	return (
		<div className="grid grid-cols-6 gap-1.5">
			{SHAPES.map((id) => (
				<button
					key={id}
					type="button"
					aria-label={SHAPE_LABELS[id]()}
					data-tip={SHAPE_LABELS[id]()}
					onClick={() => {
						onAdd(createShape(id, color));
					}}
					className="bg-sunken hover:bg-sunken-2 text-fg-muted ease-spring grid aspect-square place-items-center rounded-md transition-transform duration-200 motion-safe:active:scale-95 motion-reduce:transition-none"
				>
					<svg viewBox="0 0 24 24" className="size-6" aria-hidden="true">
						<path d={SHAPE_ICONS[id]} fill="currentColor" fillRule="evenodd" />
					</svg>
				</button>
			))}
		</div>
	);
}

function emojiText(emoji: string): string {
	return String.fromCodePoint(...emoji.split('-').map((code) => Number.parseInt(code, 16)));
}

export function StickerPicker({ onAdd }: { onAdd: (overlay: Overlay) => void }) {
	return (
		<>
			{STICKER_GROUP_IDS.map((group) => (
				<Section key={group} title={GROUP_LABELS[group]()}>
					<div className="grid grid-cols-6 gap-1">
						{STICKER_GROUPS[group].map((emoji) => (
							<button
								key={emoji}
								type="button"
								aria-label={emojiText(emoji)}
								onClick={() => {
									onAdd(createSticker(emoji));
								}}
								className="hover:bg-sunken ease-spring grid aspect-square place-items-center rounded-md transition-transform duration-200 motion-safe:hover:scale-110 motion-safe:active:scale-95 motion-reduce:transition-none"
							>
								<img src={`/stickers/${emoji}.svg`} alt="" className="size-8" draggable={false} />
							</button>
						))}
					</div>
				</Section>
			))}
			<p className="text-caption text-fg-faint">{m.stickers_credit()}</p>
		</>
	);
}

const ZONE_EFFECTS: { id: ZoneEffect; label: () => string; icon: typeof Droplets }[] = [
	{ id: 'blur', label: () => m.zone_blur(), icon: Droplets },
	{ id: 'pixelate', label: () => m.zone_pixelate(), icon: Grid3x3 },
];

/** The two ways to hide a part of the picture, as tiles. */
export function ZoneEffects({
	value,
	onChoose,
	label,
}: {
	value: ZoneEffect | null;
	onChoose: (effect: ZoneEffect) => void;
	label: string;
}) {
	return (
		<div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-1.5">
			{ZONE_EFFECTS.map(({ id, label: name, icon: Icon }) => (
				<button
					key={id}
					type="button"
					role="radio"
					aria-checked={value === id}
					onClick={() => {
						onChoose(id);
					}}
					className="text-ui text-fg-muted hover:bg-sunken aria-checked:bg-ed-soft aria-checked:text-fg ease-spring flex h-11 items-center justify-center gap-2 rounded-md font-medium shadow-[inset_0_0_0_1px_var(--x-line-strong)] transition-[background-color,box-shadow,transform] duration-200 motion-safe:active:scale-[0.98] aria-checked:shadow-[inset_0_0_0_1.5px_var(--ed)] motion-reduce:transition-none"
				>
					<Icon size={18} aria-hidden="true" />
					{name()}
				</button>
			))}
		</div>
	);
}

/** Effect, strength and shape of the zone selected. */
export function ZoneSettings({ editing, zone }: { editing: OverlayEditing; zone: ZoneOverlay }) {
	return (
		<Section title={m.zone_effect()}>
			<ZoneEffects
				label={m.zone_effect()}
				value={zone.effect}
				onChoose={(effect) => {
					editing.apply(updateZone(zone.id, { effect }));
				}}
			/>
			<Slider
				label={m.zone_strength()}
				value={Math.round(zone.strength * 100)}
				min={0}
				max={100}
				defaultValue={50}
				format={(value) => formatPercent(value)}
				onChange={(value) => {
					editing.preview(updateZone(zone.id, { strength: value / 100 }));
				}}
				onEnd={editing.settle}
			/>
			<Switch
				label={m.zone_round()}
				checked={zone.round}
				onChange={(round) => {
					editing.apply(updateZone(zone.id, { round }));
				}}
			/>
		</Section>
	);
}

/** The brush's colour and size, while pressing on the picture draws. */
export function BrushSettings() {
	const color = useBrush((state) => state.color);
	const width = useBrush((state) => state.width);
	const set = useBrush((state) => state.set);
	useEffect(() => {
		set({ active: true });
		return () => {
			set({ active: false });
		};
	}, [set]);
	return (
		<div className="grid gap-4">
			<ColorPicker
				label={m.brush_color()}
				value={color}
				onChange={(next) => {
					set({ color: next });
				}}
			/>
			<Slider
				label={m.brush_width()}
				value={Math.round(width * 1000)}
				min={2}
				max={80}
				defaultValue={12}
				format={String}
				onChange={(value) => {
					set({ width: value / 1000 });
				}}
				onEnd={() => undefined}
			/>
		</div>
	);
}
