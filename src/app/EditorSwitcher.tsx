import { useNavigate } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { Menu as DsMenu, MenuItem as DsMenuItem } from 'xantoom-design/react';
import { EDITOR_ORDER, EDITORS, type MediaKind } from '@/editors/registry';
import { m } from '@/paraglide/messages.js';
import { Tile } from '@/ui/Tile';

/** Shows which editor is open, in its colour, and lets the user jump to another one. */
export function EditorSwitcher({ current }: { current: MediaKind }) {
	const navigate = useNavigate();

	return (
		<DsMenu
			label={m.switch_editor()}
			className="min-w-56"
			trigger={(props) => (
				<button
					{...props}
					type="button"
					data-tip={props['aria-expanded'] ? undefined : m.switch_editor()}
					className="hover:bg-sunken aria-expanded:bg-sunken flex h-11 items-center gap-2.5 rounded-md pr-2.5 pl-1.5 transition-colors"
				>
					<Tile kind={current} size="lg" />
					<span className="text-body font-semibold tracking-[-0.015em] max-sm:sr-only">
						{EDITORS[current].label()}
					</span>
					<ChevronDown size={14} className="text-fg-faint" aria-hidden="true" />
				</button>
			)}
		>
			{EDITOR_ORDER.map((kind) => (
				<DsMenuItem
					key={kind}
					icon={<Tile kind={kind} size="sm" />}
					checked={kind === current}
					onSelect={() => {
						if (kind !== current) void navigate({ to: EDITORS[kind].path });
					}}
				>
					{EDITORS[kind].label()}
				</DsMenuItem>
			))}
		</DsMenu>
	);
}
