import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { isTyping } from '@/editor/shortcuts';
import { EDITOR_ORDER, EDITORS, type MediaKind } from '@/editors/registry';
import { prepareOpening, useSession } from '@/media/session';
import { m } from '@/paraglide/messages.js';
import { fetchMessage } from './DropZone';
import { fetchFile, fileAddress } from './fetch-file';
import { filesFromDrop } from './files';
import { takeSharedFiles } from './pwa';
import { taskBySlug } from './tasks';

/**
 * Lets an editor take dropped files its own way, such as a video dropped on subtitles becoming
 * their preview. Returns true when it took them.
 */
type DropHandler = (files: File[]) => Promise<boolean>;

const handlers = new Set<DropHandler>();

async function runDropHandlers(files: File[]): Promise<boolean> {
	for (const candidate of handlers) {
		if (await candidate(files)) return true;
	}
	return false;
}

export function useDropHandler(next: DropHandler) {
	const ref = useRef(next);
	ref.current = next;
	useEffect(() => {
		const own: DropHandler = async (files) => ref.current(files);
		handlers.add(own);
		return () => {
			handlers.delete(own);
		};
	}, []);
}

interface LaunchParams {
	files: readonly FileSystemFileHandle[];
}

declare global {
	interface Window {
		/** Files the installed app is opened with, from the file explorer ("Open with Vixely"). */
		launchQueue?: { setConsumer: (consumer: (params: LaunchParams) => void) => void };
	}
}

function hasFiles(event: DragEvent): boolean {
	return event.dataTransfer?.types.includes('Files') ?? false;
}

/**
 * Files dropped anywhere in the window open, from the file explorer or the desktop: in the
 * editor on screen when they fit it, else in the editor made for them. The whole window shows
 * it takes them while they are dragged over.
 */
export function GlobalDrop() {
	const [over, setOver] = useState(false);
	const [pasteError, setPasteError] = useState<string | null>(null);
	const depth = useRef(0);
	const open = useSession((state) => state.open);
	const navigate = useNavigate();
	const path = useRouterState({ select: (state) => state.location.pathname });
	const editor: MediaKind | undefined =
		EDITOR_ORDER.find((kind) => EDITORS[kind].path === path) ??
		(path.startsWith('/tools/') ? taskBySlug(path.slice('/tools/'.length))?.editor : undefined);

	// Files the installed app is opened with, or shared with it from another app.
	const launched = useRef(false);
	useEffect(() => {
		if (launched.current) return;
		launched.current = true;
		const openLaunched = async (files: File[]) => {
			if (files.length === 0) return;
			const kind = await open(files);
			if (kind) await navigate({ to: EDITORS[kind].path });
		};
		window.launchQueue?.setConsumer((params) => {
			void Promise.allSettled(params.files.map(async (handle) => handle.getFile()))
				.then((results) =>
					results
						.filter((entry): entry is PromiseFulfilledResult<File> => entry.status === 'fulfilled')
						.map((entry) => entry.value),
				)
				.then(openLaunched)
				.catch(() => undefined);
		});
		if (new URLSearchParams(location.search).has('shared')) {
			history.replaceState(null, '', location.pathname);
			void takeSharedFiles()
				.then(openLaunched)
				.catch(() => undefined);
		}
	}, [open, navigate]);

	useEffect(() => {
		const onDragEnter = (event: DragEvent) => {
			if (!hasFiles(event)) return;
			prepareOpening();
			depth.current += 1;
			setOver(true);
		};
		const onDragLeave = (event: DragEvent) => {
			if (!hasFiles(event)) return;
			depth.current = Math.max(0, depth.current - 1);
			if (depth.current === 0) setOver(false);
		};
		const onDragOver = (event: DragEvent) => {
			if (!hasFiles(event) || !event.dataTransfer) return;
			// Without this the browser would open the file in the tab, leaving the app.
			event.preventDefault();
			event.dataTransfer.dropEffect = 'copy';
		};
		const resetDrag = () => {
			depth.current = 0;
			setOver(false);
		};
		const onDrop = (event: DragEvent) => {
			resetDrag();
			if (!hasFiles(event) || !event.dataTransfer) return;
			event.preventDefault();
			void filesFromDrop(event.dataTransfer)
				.then(async (files) => {
					if (files.length === 0) return;
					if (await runDropHandlers(files)) return;
					const kind = await open(files, editor);
					if (kind && kind !== editor) await navigate({ to: EDITORS[kind].path });
				})
				.catch(() => undefined);
		};
		window.addEventListener('dragenter', onDragEnter);
		window.addEventListener('dragleave', onDragLeave);
		window.addEventListener('dragover', onDragOver);
		window.addEventListener('dragend', resetDrag);
		window.addEventListener('blur', resetDrag);
		// Pasted files (a copied picture) open like dropped ones; a pasted address is downloaded.
		const onPaste = (event: ClipboardEvent) => {
			if (isTyping(event.target) || !event.clipboardData) return;
			const files = [...event.clipboardData.files];
			const text = event.clipboardData.getData('text/plain');
			if (files.length === 0 && !fileAddress(text)) return;
			event.preventDefault();
			void (async () => {
				const pasted = files.length > 0 ? files : [await fetchFile(text)];
				if (await runDropHandlers(pasted)) return;
				const kind = await open(pasted, editor);
				if (kind && kind !== editor) await navigate({ to: EDITORS[kind].path });
			})().catch((failure: unknown) => {
				useSession.setState({ error: null });
				setPasteError(fetchMessage(failure));
			});
		};
		window.addEventListener('drop', onDrop);
		window.addEventListener('paste', onPaste);
		// A file dialog opening, from any button of the app.
		const onClick = (event: MouseEvent) => {
			if (event.target instanceof HTMLInputElement && event.target.type === 'file') prepareOpening();
		};
		window.addEventListener('click', onClick, true);
		return () => {
			window.removeEventListener('click', onClick, true);
			window.removeEventListener('paste', onPaste);
			window.removeEventListener('dragenter', onDragEnter);
			window.removeEventListener('dragleave', onDragLeave);
			window.removeEventListener('dragover', onDragOver);
			window.removeEventListener('dragend', resetDrag);
			window.removeEventListener('blur', resetDrag);
			window.removeEventListener('drop', onDrop);
		};
	}, [open, navigate, editor]);

	if (pasteError && !over) {
		return (
			<div
				role="alert"
				className="bg-tip text-tip-ink text-sm fixed bottom-6 left-1/2 z-50 flex max-w-[min(36rem,calc(100%-2rem))] -translate-x-1/2 items-center gap-3 rounded-lg px-4 py-3 shadow-[0_0_0_1px_var(--tip-line),0_10px_15px_-3px_rgb(0_0_0/0.1),0_4px_6px_-4px_rgb(0_0_0/0.1)]"
			>
				<span className="flex-1">{pasteError}</span>
				<button
					type="button"
					className="font-semibold underline underline-offset-[3px]"
					onClick={() => {
						setPasteError(null);
					}}
				>
					{m.dismiss()}
				</button>
			</div>
		);
	}
	if (!over) return null;
	return (
		<div
			data-media={editor}
			className="pointer-events-none fixed inset-2 z-50 grid place-items-center rounded-lg border-2 border-dashed border-[var(--ed)] bg-[color-mix(in_srgb,var(--x-bg)_70%,transparent)]"
		>
			<span className="bg-ed text-ed-ink rounded-md px-4 py-2 text-md font-semibold">{m.drop_anywhere()}</span>
		</div>
	);
}
