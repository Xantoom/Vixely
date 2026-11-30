/**
 * Shared batch runner for editors exporting a list of files sequentially or with bounded
 * concurrency: handles abort, unique filenames, status updates, and fractional progress.
 */
export type ItemStatus = 'working' | 'done' | 'failed';

export interface BatchItem {
	id: number;
}

export interface RunBatchOptions<T extends BatchItem, M = undefined> {
	items: readonly T[];
	signal: AbortSignal;
	/** Items worked on at once. Defaults to 1 (sequential). */
	concurrency?: number;
	onStatus: (id: number, status: ItemStatus, meta?: M) => void;
	onProgress?: (fraction: number) => void;
	/** Runs one item; returns optional status metadata when it succeeds. */
	process: (item: T, helpers: { index: number; taken: Set<string>; report: (share: number) => void }) => Promise<M>;
	/** Called when an item throws (not on abort). */
	onError?: (error: unknown, item: T) => void;
}

/** Runs every item of a batch until finished or aborted; resolves with the count that succeeded. */
export async function runBatch<T extends BatchItem, M = undefined>({
	items,
	signal,
	concurrency = 1,
	onStatus,
	onProgress,
	process,
	onError,
}: RunBatchOptions<T, M>): Promise<number> {
	const taken = new Set<string>();
	let exported = 0;
	let cursor = 0;
	const total = items.length;

	const worker = async () => {
		while (!signal.aborted) {
			const index = cursor;
			if (index >= total) break;
			cursor += 1;
			const item = items[index];
			if (!item) break;
			onStatus(item.id, 'working');
			const report = (share: number) => {
				onProgress?.((index + share) / total);
			};
			try {
				const meta = await process(item, { index, taken, report });
				if (signal.aborted) break;
				exported += 1;
				onStatus(item.id, 'done', meta);
			} catch (error) {
				if (signal.aborted) break;
				onError?.(error, item);
				onStatus(item.id, 'failed');
			}
		}
	};

	await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), total) }, worker));
	return exported;
}
