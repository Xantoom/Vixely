/**
 * Creates a cached lazy loader for a wasm-pack module. Retries cleanly if an attempt fails.
 */
export function createWasmLoader<T extends { default: () => Promise<unknown> }>(
	load: () => Promise<T>,
): () => Promise<T> {
	let loading: Promise<T> | null = null;
	return async () => {
		loading ??= load()
			.then(async (mod) => {
				await mod.default();
				return mod;
			})
			.catch((error: unknown) => {
				loading = null;
				throw error;
			});
		return loading;
	};
}
