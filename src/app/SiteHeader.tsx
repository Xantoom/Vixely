import { Link, useNavigate } from '@tanstack/react-router';
import { Menu as MenuIcon, MonitorDown } from 'lucide-react';
import { Menu as DsMenu, MenuItem as DsMenuItem } from '@/components/ui';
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
		<header className="x-site-header">
			<div className="x-container">
				<Link to="/" aria-label={m.app_home()} className="x-site-name">
					<LogoMark size={30} />
					<span translate="no">Vixely</span>
				</Link>
				<nav aria-label={copy.nav.label}>
					{sections.map(([hash, label]) => (
						// A part of the home page, not a page: the router's "current" look would stay on after scrolling away.
						<Link
							key={hash}
							to="/"
							hash={hash}
							activeOptions={{ includeHash: true }}
							className="x-navlink aria-[current=page]:not-hover:bg-transparent aria-[current=page]:not-hover:text-fg-muted"
						>
							{label}
						</Link>
					))}
				</nav>
				<div data-end="">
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
					<DsMenu
						label={copy.nav.label}
						className="min-w-44"
						trigger={(props) => (
							<IconButton {...props} data-menu="" label={copy.nav.label} className="md:hidden">
								<MenuIcon className="size-5" aria-hidden="true" />
							</IconButton>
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
					{/* On phones the page's own drop zone is the way in. */}
					<span className="ms-1.5 max-sm:hidden">
						<OpenFileButton reading={copy.reading}>{copy.nav.open}</OpenFileButton>
					</span>
				</div>
			</div>
		</header>
	);
}
