import { create } from 'zustand';
import { allowLeave } from './leave-guard';

/**
 * The installed app and its service worker (src/service-worker.ts): offline use, updates, and the
 * browser's own install prompt. Only the built site has a service worker; the dev server doesn't.
 */

interface InstallPrompt extends Event {
	prompt: () => Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
	interface WindowEventMap {
		beforeinstallprompt: InstallPrompt;
	}
	interface Navigator {
		connection?: { saveData?: boolean; effectiveType?: string };
	}
}

interface PwaState {
	/** A new version is ready: it takes over when the page reloads through `applyUpdate`. */
	updateReady: boolean;
	/** The browser offers to install the site as an app. */
	installable: boolean;
}

export const usePwa = create<PwaState>(() => ({ updateReady: false, installable: false }));

let registration: ServiceWorkerRegistration | null = null;
let installPrompt: InstallPrompt | null = null;
let controlled = false;
let silentWorker: ServiceWorker | null = null;
let reloading = false;

/** Whether the connection is one to spare: no data saver, not 2G. */
export function generousConnection(): boolean {
	const connection = navigator.connection;
	return !connection?.saveData && !/2g/.test(connection?.effectiveType ?? '');
}

let warmed = false;

/**
 * Caches the rest of the app in the background, once the page is idle, so it all works offline.
 * Asked by those who edit: someone reading a page downloads nothing more.
 */
export function warmApp() {
	if (warmed || !import.meta.env.PROD || !('serviceWorker' in navigator) || !generousConnection()) return;
	warmed = true;
	const ask = () => {
		void navigator.serviceWorker.ready.then(({ active }) => {
			active?.postMessage({ type: 'warm' });
		});
	};
	if ('requestIdleCallback' in window) requestIdleCallback(ask, { timeout: 10_000 });
	else setTimeout(ask, 3000);
}

/** Built JS and CSS files this page loaded, used to tell whether a worker serves the same build. */
function pageAssets(): string[] {
	return [
		...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'),
		...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]'),
	]
		.map((el) => new URL(el instanceof HTMLScriptElement ? el.src : el.href).pathname)
		.filter((path) => path.startsWith('/assets/'));
}

/** Whether `worker` already owns the exact assets running in this page. */
async function matchesPage(worker: ServiceWorker): Promise<boolean> {
	const paths = pageAssets();
	if (paths.length === 0) return false;
	return new Promise((resolve) => {
		const channel = new MessageChannel();
		const timer = setTimeout(() => {
			channel.port1.onmessage = null;
			resolve(false);
		}, 500);
		channel.port1.onmessage = (event: MessageEvent<unknown>) => {
			clearTimeout(timer);
			resolve(event.data === true);
		};
		try {
			worker.postMessage({ type: 'has', paths }, [channel.port2]);
		} catch {
			clearTimeout(timer);
			resolve(false);
		}
	});
}

async function handleWaiting(waiting: ServiceWorker) {
	if (await matchesPage(waiting)) {
		// The page already loaded this build from the network: let the new worker take over silently.
		silentWorker = waiting;
		waiting.postMessage({ type: 'update' });
		return;
	}
	usePwa.setState({ updateReady: true });
}

function watch(found: ServiceWorkerRegistration) {
	registration = found;
	if (found.waiting && navigator.serviceWorker.controller) void handleWaiting(found.waiting);
	found.addEventListener('updatefound', () => {
		const installing = found.installing;
		installing?.addEventListener('statechange', () => {
			if (installing.state !== 'installed') return;
			// The first worker of a visit is no update: it simply starts.
			if (navigator.serviceWorker.controller) void handleWaiting(installing);
		});
	});
}

export function startPwa() {
	window.addEventListener('beforeinstallprompt', (event) => {
		event.preventDefault();
		installPrompt = event;
		usePwa.setState({ installable: true });
	});
	window.addEventListener('appinstalled', () => {
		installPrompt = null;
		usePwa.setState({ installable: false });
	});

	if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
	controlled = Boolean(navigator.serviceWorker.controller);
	navigator.serviceWorker.addEventListener('controllerchange', () => {
		const active = navigator.serviceWorker.controller;
		if (!controlled) {
			controlled = Boolean(active);
			return;
		}
		if (reloading) return;
		if (active && active === silentWorker) {
			silentWorker = null;
			return;
		}
		silentWorker = null;
		if (!active) return;
		void matchesPage(active).then((same) => {
			if (!same) usePwa.setState({ updateReady: true });
		});
	});
	window.addEventListener('load', () => {
		navigator.serviceWorker
			.register('/sw.js')
			.then((found) => {
				watch(found);
				if (matchMedia('(display-mode: standalone)').matches) warmApp();
			})
			.catch(() => {
				// Without it the site still works, online.
			});
	});
	window.addEventListener('online', () => {
		void registration?.update().catch(() => {});
	});
	// Long sessions look for a new version now and then.
	setInterval(
		() => {
			if (document.visibilityState === 'visible') void registration?.update().catch(() => {});
		},
		60 * 60 * 1000,
	);
}

/**
 * Moves to the new version: the page loads again, at `href` (the page itself by default), once the
 * new worker has taken over. Files open are closed by it: the button asks first (UpdateButton).
 */
export function applyUpdate(href = location.href) {
	if (reloading) return;
	reloading = true;
	allowLeave();
	let done = false;
	const go = () => {
		if (done) return;
		done = true;
		clearTimeout(fallback);
		navigator.serviceWorker.removeEventListener('controllerchange', go);
		if (href === location.href) location.reload();
		else location.assign(href);
	};
	const waiting = registration?.waiting;
	if (!waiting || waiting.state === 'redundant') {
		if (href === location.href) location.reload();
		else location.assign(href);
		return;
	}
	const fallback = setTimeout(go, 3000);
	waiting.addEventListener('statechange', () => {
		if (waiting.state === 'redundant') go();
	});
	navigator.serviceWorker.addEventListener('controllerchange', go, { once: true });
	waiting.postMessage({ type: 'update' });
}

/**
 * Applies a ready update automatically whenever `canUpdate()` is true: both when a new version
 * arrives and when `subscribe` signals the app became idle (such as closing the last open file).
 */
export function autoUpdateWhenIdle(
	canUpdate: () => boolean,
	subscribe: (listener: () => void) => () => void,
	apply: () => void = applyUpdate,
): () => void {
	const check = () => {
		if (usePwa.getState().updateReady && canUpdate()) apply();
	};
	const unsubPwa = usePwa.subscribe(check);
	const unsubIdle = subscribe(check);
	check();
	return () => {
		unsubPwa();
		unsubIdle();
	};
}

/** Shows the browser's install question. */
export async function install() {
	if (!installPrompt) return;
	await installPrompt.prompt();
	const { outcome } = await installPrompt.userChoice;
	if (outcome === 'accepted') {
		installPrompt = null;
		usePwa.setState({ installable: false });
	}
}

/** Files shared with the installed app, taken from the service worker. */
export async function takeSharedFiles(): Promise<File[]> {
	const worker = (await navigator.serviceWorker?.ready)?.active;
	if (!worker) return [];
	return new Promise((resolve) => {
		const finish = (files: File[]) => {
			clearTimeout(timeout);
			navigator.serviceWorker.removeEventListener('message', onMessage);
			resolve(files);
		};
		const onMessage = (event: MessageEvent<{ type?: string; files?: File[] }>) => {
			if (event.data?.type !== 'shared') return;
			finish(event.data.files ?? []);
		};
		const timeout = setTimeout(() => {
			finish([]);
		}, 5000);
		navigator.serviceWorker.addEventListener('message', onMessage);
		navigator.serviceWorker.startMessages();
		worker.postMessage({ type: 'take-shared' });
	});
}
