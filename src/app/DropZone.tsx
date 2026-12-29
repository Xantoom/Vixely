import { useNavigate } from '@tanstack/react-router';
import { Link2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { EDITOR_ORDER, EDITORS, type MediaKind } from '@/editors/registry';
import { type OpenError, useSession } from '@/media/session';
import { m } from '@/paraglide/messages.js';
import { Button } from '@/ui/Button';
import { Tile } from '@/ui/Tile';
import { FetchFileError, fetchFile, fetchSample } from './fetch-file';

/** What went wrong downloading a file, for the person who asked. */
export function fetchMessage(failure: unknown): string {
	if (failure instanceof FetchFileError) {
		if (failure.reason === 'address') return m.url_error_address();
		if (failure.reason === 'status') return m.url_error_status({ status: String(failure.status ?? '') });
		return m.url_error_blocked();
	}
	return m.error_unknown();
}

function errorMessage(error: OpenError): string {
	if (error.reason === 'skipped') return m.batch_skipped({ count: error.count });
	if (error.reason === 'legacy') return m.error_legacy({ format: error.format ?? '' });
	if (error.reason === 'read') return m.error_read();
	return m.error_unknown();
}

/**
 * Where files come in. Identifies the dropped file and opens the editor made for it, so the user
 * never has to know in advance which editor to pick.
 */
/** `prefer` is the editor the zone sits in: files that fit it open there, a video's audio included. */
export function DropZone({
	compact = false,
	large = false,
	prefer,
}: {
	compact?: boolean;
	large?: boolean;
	prefer?: MediaKind;
}) {
	const open = useSession((state) => state.open);
	const reading = useSession((state) => state.reading);
	const error = useSession((state) => state.error);
	const navigate = useNavigate();

	const [address, setAddress] = useState('');
	const [downloading, setDownloading] = useState(false);
	const [fetchError, setFetchError] = useState<string | null>(null);

	const openFiles = async (files: File[]) => {
		const kind = await open(files, prefer);
		// Already in its editor (a task page included): it opens right here.
		if (kind && kind !== prefer) await navigate({ to: EDITORS[kind].path });
	};

	const download = async (get: () => Promise<File>) => {
		setDownloading(true);
		setFetchError(null);
		try {
			await openFiles([await get()]);
			setAddress('');
		} catch (failure) {
			setFetchError(fetchMessage(failure));
		} finally {
			setDownloading(false);
		}
	};

	return (
		<div className="grid grid-cols-[minmax(0,1fr)] gap-3">
			{/* Dropped files, folders included, are taken anywhere in the window (GlobalDrop): a press here chooses them. */}
			<label
				className={`x-dropzone not-hover:bg-raised content-center ${
					large ? 'min-h-[clamp(20rem,52vh,34rem)]' : compact ? 'min-h-[clamp(14rem,34vh,22rem)]' : 'min-h-60'
				}`}
			>
				{/* In an editor, its own kind of file; on the home page, every kind. Others still open. */}
				<span className="mb-3 flex gap-2" aria-hidden="true">
					{(prefer ? [prefer] : EDITOR_ORDER).map((kind) => (
						<Tile key={kind} kind={kind} size="lg" />
					))}
				</span>
				<strong className="text-lg font-semibold text-fg">
					{reading ?? (
						<>
							<span className="pointer-coarse:hidden">{m.drop_title()}</span>
							{/* Phones choose files rather than drop them. */}
							<span className="hidden pointer-coarse:inline">{m.drop_tap()}</span>
						</>
					)}
				</strong>
				{!reading && (
					<span className="pointer-coarse:hidden text-base text-fg-muted">
						{m.drop_or()}{' '}
						<span className="text-fg underline underline-offset-[3px]">{m.drop_choose()}</span>
					</span>
				)}
				<input
					type="file"
					multiple
					aria-describedby={error ? 'drop-error' : undefined}
					onChange={(event) => {
						void openFiles([...(event.target.files ?? [])]);
						event.target.value = '';
					}}
				/>
			</label>
			<div className="flex flex-wrap gap-2">
				<form
					className="flex min-w-[min(16rem,100%)] flex-1 gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						if (address.trim()) void download(async () => fetchFile(address));
					}}
				>
					<span className="x-search min-w-0 flex-1">
						<Link2 aria-hidden="true" />
						<input
							type="url"
							className="x-input"
							aria-label={m.url_label()}
							value={address}
							placeholder={m.url_placeholder()}
							onChange={(event) => {
								setAddress(event.target.value);
							}}
						/>
					</span>
					<Button
						type="submit"
						busy={downloading}
						disabled={!address.trim()}
						className="disabled:border-line-strong disabled:opacity-65"
					>
						{downloading ? m.url_reading() : m.url_open()}
					</Button>
				</form>
				{import.meta.env.DEV && prefer && (
					<Button
						busy={downloading}
						onClick={() => {
							void download(async () => fetchSample(prefer));
						}}
					>
						<Sparkles className="size-[1.1rem]" aria-hidden="true" />
						{m.sample_try()}
					</Button>
				)}
			</div>
			{fetchError && (
				<p role="alert" className="text-sm text-danger max-w-[70ch]">
					{fetchError}
				</p>
			)}
			{error && (
				<p
					id="drop-error"
					role="alert"
					className={`text-sm max-w-[70ch] ${error.reason === 'skipped' ? 'text-fg-faint' : 'text-danger'}`}
				>
					{errorMessage(error)}
				</p>
			)}
		</div>
	);
}
