import { type ComponentType, useState } from 'react';
import { type CommandGroup, CommandPalette as DsCommandPalette, Dialog } from 'xantoom-design/react';
import { m } from '@/paraglide/messages.js';

export interface Command {
	id: string;
	label: string;
	icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
	/** The key that does the same, shown beside it. */
	keys?: string;
	run: () => void;
}

/** Folds accents and case, so « regl » finds « Réglages ». */
function fold(text: string): string {
	return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Which group a command falls in, from its id. */
function groupOf(id: string): 'editors' | 'theme' | 'language' | 'actions' {
	if (id.startsWith('editor-')) return 'editors';
	if (id.startsWith('theme-')) return 'theme';
	if (id.startsWith('language-')) return 'language';
	return 'actions';
}

/**
 * Every action of the editor, found by typing a few letters (Ctrl or ⌘ + K): the design system's command palette,
 * shown while it is mounted.
 */
export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
	const [query, setQuery] = useState('');
	const needle = fold(query.trim());
	const shown = commands.filter((command) => fold(command.label).includes(needle));
	const names = {
		actions: m.command_actions(),
		editors: m.command_editors(),
		theme: m.theme_menu(),
		language: m.language_menu(),
	};
	const groups: CommandGroup[] = (['actions', 'editors', 'theme', 'language'] as const).map((id) => ({
		id,
		label: names[id],
		items: shown
			.filter((command) => groupOf(command.id) === id)
			.map((command) => {
				const Icon = command.icon;
				return {
					id: command.id,
					label: command.label,
					icon: <Icon className="size-5" aria-hidden="true" />,
					hint: command.keys ? <Keys keys={command.keys} /> : undefined,
					onSelect: command.run,
				};
			}),
	}));
	return (
		<DsCommandPalette
			open
			onClose={onClose}
			label={m.command_search()}
			placeholder={m.command_search()}
			query={query}
			onQueryChange={setQuery}
			groups={groups}
			empty={m.command_none()}
		/>
	);
}

/** A shortcut, each key in its own cap: "Ctrl Z". */
function Keys({ keys }: { keys: string }) {
	return (
		<span className="flex gap-1">
			{keys.split(' ').map((key) => (
				<kbd key={key} className="x-kbd">
					{key}
				</kbd>
			))}
		</span>
	);
}

export interface ShortcutGroup {
	title: string;
	shortcuts: [label: string, keys: string][];
}

/** The keyboard shortcuts of the editor on screen (the ? key), in the design system's dialog. */
export function ShortcutHelp({ groups, onClose }: { groups: ShortcutGroup[]; onClose: () => void }) {
	return (
		<Dialog open onClose={onClose} title={m.shortcuts_title()} closeLabel={m.shortcuts_close()}>
			<div className="grid gap-6">
				{groups.map((group) => (
					<section key={group.title} className="grid gap-1">
						<h2 className="text-small font-semibold">{group.title}</h2>
						{group.shortcuts.map(([label, keys]) => (
							<div
								key={label}
								className="border-line text-ui flex items-center justify-between gap-4 border-b py-2 last:border-b-0"
							>
								<span>{label}</span>
								<Keys keys={keys} />
							</div>
						))}
					</section>
				))}
			</div>
		</Dialog>
	);
}
