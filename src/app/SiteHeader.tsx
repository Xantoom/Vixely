import { Link, useNavigate } from '@tanstack/react-router';
import { Menu as MenuIcon, MonitorDown } from 'lucide-react';
import { Menu as DsMenu, MenuItem as DsMenuItem } from 'xantoom-design/react';
import { m } from '@/paraglide/messages.js';
import { IconButton } from '@/ui/Button';
import { LogoMark } from '@/ui/Logo';
import { homeCopy } from './home/copy';
import { OpenFileButton } from './OpenFileButton';
import { install, usePwa } from './pwa';
import { LanguageMenu, ThemeMenu } from './SettingsMenus';
import { UpdateButton } from './UpdateButton';

/** The bar of the pages around the editors: the home page's sections, and a way in. */
export function SiteHeader() {
	const copy = homeCopy();
	const installable = usePwa((state) => state.installable);
	const navigate = useNavigate();
	const sections = [
		['editors', copy.nav.editors],
		['tasks', copy.nav.tasks],
		['formats', copy.nav.formats],
		['faq', copy.nav.faq],
	] as const;
	return (
		<header className="border-line sticky top-0 z-30 border-b bg-bg">
			<div className="mx-auto flex h-16 w-full max-w-[76rem] items-center gap-4 px-[clamp(1rem,4vw,2.5rem)] lg:gap-6">
				<Link
					to="/"
					aria-label={m.app_home()}
					className="hover:bg-sunken -ml-1.5 flex h-10 items-center gap-2.5 rounded-md px-1.5 transition-colors"
				>
					<LogoMark size={30} />
					<span className="text-lead font-bold tracking-[-0.02em]">Vixely</span>
				</Link>
				<nav aria-label={copy.nav.label} className="flex gap-5 max-md:hidden lg:gap-6">
					{sections.map(([hash, label]) => (
						<Link
							key={hash}
							to="/"
							hash={hash}
							className="text-ui text-fg-muted hover:text-fg flex h-10 items-center font-medium whitespace-nowrap transition-colors"
						>
							{label}
						</Link>
					))}
				</nav>
				<div className="flex-1" />
				<div className="flex items-center gap-1.5">
					<UpdateButton />
					{installable && (
						<IconButton
							label={m.app_install()}
							onClick={() => {
								void install();
							}}
						>
							<MonitorDown className="size-5" />
						</IconButton>
					)}
					<LanguageMenu />
					<ThemeMenu />
					<span className="inline-flex md:hidden">
						<DsMenu
							label={copy.nav.label}
							className="min-w-44"
							trigger={(props) => (
								<button
									{...props}
									type="button"
									aria-label={copy.nav.label}
									data-tip={props['aria-expanded'] ? undefined : copy.nav.label}
									className="text-fg-muted hover:bg-sunken hover:text-fg aria-expanded:bg-sunken aria-expanded:text-fg x-touch-target relative grid h-10 min-w-10 place-items-center rounded-lg transition-colors duration-150"
								>
									<MenuIcon className="size-5" aria-hidden="true" />
								</button>
							)}
						>
							{sections.map(([hash, label]) => (
								<DsMenuItem
									key={hash}
									onSelect={() => {
										void navigate({ to: '/', hash });
									}}
								>
									{label}
								</DsMenuItem>
							))}
						</DsMenu>
					</span>
					<OpenFileButton
						reading={copy.reading}
						className="text-ui ml-1.5 h-10 rounded-md px-4 max-sm:hidden"
					>
						{copy.nav.open}
					</OpenFileButton>
				</div>
			</div>
		</header>
	);
}
