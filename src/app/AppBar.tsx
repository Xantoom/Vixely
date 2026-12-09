import { Link } from '@tanstack/react-router';
import { EllipsisVertical, MonitorDown, Moon, Redo2, Search, Sun, Undo2 } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { Menu as DsMenu, MenuItem as DsMenuItem, MenuLabel, MenuSeparator, SystemIcon } from 'xantoom-design/react';
import { EDITOR_ORDER, EDITORS, type MediaKind } from '@/editors/registry';
import { m } from '@/paraglide/messages.js';
import { locales } from '@/paraglide/runtime.js';
import { IconButton } from '@/ui/Button';
import { Flag } from '@/ui/Flag';
import { MEDIA_ICONS } from '@/ui/icons';
import { LogoMark } from '@/ui/Logo';
import { EditorSwitcher } from './EditorSwitcher';
import { FileMenu } from './FileMenu';
import { changeLocale, LOCALE_NAMES, useLocale } from './locale';
import { install, usePwa } from './pwa';
import { LanguageMenu, ThemeMenu } from './SettingsMenus';
import { setThemeMode, useTheme } from './theme';
import { UpdateButton } from './UpdateButton';

export interface EditorActions {
	canUndo: boolean;
	canRedo: boolean;
	onUndo: () => void;
	onRedo: () => void;
	/** Opens the export settings. Absent while the editor has no export yet. */
	onExport?: () => void;
	exportActive?: boolean;
}

interface AppBarProps {
	/** Set inside an editor: shows the editors, the file name and the editing actions. */
	editor?: MediaKind;
	fileName?: string;
	actions?: EditorActions;
	/** Opens the search of actions (Ctrl or ⌘ + K). */
	onSearch?: () => void;
	/** The page's title for screen readers, in the bar so that it comes before the panel's headings. */
	heading?: string;
	/** The editor just left for this one, if any: the bar shows the move. */
	from?: MediaKind | null;
}

/**
 * The five editors side by side, the open one marked in its colour: one click to another. Coming
 * from another editor, the mark slides over from its tab.
 */
function EditorTabs({ current, from }: { current: MediaKind; from: MediaKind | null }) {
	const nav = useRef<HTMLElement>(null);
	const mark = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const highlight = mark.current;
		const previous = from && nav.current?.querySelector<HTMLElement>(`[data-media="${from}"]`);
		if (!highlight || !previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const target = highlight.getBoundingClientRect();
		const start = previous.getBoundingClientRect();
		// Moved and stretched, both drawn by the compositor: smooth even while the editor opens.
		const animation = highlight.animate(
			[
				{ transform: `translateX(${start.left - target.left}px) scaleX(${start.width / target.width})` },
				{ transform: 'none' },
			],
			{ duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
		);
		return () => {
			animation.cancel();
		};
	}, [from]);
	return (
		<nav ref={nav} aria-label={m.switch_editor()} className="bg-sunken flex gap-0.5 rounded-lg p-0.5">
			{EDITOR_ORDER.map((kind) => {
				const Icon = MEDIA_ICONS[kind];
				return (
					<Link
						key={kind}
						to={EDITORS[kind].path}
						data-media={kind}
						aria-current={kind === current ? 'page' : undefined}
						data-tip={EDITORS[kind].label()}
						className="group text-sm text-fg-faint hover:text-fg aria-[current=page]:text-fg relative flex h-8 items-center gap-2 rounded-[0.45rem] px-3 font-medium transition-colors duration-150 max-xl:px-2.5"
					>
						{kind === current && (
							// Under every tab's words, its own and the others' it slides past.
							<span
								ref={mark}
								aria-hidden="true"
								className="bg-raised absolute inset-0 z-0 origin-left rounded-[0.45rem] shadow-[0_1px_2px_rgb(0_0_0/0.08),0_0_0_1px_var(--x-line)]"
							/>
						)}
						<Icon
							className="group-aria-[current=page]:text-ed-text relative z-1 size-4 flex-none"
							strokeWidth={2}
							aria-hidden="true"
						/>
						<span className="relative z-1 max-xl:sr-only">{EDITORS[kind].label()}</span>
					</Link>
				);
			})}
		</nav>
	);
}

/** Search, language and theme folded behind one button on phones, where the editor's bar is tight. */
function MobileEditorMenu({ onSearch }: { onSearch?: () => void }) {
	const locale = useLocale();
	const { mode } = useTheme();
	const themes = [
		['light', m.theme_light(), <Sun key="light" className="size-4" aria-hidden="true" />],
		['dark', m.theme_dark(), <Moon key="dark" className="size-4" aria-hidden="true" />],
		['system', m.theme_system(), <SystemIcon key="system" className="size-4" aria-hidden="true" />],
	] as const;
	return (
		<span className="inline-flex sm:hidden">
			<DsMenu
				label={m.rail_more()}
				className="min-w-48"
				trigger={(props) => (
					<button
						{...props}
						type="button"
						aria-label={m.rail_more()}
						data-tip={props['aria-expanded'] ? undefined : m.rail_more()}
						className="text-fg-muted hover:bg-sunken hover:text-fg aria-expanded:bg-sunken aria-expanded:text-fg x-touch-target relative grid h-10 min-w-10 place-items-center rounded-lg transition-colors duration-150"
					>
						<EllipsisVertical className="size-[1.15rem]" aria-hidden="true" />
					</button>
				)}
			>
				{onSearch && (
					<>
						<DsMenuItem icon={<Search className="size-4" aria-hidden="true" />} onSelect={onSearch}>
							{m.search_list()}
						</DsMenuItem>
						<MenuSeparator />
					</>
				)}
				<MenuLabel>{m.language_menu()}</MenuLabel>
				{locales.map((code) => (
					<DsMenuItem
						key={code}
						icon={<Flag locale={code} />}
						checked={code === locale}
						onSelect={() => {
							if (code !== locale) changeLocale(code);
						}}
					>
						<span lang={code}>{LOCALE_NAMES[code]}</span>
					</DsMenuItem>
				))}
				<MenuSeparator />
				<MenuLabel>{m.theme_menu()}</MenuLabel>
				{themes.map(([id, label, icon]) => (
					<DsMenuItem
						key={id}
						icon={icon}
						checked={id === mode}
						onSelect={() => {
							setThemeMode(id);
						}}
					>
						{label}
					</DsMenuItem>
				))}
			</DsMenu>
		</span>
	);
}

export function AppBar({ editor, fileName, actions, onSearch, heading, from = null }: AppBarProps) {
	const installable = usePwa((state) => state.installable);

	return (
		<header
			className={`border-line bg-bg relative grid h-13 flex-none grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] max-md:grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b px-3 ${editor ? 'z-30' : ''}`}
		>
			{heading && <h1 className="sr-only">{heading}</h1>}
			<div className="flex min-w-0 items-center gap-1">
				{/* In an editor the mark sits over the tools' rail, centred on it, as large as Export's icon. */}
				<span className={editor ? 'grid flex-none place-items-center md:-ml-3 md:w-(--rail-w)' : 'contents'}>
					<Link
						to="/"
						aria-label={m.app_home()}
						data-tip={m.app_home()}
						className={`hover:bg-sunken x-touch-target relative grid size-9 flex-none place-items-center rounded-md transition-colors ${editor ? 'md:size-10' : ''}`}
					>
						<LogoMark size={26} className={editor ? 'md:size-8' : undefined} />
					</Link>
				</span>
				{editor && (
					<>
						<span className="md:hidden">
							<EditorSwitcher current={editor} />
						</span>
						{actions && (
							<span className="ml-0.5 flex min-w-0">
								<FileMenu editor={editor} fileName={fileName} unsaved={actions.canUndo} />
							</span>
						)}
					</>
				)}
			</div>

			<div className="max-md:hidden">{editor && <EditorTabs current={editor} from={from} />}</div>

			<div className="flex items-center justify-end gap-0.5">
				{editor && (
					<>
						<IconButton label={m.undo()} disabled={!actions?.canUndo} onClick={actions?.onUndo}>
							<Undo2 className="size-[1.15rem]" />
						</IconButton>
						<IconButton label={m.redo()} disabled={!actions?.canRedo} onClick={actions?.onRedo}>
							<Redo2 className="size-[1.15rem]" />
						</IconButton>
						<span className="bg-line mx-1.5 h-5 w-px max-sm:hidden" aria-hidden="true" />
					</>
				)}
				{onSearch && (
					<IconButton label={`${m.search_list()} (Ctrl K)`} onClick={onSearch} className="max-sm:hidden">
						<Search className="size-[1.15rem]" />
					</IconButton>
				)}
				<UpdateButton />
				{editor && <MobileEditorMenu onSearch={onSearch} />}
				<div className={`flex gap-0.5 ${editor ? 'max-sm:hidden' : ''}`}>
					{installable && !editor && (
						<IconButton
							label={m.app_install()}
							onClick={() => {
								void install();
							}}
						>
							<MonitorDown className="size-[1.15rem]" />
						</IconButton>
					)}
					<LanguageMenu />
					<ThemeMenu />
				</div>
			</div>
		</header>
	);
}
