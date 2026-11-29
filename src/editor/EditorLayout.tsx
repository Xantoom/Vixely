import { useNavigate } from '@tanstack/react-router';
import {
	ChevronLeft,
	Download,
	Ellipsis,
	House,
	Keyboard,
	Languages,
	Moon,
	Redo2,
	Scan,
	Sun,
	Undo2,
	X,
	ZoomIn,
	ZoomOut,
} from 'lucide-react';
import {
	createContext,
	Fragment,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from 'react';
import { SystemIcon } from 'xantoom-design/react';
import { AppBar, type EditorActions } from '@/app/AppBar';
import { entranceSide, useEditorEntrance, useShownOnce } from '@/app/editor-motion';
import { changeLocale, LOCALE_NAMES } from '@/app/locale';
import { useTask } from '@/app/task-context';
import { setThemeMode, useTheme } from '@/app/theme';
import { EDITOR_ORDER, EDITORS, type MediaKind, TOOL_LABELS, type ToolId } from '@/editors/registry';
import { m } from '@/paraglide/messages.js';
import { getLocale, locales } from '@/paraglide/runtime.js';
import { IconButton } from '@/ui/Button';
import { MEDIA_ICONS, TOOL_ICONS } from '@/ui/icons';
import { holdLayout } from '@/ui/layout-motion';
import { Menu } from '@/ui/Menu';
import { fadeMask, useOverflowEdges } from '@/ui/use-overflow-edges';
import { Ambient } from './Ambient';
import { type Command, CommandPalette, type ShortcutGroup, ShortcutHelp } from './CommandPalette';
import { isTyping } from './shortcuts';
import { useStageZoom } from './ZoomStage';

/** Milliseconds the panel's column takes to open or close, as `duration-240` on the grid. */
const PANEL_MS = 240;

/** Tools a phone's bar shows beside Export; past that, the last place opens the others. */
const PHONE_TOOLS = 4;

/** Lets the panel's own title close the panel. */
const PanelContext = createContext<(() => void) | null>(null);

function Rail({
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
								className={`group text-caption enabled:hover:bg-sunken enabled:hover:text-fg disabled:opacity-40 aria-pressed:text-ed-text relative grid min-w-[4.5rem] aria-pressed:hover:bg-transparent flex-1 justify-items-center gap-1.5 rounded-lg px-1 pt-3 pb-2.5 font-medium text-fg-faint transition-colors duration-200 md:flex-none ${hidden ? 'max-md:hidden' : ''}`}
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
				className="group text-caption text-ed-text enabled:hover:bg-ed-soft aria-pressed:bg-ed-soft relative m-1.5 grid min-w-15 flex-none md:mx-1.5 md:mt-0 md:mb-3 justify-items-center gap-1.5 rounded-lg px-1 pt-2.5 pb-2.5 font-semibold transition-colors duration-200 disabled:opacity-40"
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
function Panel({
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
					className="panel-in grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] auto-rows-max content-start gap-5 overflow-auto overscroll-contain [scrollbar-gutter:stable] px-5 pb-6 md:w-(--panel-w) [&>section]:-mx-5 [&>section]:px-5 [&>[data-panel-title]+section]:border-t-0 [&>[data-panel-title]+section]:pt-0 [&>[data-page]]:contents [&>[data-page]>section]:-mx-5 [&>[data-page]>section]:px-5 [&>[data-page]>[data-panel-title]+section]:border-t-0 [&>[data-page]>[data-panel-title]+section]:pt-0"
				>
					{children}
				</aside>
			</PanelContext>
			{footer && (
				<div className="border-line grid gap-3.5 border-t px-5 pt-4 pb-5 max-md:pt-3 max-md:pb-3 md:w-(--panel-w)">
					{footer}
				</div>
			)}
		</div>
	);
}

interface EditorLayoutProps {
	kind: MediaKind;
	fileName?: string;
	tool: ToolId;
	onTool: (tool: ToolId) => void;
	/** Tools shown in the rail, when they differ from the editor's usual ones (in a batch). */
	tools?: ToolId[];
	actions?: EditorActions;
	viewer?: ReactNode;
	timeline?: ReactNode;
	/** Takes the place of the preview and the timeline, for editors laid out their own way. */
	workspace?: ReactNode;
	/** The bar along the bottom of the preview: zoom, the size of the picture, the comparison. */
	status?: ReactNode;
	/**
	 * Width over height of the picture shown. On a phone the picture spans the screen's width at
	 * the top, as in a video app, and this sets its height.
	 */
	aspect?: number;
	/** Null before a file is open: there is nothing to show in it yet. */
	inspector: ReactNode | null;
	/** Sticks to the bottom of the inspector, for the final action of a panel. */
	inspectorFooter?: ReactNode;
	/** Whether the panel starts open; editors whose workspace needs the room start with it closed. */
	panelOpenAtStart?: boolean;
	/** A picture of the file, blurred behind the preview. */
	ambient?: ImageBitmap | null;
}

/**
 * The shared layout of every editor: tools on the left, their panel beside them, the preview in
 * the middle with its bar of zoom along its bottom, and the timeline below. On a phone, as in a
 * video app: the picture spans the width at the top, the timeline and the tool's settings follow,
 * and the tools sit in a bottom bar within thumb reach.
 */
export function EditorLayout({
	kind,
	fileName,
	tool,
	onTool,
	tools,
	actions,
	viewer,
	timeline,
	workspace,
	status,
	aspect,
	inspector,
	inspectorFooter,
	panelOpenAtStart = true,
	ambient = null,
}: EditorLayoutProps) {
	const editor = EDITORS[kind];
	const task = useTask();
	const from = useEditorEntrance(kind);
	const settled = useShownOnce(from !== null);
	// Open from the start, on a phone too: there it sits under the picture, as a video's details do.
	const [panelOpen, setPanelOpen] = useState(panelOpenAtStart);
	// The columns slide open or shut; meanwhile what measures itself waits for them to settle.
	const setOpen = useCallback((next: boolean) => {
		setPanelOpen((current) => {
			if (current !== next) holdLayout(PANEL_MS + 40);
			return next;
		});
	}, []);
	const open = panelOpen && inspector !== null;
	const close = () => {
		setOpen(false);
	};
	// A tool chosen otherwise than on the rail, by a shortcut or a link, opens its panel too.
	const shownTool = useRef(tool);
	useEffect(() => {
		if (shownTool.current === tool) return;
		shownTool.current = tool;
		setOpen(true);
	}, [tool, setOpen]);
	// Choosing a tool opens its panel; choosing the open one again closes it.
	const select = (next: ToolId) => {
		if (open && next === tool) {
			setOpen(false);
			return;
		}
		setOpen(true);
		onTool(next);
	};
	const [dialog, setDialog] = useState<'palette' | 'help' | null>(null);
	const navigate = useNavigate();
	const { mode: themeMode } = useTheme();
	const zoomable = status !== undefined;
	// On a phone the picture spans the width at the height its shape needs, as in a video app's
	// player, rather than filling the screen between black bars.
	const sized = aspect !== undefined && Number.isFinite(aspect) && aspect > 0;
	// On a phone, from the top: the preview (or workspace), the timeline, the open panel, the tools.
	const phoneRows = workspace
		? open
			? 'max-md:grid-rows-[auto_minmax(0,1fr)_auto]'
			: 'max-md:grid-rows-[minmax(0,1fr)_auto]'
		: open
			? 'max-md:grid-rows-[auto_auto_minmax(0,1fr)_auto]'
			: sized
				? 'max-md:grid-rows-[auto_minmax(0,1fr)_auto]'
				: 'max-md:grid-rows-[minmax(0,1fr)_auto_auto]';

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !isTyping(null)) {
				event.preventDefault();
				setDialog('palette');
			} else if (event.key === '?' && !isTyping(event.target)) {
				event.preventDefault();
				setDialog('help');
			}
		};
		window.addEventListener('keydown', onKeyDown);
		return () => {
			window.removeEventListener('keydown', onKeyDown);
		};
	}, []);

	const commands = (): Command[] => {
		const zoom = useStageZoom.getState();
		return [
			...(tools ?? editor.tools).map((id) => ({
				id: `tool-${id}`,
				label: TOOL_LABELS[id](),
				icon: TOOL_ICONS[id],
				run: () => {
					setOpen(true);
					onTool(id);
				},
			})),
			...(actions?.onExport
				? [{ id: 'export', label: m.export(), icon: Download, run: () => shownActions?.onExport?.() }]
				: []),
			...(actions
				? [
						{ id: 'undo', label: m.undo(), icon: Undo2, keys: 'Ctrl Z', run: actions.onUndo },
						{ id: 'redo', label: m.redo(), icon: Redo2, keys: 'Ctrl ⇧ Z', run: actions.onRedo },
					]
				: []),
			...(zoomable
				? [
						{
							id: 'zoom-in',
							label: m.zoom_in(),
							icon: ZoomIn,
							keys: '+',
							run: () => {
								zoom.zoomBy(1.25);
							},
						},
						{
							id: 'zoom-out',
							label: m.zoom_out(),
							icon: ZoomOut,
							keys: '−',
							run: () => {
								zoom.zoomBy(0.8);
							},
						},
						{
							id: 'zoom-fit',
							label: m.zoom_fit(),
							icon: Scan,
							keys: '0',
							run: () => {
								zoom.setZoom(null);
							},
						},
					]
				: []),
			...EDITOR_ORDER.filter((other) => other !== kind).map((other) => ({
				id: `editor-${other}`,
				label: EDITORS[other].page(),
				icon: MEDIA_ICONS[other],
				run: () => void navigate({ to: EDITORS[other].path }),
			})),
			...(
				[
					['light', m.theme_light(), Sun],
					['dark', m.theme_dark(), Moon],
					['system', m.theme_system(), SystemIcon],
				] as const
			)
				.filter(([id]) => id !== themeMode)
				.map(([id, name, icon]) => ({
					id: `theme-${id}`,
					label: m.command_theme({ name }),
					icon,
					run: () => {
						setThemeMode(id);
					},
				})),
			...locales
				.filter((locale) => locale !== getLocale())
				.map((locale) => ({
					id: `language-${locale}`,
					label: LOCALE_NAMES[locale],
					icon: Languages,
					run: () => {
						changeLocale(locale);
					},
				})),
			{
				id: 'help',
				label: m.shortcut_help(),
				icon: Keyboard,
				keys: '?',
				run: () => {
					setDialog('help');
				},
			},
			{ id: 'home', label: m.command_home(), icon: House, run: () => void navigate({ to: '/' }) },
		];
	};

	const shortcuts = (): ShortcutGroup[] => [
		{
			title: m.shortcuts_general(),
			shortcuts: [
				[m.shortcut_search(), 'Ctrl K'],
				[m.shortcut_undo(), 'Ctrl Z'],
				[m.shortcut_redo(), 'Ctrl ⇧ Z'],
				[m.shortcut_reset(), m.shortcut_double_click()],
				[m.shortcut_help(), '?'],
			],
		},
		...(zoomable
			? [
					{
						title: m.shortcuts_view(),
						shortcuts: [
							[m.shortcut_zoom(), '+ −'],
							[m.shortcut_fit(), '0'],
							[m.shortcut_zoom_wheel(), m.shortcut_wheel()],
							[m.shortcut_pan_wheel(), `⇧ ${m.shortcut_wheel()}`],
							[m.shortcut_pan(), m.shortcut_drag()],
							[m.shortcut_compare(), 'C'],
						] satisfies [string, string][],
					},
				]
			: []),
		...(editor.timed
			? [
					{
						title: m.shortcuts_playback(),
						shortcuts: [
							[m.shortcut_play(), m.key_space()],
							[m.shortcut_step(), '← →'],
							[m.shortcut_step_long(), '⇧ ← →'],
							[m.shortcut_ends(), m.key_home_end()],
							...(kind === 'gif'
								? []
								: ([
										[m.shortcut_trim(), 'I O'],
										[m.shortcut_cut(), m.key_delete()],
									] satisfies [string, string][])),
						] satisfies [string, string][],
					},
				]
			: []),
	];

	const shownActions = actions && {
		...actions,
		onExport:
			actions.onExport &&
			(() => {
				setOpen(true);
				actions.onExport?.();
			}),
	};

	return (
		<div
			data-media={kind}
			className="relative flex h-full min-h-0 flex-col overflow-hidden [--panel-w:clamp(19.5rem,23vw,27rem)] [--rail-w:clamp(5.25rem,5.5vw,6rem)]"
		>
			<AppBar
				editor={kind}
				heading={task ? task.title() : editor.page()}
				fileName={fileName}
				actions={shownActions}
				from={from}
				onSearch={() => {
					setDialog('palette');
				}}
			/>
			{dialog === 'palette' && (
				<CommandPalette
					commands={commands()}
					onClose={() => {
						setDialog(null);
					}}
				/>
			)}
			{dialog === 'help' && (
				<ShortcutHelp
					groups={shortcuts()}
					onClose={() => {
						setDialog(null);
					}}
				/>
			)}
			<div
				style={{
					'--stage-h': stageHeight(aspect, open),
					'--editor-side': from ? entranceSide(from, kind) : undefined,
				}}
				// The panel's column slides open and shut, the stage following it (sizes measured in
				// JavaScript wait meanwhile). Coming from another editor, the frame stays put: only what
				// it shows comes in, from that editor's side.
				className={`ease-out grid min-h-0 flex-1 grid-cols-1 transition-[grid-template-columns] duration-240 md:grid-rows-[minmax(0,1fr)_auto] ${phoneRows} ${open ? 'md:grid-cols-[var(--rail-w)_var(--panel-w)_minmax(0,1fr)]' : 'md:grid-cols-[var(--rail-w)_0px_minmax(0,1fr)]'}`}
			>
				<div className="z-30 max-md:order-4 md:row-span-2">
					<Rail
						tools={(tools ?? editor.tools).filter((id) => id !== 'export')}
						current={tool}
						open={open}
						onSelect={(next) => {
							if (next === 'export' && !(open && tool === 'export')) shownActions?.onExport?.();
							else select(next);
						}}
						disabled={inspector === null}
						exportable={Boolean(actions?.onExport)}
					/>
				</div>
				<div className="min-h-0 max-md:order-3 md:row-span-2">
					<Panel open={open} onClose={close} footer={inspectorFooter} tool={tool}>
						{inspector}
					</Panel>
				</div>
				{/* Laid out by the grid around it, as if it weren't there. */}
				<main className="contents">
					{workspace ? (
						<section
							aria-label={m.preview()}
							className={`bg-canvas min-h-0 min-w-0 overflow-hidden max-md:order-1 md:row-span-2 ${open ? 'max-md:h-[45svh]' : ''}`}
						>
							{workspace}
						</section>
					) : (
						<>
							<section
								aria-label={m.preview()}
								className={`bg-canvas relative flex min-h-0 min-w-0 flex-col overflow-hidden max-md:order-1 ${open || sized ? 'max-md:h-(--stage-h)' : ''}`}
							>
								{ambient && <Ambient bitmap={ambient} className={from ? 'glow-in' : ''} />}
								{/* A box with a definite size, so the media can be contained in it whatever its resolution. */}
								<div className="relative min-h-0 flex-1">
									<div
										// The whole stage: the picture leaves itself the room it needs, and zoomed in
										// it reaches every edge.
										className={`absolute inset-0 flex items-center justify-center ${from ? 'stage-in' : ''}`}
									>
										{/* Its pictures wait for the editor to show first. */}
										{settled && viewer}
									</div>
								</div>
								{status && (
									<div
										data-status
										className="relative flex h-13 min-w-0 flex-none items-center gap-1 px-4 max-md:hidden"
									>
										{status}
									</div>
								)}
							</section>
							<div className="min-w-0 max-md:order-2 max-md:self-start">{timeline}</div>
						</>
					)}
				</main>
			</div>
		</div>
	);
}

/**
 * How tall the preview is on a phone: the picture at the full width of the screen, up to half
 * the screen for tall pictures while a tool is open below it.
 */
function stageHeight(aspect: number | undefined, open: boolean): string {
	if (!aspect || !Number.isFinite(aspect) || aspect <= 0) return '40svh';
	return `min(calc(100vw / ${aspect.toFixed(4)}), ${open ? 50 : 70}svh)`;
}

/** The panel's heading, with an optional action (reset) and the button closing the panel. */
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
