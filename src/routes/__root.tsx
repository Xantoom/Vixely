import { createRootRoute, Link, Outlet } from '@tanstack/react-router';
import { useEffect } from 'react';
import { StatusPage } from 'xantoom-design/react';
import { GlobalDrop } from '@/app/GlobalDrop';
import { usePageHead } from '@/app/head';
import { LocaleContext, useRootLocale } from '@/app/locale';
import { SiteFooter } from '@/app/SiteFooter';
import { SiteHeader } from '@/app/SiteHeader';
import { EDITOR_ORDER, EDITORS } from '@/editors/registry';
import { m } from '@/paraglide/messages.js';
import { Tile } from '@/ui/Tile';

function NotFound() {
	usePageHead('404');
	// The server answers every address with the app: search engines learn here that this one is empty.
	useEffect(() => {
		const robots = document.createElement('meta');
		robots.name = 'robots';
		robots.content = 'noindex';
		document.head.append(robots);
		return () => {
			robots.remove();
		};
	}, []);
	return (
		<div className="flex min-h-full flex-col">
			<SiteHeader />
			<StatusPage code="404" title={m.not_found_title()} text={m.not_found_text()}>
				<ul className="x-list mb-2 w-[min(24rem,calc(100vw-3rem))] text-start">
					{EDITOR_ORDER.map((kind) => (
						<li key={kind}>
							<Link to={EDITORS[kind].path}>
								<Tile kind={kind} size="sm" />
								{EDITORS[kind].label()}
							</Link>
						</li>
					))}
				</ul>
				<Link to="/" className="x-button">
					{m.back_home()}
				</Link>
			</StatusPage>
			<SiteFooter />
		</div>
	);
}

function Root() {
	// A new language re-renders every page in place via context, keeping what is open and edited.
	const locale = useRootLocale();
	return (
		<LocaleContext value={locale}>
			<Outlet />
			<GlobalDrop />
		</LocaleContext>
	);
}

export const Route = createRootRoute({ component: Root, notFoundComponent: NotFound });
