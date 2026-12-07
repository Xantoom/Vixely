import { onFilesClosed } from '@/media/session';

const DEFAULT_IDLE_MS = 45_000;

export interface IdleWorker {
	/** Returns the shared worker, spawning it lazily and pausing its idle timer. */
	acquire: () => Worker;
	/** Marks one active user done; terminates the worker after `idleMs` once none remain. */
	release: () => void;
	/** Immediately terminates the worker (e.g. on abort, cancel, or fatal error). */
	terminate: () => void;
}

/**
 * Manages a lazily-created singleton Web Worker that stays warm across consecutive jobs (preserving
 * compiled WebAssembly modules and Rayon thread pools) and terminates automatically when idle or
 * when all files are closed so WASM linear memory is reclaimed.
 */
export function createIdleWorker(factory: () => Worker, options?: { idleMs?: number }): IdleWorker {
	const idleMs = options?.idleMs ?? DEFAULT_IDLE_MS;
	let worker: Worker | null = null;
	let active = 0;
	let idleTimer: ReturnType<typeof setTimeout> | null = null;

	const clearTimer = () => {
		if (idleTimer !== null) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
	};

	const terminateIfIdle = () => {
		clearTimer();
		if (worker && active === 0) {
			worker.terminate();
			worker = null;
		}
	};

	const scheduleIdle = () => {
		clearTimer();
		if (active > 0 || !worker) return;
		idleTimer = setTimeout(terminateIfIdle, idleMs);
	};

	onFilesClosed(() => {
		terminateIfIdle();
	});

	return {
		acquire() {
			clearTimer();
			active += 1;
			worker ??= factory();
			return worker;
		},
		release() {
			active = Math.max(0, active - 1);
			scheduleIdle();
		},
		terminate() {
			clearTimer();
			active = 0;
			if (worker) {
				worker.terminate();
				worker = null;
			}
		},
	};
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/**
 * Request/response RPC client backed by an `IdleWorker`, with automatic request correlation,
 * buffer transfer, error propagation, and idle reclamation.
 */
export function createRpcWorker<Req extends { id: number }, Ok extends { id: number; ok: true }>(
	factory: () => Worker,
	options?: { idleMs?: number },
) {
	type Res = Ok | { id: number; ok: false; error: string };
	const pool = createIdleWorker(factory, options);
	const pending = new Map<number, { resolve: (response: Ok) => void; reject: (error: Error) => void }>();
	let attached: Worker | null = null;
	let nextId = 1;

	function getWorker(): Worker {
		const worker = pool.acquire();
		if (worker !== attached) {
			attached = worker;
			worker.addEventListener('message', (event: MessageEvent<Res>) => {
				const response = event.data;
				const waiting = pending.get(response.id);
				if (!waiting) return;
				pending.delete(response.id);
				pool.release();
				if (response.ok) waiting.resolve(response);
				else waiting.reject(new Error(response.error));
			});
			worker.addEventListener('error', (event) => {
				for (const waiting of pending.values()) waiting.reject(new Error(event.message));
				pending.clear();
				attached = null;
				pool.terminate();
			});
		}
		return worker;
	}

	return async function call(request: WithoutId<Req>, transfer: Transferable[] = []): Promise<Ok> {
		const id = nextId++;
		return new Promise<Ok>((resolve, reject) => {
			pending.set(id, { resolve, reject });
			getWorker().postMessage({ ...request, id }, transfer);
		});
	};
}
