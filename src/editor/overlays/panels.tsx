import {
	Brush,
	ChevronLeft,
	ChevronRight,
	Droplets,
	Grid3x3,
	ScanFace,
	Shapes,
	Smile,
	Trash2,
	Type,
} from 'lucide-react';
import { type ReactNode, type RefObject, useState } from 'react';
import { PanelTitle } from '@/editor/EditorLayout';
import { Section } from '@/editor/panel-parts';
import { formatClock } from '@/lib/format';
import { m } from '@/paraglide/messages.js';
import { IconButton } from '@/ui/Button';
import { Switch } from '@/ui/fields';
import { type OverlayEditing, updateShape, useOverlaySelection } from './editing';
import { createText, createZone, type Overlay, type TextStyleId } from './model';
import { Arrange, ColorPicker } from './OverlayControls';
import {
	BrushSettings,
	SHAPE_ICONS,
	SHAPE_LABELS,
	ShapePicker,
	StickerPicker,
	ZoneEffects,
	ZoneSettings,
} from './Pickers';
import { STYLE_Y, TextSettings, TextStyles } from './TextSettings';

/** A layer's picture in the list: its text in its font, its emoji or its shape. */
function LayerThumb({ overlay }: { overlay: Overlay }) {
	if (overlay.kind === 'sticker') {
		return <img src={`/stickers/${overlay.emoji}.svg`} alt="" className="size-6" draggable={false} />;
	}
	if (overlay.kind === 'shape') {
		return (
			<svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
				<path d={SHAPE_ICONS[overlay.shape]} fill={overlay.color} fillRule="evenodd" />
			</svg>
		);
	}
	if (overlay.kind === 'zone') {
		const Icon = overlay.effect === 'blur' ? Droplets : Grid3x3;
		return <Icon className="text-fg-muted size-4.5" aria-hidden="true" />;
	}
	if (overlay.kind === 'drawing') {
		return <Brush className="size-4.5" style={{ color: overlay.strokes[0]?.color }} aria-hidden="true" />;
	}
	return <Type className="text-fg-muted size-4.5" aria-hidden="true" />;
}

function layerName(overlay: Overlay): string {
	if (overlay.kind === 'text') return overlay.text.split('\n')[0] || m.tool_text();
	if (overlay.kind === 'shape') return SHAPE_LABELS[overlay.shape]();
	if (overlay.kind === 'zone') return overlay.effect === 'blur' ? m.layers_zone_blur() : m.layers_zone_pixelate();
	if (overlay.kind === 'drawing') return m.layers_drawing();
	return m.layers_add_sticker();
}

/**
 * Every layer, the front one first: pressing one selects it, dragging it moves it in front of or
 * behind the others.
 */
function LayerList({ editing }: { editing: OverlayEditing }) {
	const selectedId = useOverlaySelection((state) => state.selected);
	const select = useOverlaySelection((state) => state.select);
	const [dragged, setDragged] = useState<string | null>(null);
	const [over, setOver] = useState<number | null>(null);
	const front = editing.overlays.toReversed();
	const moveTo = (id: string, position: number) => {
		editing.apply((list) => {
			const moving = list.find((overlay) => overlay.id === id);
			if (!moving) return list;
			const reversed = list.toReversed().filter((overlay) => overlay.id !== id);
			reversed.splice(position, 0, moving);
			return reversed.toReversed();
		});
	};
	return (
		<ol aria-label={m.layers_list()} className="-mx-2 grid gap-0.5">
			{front.map((overlay, position) => (
				<li
					key={overlay.id}
					draggable
					onDragStart={(event) => {
						event.dataTransfer.effectAllowed = 'move';
						setDragged(overlay.id);
					}}
					onDragOver={(event) => {
						if (!dragged) return;
						event.preventDefault();
						setOver(position);
					}}
					onDrop={(event) => {
						event.preventDefault();
						if (dragged) moveTo(dragged, position);
						setDragged(null);
						setOver(null);
					}}
					onDragEnd={() => {
						setDragged(null);
						setOver(null);
					}}
					className={`relative ${dragged === overlay.id ? 'opacity-40' : ''} ${
						over === position && dragged !== overlay.id
							? "before:bg-ed before:absolute before:inset-x-2 before:-top-px before:h-0.5 before:rounded-full before:content-['']"
							: ''
					}`}
				>
					<div
						role="button"
						tabIndex={0}
						aria-pressed={overlay.id === selectedId}
						data-tip={m.layers_edit()}
						onClick={() => {
							select(overlay.id);
						}}
						onKeyDown={(event) => {
							if (event.key === 'Enter' || event.key === ' ') {
								event.preventDefault();
								select(overlay.id);
							}
						}}
						className="hover:bg-sunken aria-pressed:bg-ed-soft aria-pressed:shadow-[inset_0_0_0_1.5px_var(--ed)] group flex h-12 cursor-pointer items-center gap-3 rounded-md pr-1 pl-2 transition-[background-color,box-shadow] active:cursor-grabbing"
					>
						<span className="bg-sunken-2 grid size-8 flex-none place-items-center rounded-sm">
							<LayerThumb overlay={overlay} />
						</span>
						<span className="text-ui min-w-0 flex-1 truncate font-medium">{layerName(overlay)}</span>
						{editing.timing && (
							<span className="text-caption text-fg-faint x-tabular flex-none">
								{overlay.span
									? `${formatClock(overlay.span.start)}–${formatClock(overlay.span.end)}`
									: m.layers_always()}
							</span>
						)}
						<IconButton
							label={m.overlay_delete()}
							onClick={(event) => {
								event.stopPropagation();
								editing.apply((list) => list.filter((candidate) => candidate.id !== overlay.id));
								if (overlay.id === selectedId) select(null);
							}}
							className="text-fg-faint hover:text-danger"
						>
							<Trash2 className="size-4" />
						</IconButton>
						<ChevronRight className="text-fg-faint size-4 flex-none" aria-hidden="true" />
					</div>
				</li>
			))}
		</ol>
	);
}

type AddKind = 'text' | 'sticker' | 'shape' | 'zone' | 'draw';

const ADD_LABELS: Record<AddKind, () => string> = {
	text: () => m.layers_add_text(),
	sticker: () => m.layers_add_sticker(),
	shape: () => m.layers_add_shape(),
	zone: () => m.layers_add_zone(),
	draw: () => m.layers_add_draw(),
};

const ADD_ICONS: Record<AddKind, typeof Type> = {
	text: Type,
	sticker: Smile,
	shape: Shapes,
	zone: ScanFace,
	draw: Brush,
};

/**
 * The Layers tool: text, stickers, shapes, drawings and blurred zones over the picture, as many as wanted, each in
 * front of or behind the others and, over a video, shown for a part of it. Adding one opens its
 * choices; the layer selected shows its settings.
 */
export function LayersPanel({
	editing,
	textRef,
	before,
}: {
	editing: OverlayEditing;
	/** The text field, focused by a double-click on the picture. */
	textRef: RefObject<HTMLTextAreaElement | null>;
	/** Shown above the layers, such as what came with the picture. */
	before?: ReactNode;
}) {
	const selectedId = useOverlaySelection((state) => state.selected);
	const select = useOverlaySelection((state) => state.select);
	const selected = editing.overlays.find((overlay) => overlay.id === selectedId) ?? null;
	const [adding, setAdding] = useState<AddKind | null>(editing.overlays.length === 0 ? 'text' : null);

	const add = (overlay: Overlay) => {
		editing.apply((list) => [...list, overlay]);
		select(overlay.id);
		setAdding(null);
	};
	const addText = (style: TextStyleId) => {
		add(createText(style, style === 'meme' ? m.text_placeholder_meme() : m.text_placeholder(), STYLE_Y[style]));
		requestAnimationFrame(() => {
			textRef.current?.select();
		});
	};

	// A layer chosen: its settings alone, a way back to the list above them.
	if (selected) {
		return (
			<>
				<PanelTitle
					action={
						<IconButton
							label={m.overlay_delete()}
							onClick={() => {
								editing.apply((list) => list.filter((overlay) => overlay.id !== selected.id));
								select(null);
							}}
							className="hover:text-danger"
						>
							<Trash2 className="size-4" />
						</IconButton>
					}
				>
					{layerName(selected)}
				</PanelTitle>
				<button
					type="button"
					onClick={() => {
						select(null);
						setAdding(null);
					}}
					className="text-ui text-fg-muted hover:text-fg hover:bg-sunken -mx-2 -mt-2 flex h-9 items-center gap-1.5 justify-self-start rounded-md px-2 font-medium"
				>
					<ChevronLeft className="size-4" aria-hidden="true" />
					{m.layers_all({ count: editing.overlays.length })}
				</button>
				{selected.kind === 'text' && <TextSettings editing={editing} text={selected} textRef={textRef} />}
				{selected.kind === 'shape' && (
					<Section title={m.text_style()}>
						<ColorPicker
							label={m.text_color()}
							value={selected.color}
							onChange={(color) => {
								editing.apply(updateShape(selected.id, { color }));
							}}
						/>
						<Switch
							label={m.shape_outlined()}
							checked={selected.outlined}
							onChange={(outlined) => {
								editing.apply(updateShape(selected.id, { outlined }));
							}}
						/>
					</Section>
				)}
				{selected.kind === 'zone' && <ZoneSettings editing={editing} zone={selected} />}
				{/* Still drawing: the lines drawn next join this drawing. */}
				{selected.kind === 'drawing' && adding === 'draw' && (
					<Section title={m.layers_add_draw()}>
						<BrushSettings />
					</Section>
				)}
				<Arrange editing={editing} overlay={selected} />
			</>
		);
	}

	return (
		<>
			<PanelTitle>{m.tool_layers()}</PanelTitle>
			{before}
			{editing.overlays.length > 0 && (
				<Section
					title={m.layers_applied()}
					action={
						<span className="bg-sunken text-small x-tabular grid h-6 min-w-6 place-items-center rounded-full px-2 font-semibold">
							{editing.overlays.length}
						</span>
					}
				>
					<LayerList editing={editing} />
				</Section>
			)}
			<Section title={m.layers_add()}>
				{/* What to add: each opens its choices below, and picking one of those adds the layer. */}
				<div
					role="group"
					aria-label={m.layers_add()}
					className="grid grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-1.5"
				>
					{(['text', 'sticker', 'shape', 'zone', 'draw'] as const).map((kind) => {
						const Icon = ADD_ICONS[kind];
						return (
							<button
								key={kind}
								type="button"
								aria-pressed={adding === kind}
								onClick={() => {
									setAdding(adding === kind ? null : kind);
								}}
								className="text-caption text-fg-muted hover:bg-sunken hover:text-fg aria-pressed:bg-ed-soft aria-pressed:text-fg grid justify-items-center gap-1.5 rounded-md px-1 pt-2.5 pb-2 font-medium shadow-[inset_0_0_0_1px_var(--x-line-strong)] transition-[background-color,box-shadow,color] aria-pressed:shadow-[inset_0_0_0_1.5px_var(--ed)]"
							>
								<Icon size={18} aria-hidden="true" />
								{ADD_LABELS[kind]()}
							</button>
						);
					})}
				</div>
				{adding === 'text' && <TextStyles onAdd={addText} />}
				{adding === 'sticker' && <StickerPicker onAdd={add} />}
				{adding === 'shape' && <ShapePicker color="#ff3b30" onAdd={add} />}
				{adding === 'zone' && (
					<ZoneEffects
						label={m.layers_add_zone()}
						value={null}
						onChoose={(effect) => {
							add(createZone(effect));
						}}
					/>
				)}
				{adding === 'draw' && <BrushSettings />}
			</Section>
		</>
	);
}
