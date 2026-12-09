import { type PointerEvent as ReactPointerEvent, useEffect, useRef } from 'react';
import { dragCrop, type Handle } from '@/editor/picture/crop';
import type { Rect, Size } from '@/editor/picture/document';

/**
 * Each handle straddles the frame's edge; on a touchscreen it grows to a finger's size and sits
 * just inside the frame, drawn as a bracket on it, so a picture spanning the whole screen keeps
 * its handles on it.
 */
const HANDLES: { handle: Handle; className: string; mark: string; cursor: string }[] = [
	{
		handle: 'nw',
		className:
			'-top-3 -left-3 pointer-coarse:top-0 pointer-coarse:left-0 pointer-coarse:items-start pointer-coarse:justify-items-start',
		mark: 'pointer-coarse:border-t-[3px] pointer-coarse:border-l-[3px] pointer-coarse:size-5',
		cursor: 'nwse-resize',
	},
	{
		handle: 'n',
		className: '-top-3 left-1/2 -translate-x-1/2 pointer-coarse:top-0 pointer-coarse:items-start',
		mark: 'pointer-coarse:h-[3px] pointer-coarse:w-6',
		cursor: 'ns-resize',
	},
	{
		handle: 'ne',
		className:
			'-top-3 -right-3 pointer-coarse:top-0 pointer-coarse:right-0 pointer-coarse:items-start pointer-coarse:justify-items-end',
		mark: 'pointer-coarse:border-t-[3px] pointer-coarse:border-r-[3px] pointer-coarse:size-5',
		cursor: 'nesw-resize',
	},
	{
		handle: 'e',
		className: 'top-1/2 -right-3 -translate-y-1/2 pointer-coarse:right-0 pointer-coarse:justify-items-end',
		mark: 'pointer-coarse:w-[3px] pointer-coarse:h-6',
		cursor: 'ew-resize',
	},
	{
		handle: 'se',
		className:
			'-right-3 -bottom-3 pointer-coarse:right-0 pointer-coarse:bottom-0 pointer-coarse:items-end pointer-coarse:justify-items-end',
		mark: 'pointer-coarse:border-r-[3px] pointer-coarse:border-b-[3px] pointer-coarse:size-5',
		cursor: 'nwse-resize',
	},
	{
		handle: 's',
		className: '-bottom-3 left-1/2 -translate-x-1/2 pointer-coarse:bottom-0 pointer-coarse:items-end',
		mark: 'pointer-coarse:h-[3px] pointer-coarse:w-6',
		cursor: 'ns-resize',
	},
	{
		handle: 'sw',
		className:
			'-bottom-3 -left-3 pointer-coarse:bottom-0 pointer-coarse:left-0 pointer-coarse:items-end pointer-coarse:justify-items-start',
		mark: 'pointer-coarse:border-b-[3px] pointer-coarse:border-l-[3px] pointer-coarse:size-5',
		cursor: 'nesw-resize',
	},
	{
		handle: 'w',
		className: 'top-1/2 -left-3 -translate-y-1/2 pointer-coarse:left-0 pointer-coarse:justify-items-start',
		mark: 'pointer-coarse:w-[3px] pointer-coarse:h-6',
		cursor: 'ew-resize',
	},
];

interface CropOverlayProps {
	crop: Rect;
	/** Screen pixels per picture pixel. */
	scale: number;
	bounds: Size;
	/** Width over height to keep, or null for a free crop. */
	ratio: number | null;
	/** Called while dragging, with the new crop. */
	onChange: (crop: Rect) => void;
	/** Called once the drag ends: the whole drag is one undo step. */
	onEnd: () => void;
}

/**
 * Crop frame drawn over the whole picture, in screen pixels: drag inside to move it, drag a
 * handle to resize it. Shared by every editor that crops.
 */
export function CropOverlay({ crop, scale, bounds, ratio, onChange, onEnd }: CropOverlayProps) {
	const cancelDrag = useRef<(() => void) | null>(null);
	useEffect(
		() => () => {
			cancelDrag.current?.();
		},
		[],
	);

	const start = (event: ReactPointerEvent<HTMLElement>, handle: Handle) => {
		event.preventDefault();
		event.stopPropagation();
		const target = event.currentTarget;
		target.setPointerCapture(event.pointerId);
		const origin = { x: event.clientX, y: event.clientY };
		const initial = crop;
		const move = (moveEvent: PointerEvent) => {
			const dx = (moveEvent.clientX - origin.x) / scale;
			const dy = (moveEvent.clientY - origin.y) / scale;
			const next = dragCrop(initial, handle, dx, dy, bounds, ratio);
			onChange(next);
		};
		const end = () => {
			cancelDrag.current = null;
			target.removeEventListener('pointermove', move);
			target.removeEventListener('pointerup', end);
			target.removeEventListener('pointercancel', end);
			onEnd();
		};
		cancelDrag.current = end;
		target.addEventListener('pointermove', move);
		target.addEventListener('pointerup', end);
		target.addEventListener('pointercancel', end);
	};

	const frame = { left: crop.x * scale, top: crop.y * scale, width: crop.width * scale, height: crop.height * scale };
	const right = frame.left + frame.width;
	const bottom = frame.top + frame.height;
	const scrimClip = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${frame.left}px ${frame.top}px, ${right}px ${frame.top}px, ${right}px ${bottom}px, ${frame.left}px ${bottom}px, ${frame.left}px ${frame.top}px)`;
	return (
		<>
			{/* The dimmed outside is clipped to the image with clip-path instead of a huge box-shadow. */}
			<div className="pointer-events-none absolute inset-0 bg-black/50" style={{ clipPath: scrimClip }} />
			<div className="absolute touch-none outline-[1.5px] outline-white" style={frame}>
				<div
					// x-lint-ignore raw-colour: the thirds grid is drawn over any picture
					className="absolute inset-0 cursor-move bg-[linear-gradient(to_right,transparent_33.2%,rgb(255_255_255/0.35)_33.2%,rgb(255_255_255/0.35)_33.5%,transparent_33.5%,transparent_66.5%,rgb(255_255_255/0.35)_66.5%,rgb(255_255_255/0.35)_66.8%,transparent_66.8%),linear-gradient(to_bottom,transparent_33.2%,rgb(255_255_255/0.35)_33.2%,rgb(255_255_255/0.35)_33.5%,transparent_33.5%,transparent_66.5%,rgb(255_255_255/0.35)_66.5%,rgb(255_255_255/0.35)_66.8%,transparent_66.8%)]"
					onPointerDown={(event) => {
						start(event, 'move');
					}}
				/>
				{HANDLES.map(({ handle, className, mark, cursor }) => (
					<div
						key={handle}
						className={`absolute grid size-6 place-items-center pointer-coarse:size-11 ${className}`}
						style={{ cursor }}
						onPointerDown={(event) => {
							start(event, handle);
						}}
					>
						{/* On a touchscreen, brackets on the frame's own corners and edges, like a phone's
						    photo editor, rather than squares pressed against the screen's border. */}
						<span
							className={`size-2.5 rounded-[2px] bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.45)] pointer-coarse:rounded-none pointer-coarse:border-white pointer-coarse:shadow-none pointer-coarse:drop-shadow-[0_0_1px_rgb(0_0_0/0.6)] ${mark} ${handle.length === 2 ? 'pointer-coarse:bg-transparent' : ''}`}
						/>
					</div>
				))}
			</div>
		</>
	);
}
