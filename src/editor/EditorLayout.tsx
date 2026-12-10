import { useNavigate } from '@tanstack/react-router';
import { Download, House, Keyboard, Languages, Moon, Redo2, Scan, Sun, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { SystemIcon } from 'xantoom-design/react';
import { AppBar, type EditorActions } from '@/app/AppBar';
import { entranceSide, useEditorEntrance, useShownOnce } from '@/app/editor-motion';
import { changeLocale, LOCALE_NAMES } from '@/app/locale';
import { useTask } from '@/app/task-context';
import { setThemeMode, useTheme } from '@/app/theme';
import { EDITOR_ORDER, EDITORS, type MediaKind, TOOL_LABELS, type ToolId } from '@/editors/registry';
import { m } from '@/paraglide/messages.js';
import { getLocale, locales } from '@/paraglide/runtime.js';
import { MEDIA_ICONS, TOOL_ICONS } from '@/ui/icons';
import { holdLayout } from '@/ui/layout-motion';
import { Ambient } from './Ambient';
import { type Command, CommandPalette, type ShortcutGroup, ShortcutHelp } from './CommandPalette';
import { isTyping } from './shortcuts';
import { useStageZoom } from './ZoomStage';

/** Milliseconds the panel's column takes to open or close, as `duration-240` on the grid. */
const PANEL_MS = 240;

import { Panel, PanelTitle, Rail } from './ToolRail';

export { PanelTitle };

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
	// On a phone, from the top: the preview (or workspace), the timeline, the open panel, the tools.
	// With the panel shut, the stage takes what the timeline leaves so there is no gap above the rail.
	// With it open, the panel keeps a height of its own and a tall picture shrinks to leave it.
	const phoneRows = workspace
		? open
			? 'max-md:grid-rows-[auto_minmax(0,1fr)_auto]'
			: 'max-md:grid-rows-[minmax(0,1fr)_auto]'
		: open
			? 'max-md:grid-rows-[minmax(0,var(--stage-h))_auto_minmax(var(--panel-min),1fr)_auto]'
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
					'--panel-min': panelMinHeight(Boolean(inspectorFooter)),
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
							className={`bg-stage min-h-0 min-w-0 overflow-hidden max-md:order-1 md:row-span-2 ${open ? 'max-md:h-[40svh]' : ''}`}
						>
							{workspace}
						</section>
					) : (
						<>
							<section
								aria-label={m.preview()}
								className="bg-stage relative flex min-h-0 min-w-0 flex-col overflow-hidden max-md:order-1"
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
 * the screen for tall pictures while a tool is open below it, less when the panel needs the room.
 */
function stageHeight(aspect: number | undefined, open: boolean): string {
	if (!aspect || !Number.isFinite(aspect) || aspect <= 0) return '40svh';
	return `min(calc(100vw / ${aspect.toFixed(4)}), ${open ? 50 : 70}svh)`;
}

/**
 * The least height of the open panel on a phone: over a third of the screen, or what a 16:9 picture
 * at full width leaves (19.25rem is the app bar, the timeline and the tools), and always enough to
 * show its title, a choice or two and its footer.
 */
function panelMinHeight(footer: boolean): string {
	return `max(${footer ? 12.5 : 8.25}rem, min(36svh, 100svh - 56.25vw - 19.25rem))`;
}

/** The panel's heading, with an optional action (reset) and the button closing the panel. */
