import { type PointerEvent as ReactPointerEvent, useRef } from 'react';
import type { Range } from '@/document/timemap';
import { m } from '@/paraglide/messages.js';

/**
 * Thin bar under a zoomed timeline: shows and moves the visible part. On a touchscreen it takes a
 * taller band below it, wide enough for a finger.
 */
export function ViewScroll({
	view,
	duration,
	onView,
	controls,
}: {
	view: Range;
	duration: number;
	onView: (view: Range) => void;
	/** Id of the timeline it scrolls. */
	controls: string;
}) {
	const grab = useRef<{ x: number; start: number } | null>(null);
	const span = view.end - view.start;
	// The row is always there, so zooming never changes the height of the timeline.
	if (span >= duration) return <div className="h-2.5" aria-hidden="true" />;

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		const track = event.currentTarget;
		track.setPointerCapture(event.pointerId);
		const rect = track.getBoundingClientRect();
		const time = ((event.clientX - rect.left) / rect.width) * duration;
		// Pressing outside the thumb centres the view there first.
		const start = time < view.start || time > view.end ? time - span / 2 : view.start;
		onView({ start, end: start + span });
		grab.current = { x: event.clientX, start };
	};
	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const current = grab.current;
		if (!current) return;
		const shift = ((event.clientX - current.x) / event.currentTarget.clientWidth) * duration;
		onView({ start: current.start + shift, end: current.start + shift + span });
	};

	return (
		<div
			role="scrollbar"
			aria-label={m.timeline_scroll()}
			aria-orientation="horizontal"
			aria-valuemin={0}
			aria-valuemax={Math.round(duration)}
			aria-valuenow={Math.round(view.start)}
			aria-controls={controls}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onLostPointerCapture={() => {
				grab.current = null;
			}}
			className="group relative h-2.5 cursor-grab touch-none active:cursor-grabbing pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-top-2 pointer-coarse:before:-bottom-6.5"
		>
			<div className="ease-out absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-(--track-base) opacity-60 transition-transform duration-150 group-hover:scale-y-150 motion-reduce:transition-none" />
			<div
				className="ease-out absolute top-1/2 h-1.5 min-w-6 -translate-y-1/2 rounded-full bg-(--x-scrollbar-thumb) transition-[transform,background-color] duration-150 group-hover:scale-y-[1.66] group-active:bg-(--ed) motion-reduce:transition-none"
				style={{ left: `${(view.start / duration) * 100}%`, width: `${(span / duration) * 100}%` }}
			/>
		</div>
	);
}
