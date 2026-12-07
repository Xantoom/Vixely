import { ChevronLeft, Download, Ellipsis, X } from 'lucide-react';
import { createContext, Fragment, type ReactNode, use, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TOOL_LABELS, type ToolId } from '@/editors/registry';
import { m } from '@/paraglide/messages.js';
import { IconButton } from '@/ui/Button';
import { TOOL_ICONS } from '@/ui/icons';
import { Menu } from '@/ui/Menu';
import { fadeMask, useOverflowEdges } from '@/ui/use-overflow-edges';

/** Tools a phone's bar shows beside Export; past that, the last place opens the others. */
const PHONE_TOOLS = 4;

/** Lets the panel's own title close the panel. */
const PanelContext = createContext<(() => void) | null>(null);

export function Rail({
	tools,
	current,
	open,
	onSelect,
	disabled,
	exportable,
}: {
	/** The editing tools, export apart: it ends the rail, set off from them. */
	tools: ToolId[];
	current: ToolId;
	open: boolean;
	onSelect: (tool: ToolId) => void;
	/** Before a file is open: the tools show what the editor does, and wait for it. */
	disabled: boolean;
	/** False while the file can't be exported yet (still being read). */
	exportable: boolean;
}) {
	const { ref, edges } = useOverflowEdges<HTMLDivElement>();
	const folded = tools.length > PHONE_TOOLS ? tools.slice(PHONE_TOOLS - 1) : [];
	const foldedOpen = open && folded.includes(current);
	const FoldedIcon = foldedOpen ? TOOL_ICONS[current] : Ellipsis;
	const moreFace = (
		<>
			<FoldedIcon strokeWidth={1.75} aria-hidden="true" className="size-[1.4rem]" />
			<span className="max-w-full text-center leading-tight text-balance">
				{foldedOpen ? TOOL_LABELS[current]() : m.rail_more()}
			</span>
		</>
	);
	// The highlight behind the chosen tool slides from one tool to the next.
	const [mark, setMark] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
	const pressedRef = useRef<HTMLButtonElement | null>(null);
	useLayoutEffect(() => {
		const measure = () => {
			const button = pressedRef.current;
			setMark(
				button && open
					? {
							x: button.offsetLeft,
							y: button.offsetTop,
							width: button.offsetWidth,
							height: button.offsetHeight,
						}
					: null,
			);
		};
		measure();
		const container = ref.current;
		if (!container) return;
		const observer = new ResizeObserver(measure);
		observer.observe(container);
		return () => {
			observer.disconnect();
		};
	}, [current, open, tools, ref]);
	const moved = useRef(false);
	useEffect(() => {
		moved.current = mark !== null;
	}, [mark]);
	return (
		<nav
			aria-label={m.editing_tools()}
			className="border-line bg-bg flex max-md:border-t max-md:pb-[env(safe-area-inset-bottom,0px)] md:h-full md:flex-col md:border-r"
		>
			<div
				ref={ref}
				// Disabled tools take no focus: the rail itself does, so a keyboard can still scroll it.
				tabIndex={disabled ? 0 : undefined}
				style={{ '--fade-x': fadeMask(edges, 'x'), '--fade-y': fadeMask(edges, 'y') }}
				className="relative flex min-h-0 min-w-0 flex-1 gap-1 [scrollbar-width:none] max-md:overflow-x-auto max-md:px-1.5 max-md:py-1.5 max-md:[mask-image:var(--fade-x)] md:h-full md:flex-col md:items-stretch md:overflow-y-auto md:px-1.5 md:py-3 md:[mask-image:var(--fade-y)]"
			>
				<span
					aria-hidden="true"
					className={`bg-ed-soft pointer-events-none absolute top-0 left-0 rounded-lg ${moved.current ? 'ease-spring transition-[transform,width,height,opacity] duration-300 motion-reduce:transition-none' : ''} ${mark ? 'opacity-100' : 'opacity-0'}`}
					style={
						mark
							? {
									transform: `translate(${mark.x}px, ${mark.y}px)`,
									width: mark.width,
									height: mark.height,
								}
							: undefined
					}
				/>
				{tools.map((tool) => {
					const Icon = TOOL_ICONS[tool];
					const pressed = open && tool === current;
					const hidden = folded.includes(tool);
					return (
						<Fragment key={tool}>
							<button
								ref={
									pressed
										? (element) => {
												pressedRef.current = element;
											}
										: undefined
								}
								type="button"
								disabled={disabled}
								aria-pressed={pressed}
								onClick={(event) => {
									onSelect(tool);
									event.currentTarget.scrollIntoView({
										block: 'nearest',
										inline: 'nearest',
										behavior: 'smooth',
									});
								}}
								className={`group text-caption enabled:hover:bg-sunken enabled:hover:text-fg disabled:opacity-55 aria-pressed:text-ed-text relative grid min-w-[4.5rem] aria-pressed:hover:bg-transparent flex-1 justify-items-center gap-1.5 rounded-lg px-1 pt-3 pb-2.5 font-medium text-fg-faint transition-colors duration-200 md:flex-none ${hidden ? 'max-md:hidden' : ''}`}
							>
								<Icon
									strokeWidth={1.75}
									aria-hidden="true"
									className="ease-spring size-[1.4rem] transition-transform duration-300 motion-safe:group-hover:-translate-y-px motion-reduce:transition-none"
								/>
								{/* Any language fits: a long name goes on two lines rather than past the rail. */}
								<span className="max-w-full text-center leading-tight text-balance">
									{TOOL_LABELS[tool]()}
								</span>
							</button>
						</Fragment>
					);
				})}
				{folded.length > 0 &&
					(disabled ? (
						<button
							type="button"
							disabled
							className="text-caption text-fg-faint grid min-w-[4.5rem] flex-1 justify-items-center gap-1.5 rounded-lg px-1 pt-3 pb-2.5 font-medium opacity-40 md:hidden"
						>
							{moreFace}
						</button>
					) : (
						<Menu
							label={m.rail_more()}
							value={foldedOpen ? current : null}
							items={folded.map((tool) => {
								const Icon = TOOL_ICONS[tool];
								return {
									value: tool,
									label: TOOL_LABELS[tool](),
									leading: <Icon strokeWidth={1.75} aria-hidden="true" className="size-5" />,
								};
							})}
							onChange={onSelect}
							className="min-w-[4.5rem] flex-1 md:hidden"
							buttonClassName={`text-caption h-auto! w-full items-start gap-1.5 rounded-lg! px-1 pt-3 pb-2.5 font-medium ${foldedOpen ? 'bg-ed-soft text-ed-text! hover:bg-ed-soft!' : 'text-fg-faint!'}`}
						>
							{moreFace}
						</Menu>
					))}
			</div>
			<span className="bg-line flex-none max-md:my-2.5 max-md:w-px md:mx-3 md:my-2 md:h-px" aria-hidden="true" />
			<button
				type="button"
				disabled={disabled || !exportable}
				aria-pressed={open && current === 'export'}
				onClick={() => {
					onSelect('export');
				}}
				className="group text-caption text-ed-text enabled:hover:bg-ed-soft aria-pressed:bg-ed-soft relative m-1.5 grid min-w-15 flex-none md:mx-1.5 md:mt-0 md:mb-3 justify-items-center gap-1.5 rounded-lg px-1 pt-2.5 pb-2.5 font-semibold transition-colors duration-200 disabled:opacity-55"
			>
				<span className="bg-ed text-ed-ink ease-spring grid size-8 place-items-center rounded-md transition-transform duration-300 group-enabled:group-hover:-translate-y-px motion-reduce:transition-none">
					<Download strokeWidth={2} aria-hidden="true" className="size-[1.1rem]" />
				</span>
				<span className="max-w-full text-center leading-tight text-balance">{TOOL_LABELS.export()}</span>
			</button>
		</nav>
	);
}

/**
 * The inspector: a panel beside the rail on larger screens, which the rail opens and closes; on a
 * phone, the space under the picture, as below a video in a player app.
 */
export function Panel({
	open,
	onClose,
	children,
	footer,
	tool,
}: {
	open: boolean;
	onClose: () => void;
	children: ReactNode;
	footer?: ReactNode;
	/** Each tool keeps its own scroll position; one never scrolled starts at the top. */
	tool: ToolId;
}) {
	const scrolls = useRef(new Map<ToolId, number>());
	const asideRef = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		const aside = asideRef.current;
		if (aside) aside.scrollTop = scrolls.current.get(tool) ?? 0;
	}, [tool]);
	return (
		<div
			data-open={open}
			// Folded away, nothing in it can be reached by the keyboard or clicked.
			inert={!open}
			className={`border-line bg-bg flex h-full min-h-0 flex-col overflow-hidden max-md:border-t md:border-r ${open ? '' : 'max-md:hidden'}`}
		>
			<PanelContext value={onClose}>
				<aside
					key={tool}
					ref={asideRef}
					aria-label={m.inspector()}
					onScroll={(event) => {
						scrolls.current.set(tool, event.currentTarget.scrollTop);
					}}
					className="panel-in grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] auto-rows-max content-start gap-5 overflow-auto overscroll-contain [scrollbar-gutter:stable] px-5 pb-6 max-md:gap-4 max-md:pb-4 md:w-(--panel-w) [&>section]:-mx-5 [&>section]:px-5 [&>[data-panel-title]+section]:border-t-0 [&>[data-panel-title]+section]:pt-0 [&>[data-page]]:contents [&>[data-page]>section]:-mx-5 [&>[data-page]>section]:px-5 [&>[data-page]>[data-panel-title]+section]:border-t-0 [&>[data-page]>[data-panel-title]+section]:pt-0"
				>
					{children}
				</aside>
			</PanelContext>
			{footer && (
				<div className="border-line bg-bg grid flex-none gap-3.5 border-t px-5 pt-4 pb-5 max-md:pt-3 max-md:pb-3 md:w-(--panel-w)">
					{footer}
				</div>
			)}
		</div>
	);
}

export function PanelTitle({
	children,
	action,
	onBack,
}: {
	children: string;
	action?: ReactNode;
	/** A page opened inside the panel: the button going back to where it was opened from. */
	onBack?: () => void;
}) {
	const close = use(PanelContext);
	return (
		<div
			data-panel-title
			className={`bg-bg border-line sticky top-0 z-10 -mx-5 -mb-1 flex h-14 flex-none items-center gap-1 border-b pr-3 max-md:h-12 ${onBack ? 'pl-2' : 'pl-5'}`}
		>
			{onBack && (
				<IconButton label={m.back()} onClick={onBack}>
					<ChevronLeft className="size-5" />
				</IconButton>
			)}
			<h2 className="text-lead min-w-0 flex-1 truncate font-semibold tracking-[-0.015em]">{children}</h2>
			{action}
			{close && (
				<IconButton label={m.close_panel()} onClick={close}>
					<X className="size-5" />
				</IconButton>
			)}
		</div>
	);
}
