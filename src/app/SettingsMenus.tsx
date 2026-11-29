import { Moon, Sun } from 'lucide-react';
import { SystemIcon, ThemeCycle } from 'xantoom-design/react';
import { m } from '@/paraglide/messages.js';
import { locales } from '@/paraglide/runtime.js';
import { Flag } from '@/ui/Flag';
import { Menu } from '@/ui/Menu';
import { changeLocale, LOCALE_NAMES, useLocale } from './locale';
import { setThemeMode, type ThemeMode, useTheme } from './theme';

/** The language of the interface: the current one's flag, a menu of the others. */
export function LanguageMenu() {
	const locale = useLocale();
	return (
		<Menu
			label={m.language_menu()}
			title={m.language_menu()}
			value={locale}
			items={locales.map((code) => ({ value: code, label: LOCALE_NAMES[code], leading: <Flag locale={code} /> }))}
			onChange={changeLocale}
		>
			<Flag locale={locale} />
		</Menu>
	);
}

/** Light, dark or the system's theme: the design system's switch, one press to the next; the button shows the mode chosen. */
export function ThemeMenu() {
	const { mode } = useTheme();
	const name = (id: ThemeMode): string =>
		m.command_theme({ name: { light: m.theme_light(), dark: m.theme_dark(), system: m.theme_system() }[id] });
	return (
		<ThemeCycle
			value={mode}
			labels={{ system: name('system'), light: name('light'), dark: name('dark') }}
			icons={{
				system: <SystemIcon className="size-5" />,
				light: <Sun className="size-5" />,
				dark: <Moon className="size-5" />,
			}}
			onChange={setThemeMode}
		/>
	);
}
