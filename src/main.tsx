import { createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { tooltips } from 'xantoom-design/js';
import { countPage } from './app/analytics';
import { ErrorScreen } from './app/ErrorScreen';
import { barePath, localePath, setAddressReplacer, startLocale } from './app/locale';
import { autoUpdateWhenIdle, startPwa, warmApp } from './app/pwa';
import { isMediaKind } from './editors/registry';
import { clearLeftovers } from './media/leftovers';
import { hasOpenFile, useSession } from './media/session';
import { routeTree } from './routeTree.gen';
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles/app.css';

startLocale();
// One shared tooltip for every [data-tip], on mouse hover, keyboard focus and a touch tap.
tooltips();

const router = createRouter({
	routeTree,
	// The router sees addresses without their language, which is added back on the way out.
	rewrite: {
		input: ({ url }) => {
			const bare = barePath(url.pathname);
			if (bare === url.pathname) return undefined;
			url.pathname = bare;
			return url;
		},
		output: ({ url }) => {
			const localized = localePath(url.pathname);
			if (localized === url.pathname) return undefined;
			url.pathname = localized;
			return url;
		},
	},
	defaultErrorComponent: ErrorScreen,
	defaultPreload: 'intent',
	scrollRestoration: true,
});

// A new language: the address changes in place, and a new rewrite has the router write its links
// again with the new prefix.
setAddressReplacer((href) => {
	router.history.replace(href, router.history.location.state);
	router.update({ ...router.options, rewrite: { ...router.options.rewrite } });
});

declare module '@tanstack/react-router' {
	interface Register {
		router: typeof router;
	}
}

startPwa();
if ('requestIdleCallback' in window) requestIdleCallback(() => void clearLeftovers(), { timeout: 5000 });
else setTimeout(() => void clearLeftovers(), 1000);
// Work used to be kept across closed tabs, with copies of the files: what is left of it goes.
try {
	indexedDB.deleteDatabase('vixely-session');
} catch {
	// Storage refused (a private window): there is nothing kept either.
}

/**
 * A new version takes over automatically whenever no file is loaded in an editor (and none is being
 * opened). With a file open, the button in the bar asks before reloading.
 */
autoUpdateWhenIdle(
	() => {
		const state = useSession.getState();
		return !hasOpenFile(state) && state.reading === null;
	},
	(listener) => useSession.subscribe(listener),
);

// Counted once the page has its title, which its own effects set.
router.subscribe('onResolved', ({ toLocation }) => {
	const section = barePath(toLocation.pathname).split('/')[1] ?? '';
	if (section === 'tools' || isMediaKind(section)) warmApp();
	setTimeout(() => {
		countPage(barePath(toLocation.pathname));
	}, 300);
});

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
	<StrictMode>
		<RouterProvider router={router} />
	</StrictMode>,
);
