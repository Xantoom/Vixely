/**
 * Shared MT/ST WebAssembly + Rayon thread-pool loader for codec workers (`gif.worker`, `image-codec.worker`).
 * Checks shared memory reservation before downloading the MT build, and starts Rayon lazily on first threaded call.
 */
export interface ThreadedWasmModule {
	default: () => Promise<unknown>;
	initThreadPool: (threads: number) => Promise<unknown>;
}

export interface SingleWasmModule {
	default: () => Promise<unknown>;
}

const THREADS = Math.min(8, Math.max(1, (navigator.hardwareConcurrency || 1) - 1));

function canReserveSharedMemory(): boolean {
	if (!self.crossOriginIsolated || THREADS <= 1) return false;
	try {
		return new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true }).buffer instanceof SharedArrayBuffer;
	} catch {
		return false;
	}
}

export function createWorkerWasmLoader<T>(options: {
	label: string;
	loadThreaded: () => Promise<T & ThreadedWasmModule>;
	loadSingle: () => Promise<T & SingleWasmModule>;
	/** When true, only loads the MT build once a threaded call is actually made (e.g. gifski vs decode). */
	deferThreaded?: boolean;
}): (threaded?: boolean) => Promise<T> {
	let loading: Promise<T> | null = null;
	let loadedThreaded = false;
	let poolReady: Promise<void> | null = null;
	let initPool: ((threads: number) => Promise<void>) | null = null;

	async function loadBuild(wantThreaded: boolean): Promise<T> {
		if (wantThreaded && canReserveSharedMemory()) {
			try {
				const mod = await options.loadThreaded();
				await mod.default();
				initPool = async (threads) => {
					await mod.initThreadPool(threads);
				};
				loadedThreaded = true;
				return mod;
			} catch (error) {
				console.warn(`[${options.label}] threads unavailable, using one`, error);
			}
		}
		const mod = await options.loadSingle();
		await mod.default();
		return mod;
	}

	return async (threaded = false) => {
		const wantThreaded = options.deferThreaded ? threaded : true;
		const upgrade = options.deferThreaded && threaded && !loadedThreaded && canReserveSharedMemory();
		if (!loading || upgrade) {
			loading = loadBuild(wantThreaded).catch((error: unknown) => {
				loading = null;
				initPool = null;
				throw error;
			});
		}
		const mod = await loading;
		if (threaded && initPool && THREADS > 1) {
			const start = initPool;
			poolReady ??= start(THREADS).catch((error: unknown) => {
				poolReady = null;
				console.warn(`[${options.label}] thread pool failed, continuing single-threaded`, error);
			});
			await poolReady;
		}
		return mod;
	};
}
