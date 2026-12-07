import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { type Adjustments, adjustments, effectiveCrop, type Rect, sameAdjustments } from '@/editor/picture/document';
import { ImageRenderer } from '@/editor/picture/renderer';
import { m } from '@/paraglide/messages.js';
import { useDragScroll } from '@/ui/drag-scroll';
import { fadeMask, useOverflowEdges } from '@/ui/use-overflow-edges';
import type { PictureEditing } from './editing';
import { lookAdjustments, LOOKS, measureImage } from './looks';

/** Side of a thumbnail, in CSS pixels. */
const TILE = 76;

/** Every look as a thumbnail of the picture itself, applied in one click. */
export function LookStrip({ editing }: { editing: PictureEditing }) {
	const dragScroll = useDragScroll<HTMLDivElement>();
	// The edges with more looks beyond them fade out: the cue that the row scrolls.
	const { ref: edgesRef, edges } = useOverflowEdges<HTMLDivElement>();
	const { doc, apply, size, still } = editing;
	const stats = useMemo(() => (still ? measureImage(still) : null), [still]);
	const tiles = useMemo(
		() => [
			{ id: 'none', label: m.look_none(), values: adjustments({}) },
			...LOOKS.map((look) => ({ id: look.id, label: look.label(), values: lookAdjustments(look.id, stats) })),
		],
		[stats],
	);
	const canvases = useRef(new Map<string, HTMLCanvasElement>());
	const glState = useRef<{
		canvas: OffscreenCanvas;
		renderer: ImageRenderer;
		uploaded: ImageBitmap | null;
		scale: number;
	} | null>(null);

	useEffect(
		() => () => {
			glState.current?.renderer.dispose();
			glState.current = null;
		},
		[],
	);

	// The thumbnails follow the crop and turns, not the adjustments: those are what the looks replace.
	const crop = effectiveCrop(doc, size);
	const { rotation, flipX, flipY } = doc;
	useEffect(() => {
		if (!still) return;
		const pixels = Math.round(TILE * Math.min(3, window.devicePixelRatio || 1));
		if (!glState.current) {
			const canvas = new OffscreenCanvas(pixels, pixels);
			try {
				glState.current = { canvas, renderer: new ImageRenderer(canvas), uploaded: null, scale: 1 };
			} catch {
				return;
			}
		}
		const state = glState.current;
		if (state.canvas.width !== pixels) state.canvas.width = pixels;
		if (state.canvas.height !== pixels) state.canvas.height = pixels;
		if (state.uploaded !== still) {
			// Upload a downscaled proxy (<= 384px) once per still instead of a 12-50 MP texture on every crop/turn.
			const maxDim = Math.max(still.width, still.height);
			const proxyScale = maxDim > 384 ? 384 / maxDim : 1;
			if (proxyScale < 1) {
				const proxy = new OffscreenCanvas(
					Math.max(1, Math.round(still.width * proxyScale)),
					Math.max(1, Math.round(still.height * proxyScale)),
				);
				proxy.getContext('2d')?.drawImage(still, 0, 0, proxy.width, proxy.height);
				state.renderer.setFrame(proxy, { width: proxy.width, height: proxy.height }, 0);
				state.scale = proxy.width / size.width;
			} else {
				state.renderer.setSource(still);
				state.scale = still.width / size.width;
			}
			state.uploaded = still;
		}
		const k = state.scale;
		const side = Math.min(crop.width, crop.height);
		const region: Rect = {
			x: (crop.x + (crop.width - side) / 2) * k,
			y: (crop.y + (crop.height - side) / 2) * k,
			width: side * k,
			height: side * k,
		};
		for (const tile of tiles) {
			const target = canvases.current.get(tile.id);
			const context = target?.getContext('2d');
			if (!target || !context) continue;
			state.renderer.render(
				{ rotation, flipX, flipY, crop: null, adjust: tile.values, overlays: [] },
				{ region },
			);
			if (target.width !== pixels) target.width = pixels;
			if (target.height !== pixels) target.height = pixels;
			context.drawImage(state.canvas, 0, 0);
		}
	}, [still, tiles, rotation, flipX, flipY, crop.x, crop.y, crop.width, crop.height, size.width, size.height]);

	const choose = (values: Adjustments) => {
		apply((d) => ({ ...d, adjust: values }));
	};

	// A page of looks at a time, for those without a trackpad or a finger to swipe the row.
	const page = (direction: -1 | 1) => {
		const row = edgesRef.current;
		row?.scrollBy({ left: direction * row.clientWidth * 0.8, behavior: 'smooth' });
	};
	const arrow = (direction: -1 | 1) => (
		<button
			type="button"
			aria-label={direction < 0 ? m.looks_back() : m.looks_more()}
			tabIndex={-1}
			onClick={() => {
				page(direction);
			}}
			className={`bg-raised text-fg-muted hover:text-fg x-touch-target absolute z-10 grid size-8 -translate-y-1/2 place-items-center rounded-full shadow-[0_0_0_1px_var(--x-line-strong),0_4px_12px_-4px_rgb(0_0_0/0.3)] transition-colors ${direction < 0 ? '-left-2' : '-right-2'}`}
			style={{ top: 4 + TILE / 2 }}
		>
			{direction < 0 ? (
				<ChevronLeft className="size-4" aria-hidden="true" />
			) : (
				<ChevronRight className="size-4" aria-hidden="true" />
			)}
		</button>
	);

	return (
		<div className="relative">
			{edges.start && arrow(-1)}
			{edges.end && arrow(1)}
			<div
				ref={(element) => {
					dragScroll(element);
					edgesRef.current = element;
				}}
				role="radiogroup"
				aria-label={m.looks()}
				style={{ maskImage: fadeMask(edges, 'x') }}
				className="-mx-5 flex snap-x scroll-px-5 gap-2.5 overflow-x-auto px-5 pt-1 pb-3"
			>
				{tiles.map((tile) => {
					const selected = sameAdjustments(doc.adjust, tile.values);
					return (
						<button
							key={tile.id}
							type="button"
							role="radio"
							aria-checked={selected}
							onClick={() => {
								choose(tile.values);
							}}
							className="group grid flex-none snap-start justify-items-center gap-1.5"
						>
							<canvas
								ref={(element) => {
									if (element) canvases.current.set(tile.id, element);
									else canvases.current.delete(tile.id);
								}}
								style={{ width: TILE, height: TILE }}
								className="bg-sunken ease-spring group-aria-checked:shadow-[0_0_0_2px_var(--x-bg),0_0_0_4px_var(--ed)] rounded-md transition-[transform,box-shadow] duration-200 motion-safe:group-hover:scale-[1.04] group-active:scale-[0.97] motion-reduce:transition-none"
							/>
							<span className="text-small text-fg-muted group-aria-checked:text-ed-text font-medium group-aria-checked:font-semibold">
								{tile.label}
							</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
