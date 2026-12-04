import type JASSUB from 'jassub';
import defaultFont from 'jassub/dist/default.woff2?url';
import { useEffect, useRef, useState } from 'react';
import { usePlayback } from '@/media/playback';
import { isLayoutMoving, onLayoutSettled } from '@/ui/layout-motion';

/** ASS times are rounded to hundredths of a second so lines starting at 1.007s render at 1.01s. */
function assTime(seconds: number): number {
	return Math.round(seconds * 100) / 100;
}

/**
 * Subtitles drawn by libass (through JASSUB), over a picture of `width` × `height`: the same
 * renderer players use, so styles, positions and effects show as they will on a screen. It fills
 * its parent, which should have the picture's proportions.
 */
export function AssOverlay({
	script,
	time,
	width,
	height,
	fonts,
	onFailed,
}: {
	/** A complete ASS script. */
	script: string;
	/** Seconds. When omitted, follows `usePlayback` imperatively without React re-renders. */
	time?: number;
	width: number;
	height: number;
	/** Font files the script uses, or their addresses. Read when the renderer starts: give the overlay a new key when they change. */
	fonts?: readonly (Uint8Array | string)[];
	onFailed?: () => void;
}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const scriptRef = useRef(script);
	scriptRef.current = script;
	const failedRef = useRef(onFailed);
	failedRef.current = onFailed;
	const sizeRef = useRef({ width, height });
	sizeRef.current = { width, height };
	const fontsRef = useRef(fonts);
	fontsRef.current = fonts;
	const loadedScriptRef = useRef<string | null>(null);
	const [renderer, setRenderer] = useState<JASSUB | null>(null);

	// The canvas is handed over to a worker, which can happen only once: each renderer gets its own.
	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const canvas = document.createElement('canvas');
		canvas.className = 'absolute inset-0 size-full';
		host.append(canvas);
		let alive = true;
		let created: JASSUB | null = null;
		const initialScript = scriptRef.current;
		// libass is only downloaded once subtitles are shown.
		void import('jassub')
			.then(async ({ default: Renderer }) => {
				if (!alive) return;
				// The fallback font (Liberation Sans, metric-compatible with Arial) is loaded up front:
				// fetched on demand, the first frame would be drawn before it arrives, and stay empty.
				created = new Renderer({
					canvas,
					subContent: initialScript,
					fonts: [defaultFont, ...(fontsRef.current ?? [])],
					queryFonts: false,
				});
				loadedScriptRef.current = initialScript;
				// JASSUB watches the canvas size itself, but in canvas mode it can measure before it
				// knows the picture size, and it redraws nothing after a resize: sizing is done here.
				created._ro.disconnect();
				created._videoWidth = sizeRef.current.width;
				created._videoHeight = sizeRef.current.height;
				await created.ready;
				if (!alive) return;
				await created.resize(true);
				if (alive) setRenderer(created);
			})
			.catch(() => {
				if (alive) failedRef.current?.();
			});
		return () => {
			alive = false;
			loadedScriptRef.current = null;
			setRenderer(null);
			void created?.destroy();
			canvas.remove();
		};
	}, []);

	// Debounce rapid script edits (typing / cue dragging) so libass isn't re-parsed on every keystroke.
	useEffect(() => {
		if (!renderer || loadedScriptRef.current === script) return;
		let alive = true;
		const timer = setTimeout(() => {
			loadedScriptRef.current = script;
			const mediaTime = assTime(time ?? usePlayback.getState().time);
			const frame = {
				mediaTime,
				width: sizeRef.current.width,
				height: sizeRef.current.height,
				expectedDisplayTime: performance.now(),
			};
			void (async () => {
				try {
					await renderer.renderer.setTrack(script);
					if (!alive) return;
					await renderer.manualRender(frame, true);
				} catch {
					// Renderer was destroyed while an edit render was in flight.
				}
			})();
		}, 80);
		return () => {
			alive = false;
			clearTimeout(timer);
		};
		// The time is read lazily when flushing; playback updates are handled by the effect below.
		// oxlint-disable-next-line react-hooks/exhaustive-deps
	}, [renderer, script]);

	useEffect(() => {
		if (!renderer) return;
		if (time !== undefined) {
			void renderer
				.manualRender({ mediaTime: assTime(time), width, height, expectedDisplayTime: performance.now() })
				.catch(() => undefined);
			return;
		}
		let last = assTime(usePlayback.getState().time);
		void renderer
			.manualRender({ mediaTime: last, width, height, expectedDisplayTime: performance.now() })
			.catch(() => undefined);
		return usePlayback.subscribe((state, prev) => {
			if (state.time === prev.time) return;
			const next = assTime(state.time);
			if (next === last) return;
			last = next;
			void renderer
				.manualRender({ mediaTime: next, width, height, expectedDisplayTime: performance.now() })
				.catch(() => undefined);
		});
	}, [renderer, time, width, height]);

	// A new size redraws the current subtitles at once, sharp at the new resolution.
	// Coalesced in rAF and deferred while an inspector panel is sliding open/closed.
	useEffect(() => {
		const host = hostRef.current;
		if (!renderer || !host) return;
		let frame = 0;
		let pendingAfterLayout = false;
		const schedule = () => {
			if (isLayoutMoving()) {
				pendingAfterLayout = true;
				return;
			}
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				void renderer.resize(true).catch(() => undefined);
			});
		};
		const observer = new ResizeObserver(schedule);
		observer.observe(host);
		const stopSettled = onLayoutSettled(() => {
			if (!pendingAfterLayout) return;
			pendingAfterLayout = false;
			schedule();
		});
		return () => {
			observer.disconnect();
			stopSettled();
			if (frame) cancelAnimationFrame(frame);
		};
	}, [renderer]);

	return <div ref={hostRef} className="pointer-events-none absolute inset-0" aria-hidden="true" />;
}
