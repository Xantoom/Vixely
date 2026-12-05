import { Moon, Sun } from 'lucide-react';
import { LanguageMenu as Languages, SystemIcon, ThemeCycle } from 'xantoom-design/react';
import { m } from '@/paraglide/messages.js';
import { locales } from '@/paraglide/runtime.js';
import { changeLocale, LOCALE_NAMES, useLocale } from './locale';
import { setThemeMode, type ThemeMode, useTheme } from './theme';

/** The design system's language menu: the language icon, then every language with its flag and its own name. */
export function LanguageMenu() {
	const locale = useLocale();
	return (
		<Languages
			label={m.language_menu()}
			value={locale}
			onChange={changeLocale}
			languages={locales.map((code) => ({ code, name: LOCALE_NAMES[code], flag: code === 'en' ? 'gb' : 'fr' }))}
		/>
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
