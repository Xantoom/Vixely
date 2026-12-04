import { Plus } from 'lucide-react';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { formatPreciseTime } from '@/lib/format';
import { usePlayback } from '@/media/playback';
import { m } from '@/paraglide/messages.js';
import { useBoxSize } from '@/ui/use-box-size';
import { addCue, gridLines } from './document';
import { FAST_READING, readingSpeed } from './EditBox';
import { cueLabel } from './labels';
import { PictureThumb } from './PicturePreview';
import { useOrigin } from './project';
import { hasError } from './quality';
import { useLineIssues } from './QualityBar';
import { useSubtitleDoc, useSubtitleEditor } from './store';

const ROW = 36;
/** Height of the "Add a line" row under the text lines. */
const ADD_ROW = 44;

/** Height the grid needs to show every line, its header and, for text, the row that adds one. */
export function gridHeight(lines: number, pictures: boolean): number {
	return (lines + 1) * ROW + (pictures ? 0 : ADD_ROW);
}
/** Rows drawn above and below the visible ones, so fast scrolling doesn't show gaps. */
const OVERSCAN = 8;

/** Index of the line on screen at the playhead, with O(1) fast-path (including gaps) and O(log n) fallback. */
function useLineAtPlayhead(starts: readonly { start: number; end: number }[]): number {
	const cursorRef = useRef(0);
	return usePlayback((state) => {
		const n = starts.length;
		if (n === 0) return -1;
		const time = state.time * 1000;
		const pos = Math.min(Math.max(cursorRef.current, 0), n - 1);
		const cur = starts[pos];
		if (cur) {
			if (cur.start <= time && time < cur.end) return pos;
			const next = starts[pos + 1];
			// Still in the gap between `cur` and `next`: O(1) without scanning.
			if (time >= cur.end && (!next || time < next.start)) return -1;
			if (next && next.start <= time && time < next.end) {
				cursorRef.current = pos + 1;
				return pos + 1;
			}
		}
		// Binary search for the last cue with start <= time, then check overlapping earlier cues.
		let lo = 0;
		let hi = n;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if ((starts[mid]?.start ?? Number.POSITIVE_INFINITY) <= time) lo = mid + 1;
			else hi = mid;
		}
		const candidate = lo - 1;
		if (candidate < 0) {
			cursorRef.current = 0;
			return -1;
		}
		cursorRef.current = candidate;
		for (let i = candidate; i >= 0; i--) {
			const cue = starts[i];
			if (!cue) break;
			if (cue.start <= time && time < cue.end) {
				cursorRef.current = i;
				return i;
			}
			// Stop scanning backwards once we're well past any plausible overlapping cue.
			if (candidate - i > 16) break;
		}
		return -1;
	});
}

/**
 * Every line, one per row, as in Aegisub's subtitle grid: number, times, reading speed, style and
 * text. Click selects (Ctrl adds, Shift extends) and moves the video to the line; the arrow keys
 * go from line to line. Only the rows in view are drawn, so files of thousands of lines scroll
 * smoothly.
 */
export function LineGrid() {
	const doc = useSubtitleDoc();
	const selection = useSubtitleEditor((state) => state.selection);
	const active = useSubtitleEditor((state) => state.active);
	const select = useSubtitleEditor((state) => state.select);
	const lines = useMemo(() => gridLines(doc), [doc]);
	const { issues, label } = useLineIssues();
	// A translation shows the original line beside the one typed.
	const origin = useOrigin();
	const current = useLineAtPlayhead(lines);
	const scrollRef = useRef<HTMLDivElement>(null);
	const { width, height } = useBoxSize(scrollRef);
	const [firstRow, setFirstRow] = useState(0);
	const anchorRef = useRef<number | null>(null);
	// Narrow lists drop secondary columns so the text always keeps room to be read.
	const compact = width > 0 && width < 440;
	const narrow = width > 0 && width < 580;
	const ass = doc.format === 'ass';
	const pictures = doc.format === 'pgs';
	const endShown = !compact;
	const speedShown = !pictures && !narrow;
	const styleShown = ass && !compact;
	const originShown = origin !== null;
	const text = originShown ? 'minmax(0,1fr) minmax(0,1fr)' : 'minmax(0,1fr)';
	const columns = compact
		? `34px 76px ${text}`
		: narrow
			? `40px 84px 84px ${styleShown ? 'minmax(48px,76px) ' : ''}${text}`
			: `52px 96px 96px ${speedShown ? '64px ' : ''}${styleShown ? 'minmax(64px,120px) ' : ''}${text}`;

	const activeIndex = lines.findIndex((line) => line.id === active);

	// The line picked elsewhere (audio box, Enter in the edit box) scrolls into view.
	useEffect(() => {
		const box = scrollRef.current;
		if (!box || activeIndex < 0) return;
		const top = activeIndex * ROW;
		const header = ROW;
		if (top < box.scrollTop) box.scrollTop = top;
		else if (top + ROW > box.scrollTop + box.clientHeight - header)
			box.scrollTop = top + 2 * ROW - box.clientHeight;
	}, [activeIndex]);

	const pick = (index: number, event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
		const line = lines[index];
		if (!line) return;
		if (event.shiftKey && anchorRef.current !== null) {
			const from = Math.min(anchorRef.current, index);
			const to = Math.max(anchorRef.current, index);
			select(
				lines.slice(from, to + 1).map((cue) => cue.id),
				line.id,
			);
			return;
		}
		anchorRef.current = index;
		if (event.ctrlKey || event.metaKey) {
			const next = new Set(selection);
			if (next.has(line.id)) next.delete(line.id);
			else next.add(line.id);
			select(next, next.has(line.id) ? line.id : ([...next].at(-1) ?? null));
			return;
		}
		select([line.id]);
		// The video goes to the start of the line picked, every time. Playing, it plays that line
		// and stops at its end.
		const playback = usePlayback.getState();
		if (playback.playing) playback.playRange(line.start / 1000, line.end / 1000);
		else playback.seek(line.start / 1000);
	};

	const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		const moves: Record<string, number> = {
			ArrowDown: 1,
			ArrowUp: -1,
			PageDown: Math.max(1, Math.floor(height / ROW) - 2),
			PageUp: -Math.max(1, Math.floor(height / ROW) - 2),
		};
		let target: number | null = null;
		if (event.key in moves)
			target = Math.max(0, Math.min(lines.length - 1, Math.max(activeIndex, 0) + (moves[event.key] ?? 0)));
		else if (event.key === 'Home') target = 0;
		else if (event.key === 'End') target = lines.length - 1;
		if (target === null) return;
		event.preventDefault();
		pick(target, { shiftKey: event.shiftKey, ctrlKey: false, metaKey: false });
	};

	const first = Math.max(0, firstRow - OVERSCAN);
	const last = Math.min(lines.length, firstRow + Math.ceil(height / ROW) + OVERSCAN + 1);
	const header = [
		'#',
		m.trim_start(),
		...(endShown ? [m.trim_end()] : []),
		...(speedShown ? [m.subs_cps_short()] : []),
		...(styleShown ? [m.subs_style()] : []),
		...(originShown ? [m.subs_original()] : []),
		pictures ? m.subs_picture() : originShown ? m.subs_translation() : m.subs_text(),
	];

	return (
		<div
			ref={scrollRef}
			role="grid"
			aria-label={m.subs_lines()}
			aria-rowcount={lines.length + (pictures ? 1 : 2)}
			tabIndex={0}
			onKeyDown={onKeyDown}
			onScroll={(event) => {
				const row = Math.floor(event.currentTarget.scrollTop / ROW);
				setFirstRow((prev) => (prev === row ? prev : row));
			}}
			className="bg-raised focus-visible:outline-ed relative h-full min-h-0 overflow-auto rounded-sm shadow-[inset_0_0_0_1px_var(--x-line)] outline-offset-[-2px]"
		>
			<div
				role="row"
				className="bg-sunken border-line text-caption text-fg-faint sticky top-0 z-10 grid border-b font-medium"
				style={{ gridTemplateColumns: columns, height: ROW }}
			>
				{header.map((label) => (
					<span key={label} role="columnheader" className="flex items-center truncate px-2">
						{label}
					</span>
				))}
			</div>
			<div className="relative" style={{ height: lines.length * ROW }}>
				{lines.slice(first, last).map((line, offset) => {
					const index = first + offset;
					const selected = selection.has(line.id);
					const speed = speedShown ? readingSpeed(line, doc.format) : 0;
					const found = issues.get(line.id);
					const flagged = hasError(found) ? found : undefined;
					// Grey on the tinted rows of the chosen lines falls under 4.5:1: it darkens there.
					const tinted = line.id === active || selected;
					const quiet = tinted ? 'text-fg-muted' : 'text-fg-faint';
					// Red too, pulled towards the text colour.
					const alarm = tinted ? 'text-[color-mix(in_srgb,var(--x-danger)_80%,var(--x-fg))]' : 'text-danger';
					return (
						<div
							key={line.id}
							role="row"
							aria-selected={selected}
							aria-rowindex={index + 2}
							onPointerDown={(event) => {
								if (event.button === 0) pick(index, event);
							}}
							data-tip={flagged?.map((issue) => label(issue)).join('\n')}
							className={`border-line/60 absolute inset-x-0 grid cursor-pointer border-b text-ui ${
								line.id === active
									? 'bg-ed/25'
									: selected
										? 'bg-ed-soft'
										: flagged
											? 'bg-[color-mix(in_srgb,var(--x-danger)_6%,var(--x-bg))] hover:bg-sunken'
											: 'hover:bg-sunken'
							}`}
							style={{ top: index * ROW, height: ROW, gridTemplateColumns: columns }}
						>
							<span
								role="gridcell"
								className={`x-tabular flex items-center gap-1 px-2 ${flagged ? `${alarm} font-semibold` : quiet} ${
									index === current
										? 'shadow-[inset_3px_0_0_var(--ed)]'
										: flagged
											? 'shadow-[inset_3px_0_0_var(--x-danger)]'
											: ''
								}`}
							>
								{index + 1}
								{flagged && (
									<span className="sr-only">{flagged.map((issue) => label(issue)).join(', ')}</span>
								)}
							</span>
							<span
								role="gridcell"
								className={`x-tabular flex items-center px-2 ${compact ? 'text-small px-1.5' : ''}`}
							>
								{formatPreciseTime(line.start / 1000)}
							</span>
							{endShown && (
								<span role="gridcell" className="x-tabular flex items-center px-2">
									{formatPreciseTime(line.end / 1000)}
								</span>
							)}
							{speedShown && (
								<span
									role="gridcell"
									className={`x-tabular flex items-center px-2 ${
										speed > FAST_READING ? `${alarm} font-semibold` : quiet
									}`}
								>
									{Math.round(speed)}
								</span>
							)}
							{styleShown && (
								<span role="gridcell" className={`${quiet} flex items-center truncate px-2`}>
									{line.fields?.style ?? ''}
								</span>
							)}
							{originShown && (
								<span role="gridcell" className={`${quiet} flex min-w-0 items-center px-2`}>
									<span className="truncate">
										{(origin.get(line.id) ?? '').replace(/\n/g, ' \u23CE ')}
									</span>
								</span>
							)}
							<span role="gridcell" className="flex min-w-0 items-center px-2">
								{line.picture ? (
									<PictureThumb picture={line.picture} />
								) : (
									<span className="truncate">
										{cueLabel(line, doc.format).replace(/\n/g, ' \u23CE ')}
									</span>
								)}
							</span>
						</div>
					);
				})}
			</div>
			{/* Pictures (PGS) come from files; text lines can be written here. A row of its own, as a
			    grid holds only rows. */}
			{!pictures && (
				<div role="row" aria-rowindex={lines.length + 2}>
					<div role="gridcell">
						<button
							type="button"
							onClick={() => {
								const state = useSubtitleEditor.getState();
								let created = 0;
								state.apply((present) => {
									const result = addCue(present, usePlayback.getState().time * 1000);
									created = result.id;
									return result.doc;
								});
								state.select([created]);
							}}
							className="text-ui text-fg-faint hover:text-fg hover:bg-sunken flex w-full items-center gap-2 px-2.5 py-2.5 text-left font-medium transition-colors"
						>
							<Plus size={16} aria-hidden="true" />
							{m.subs_add_line()}
						</button>
					</div>
				</div>
			)}
		</div>
	);
}
