import { c as useReactMemoCache } from 'react/compiler-runtime';
import { useLocale } from './locale';

const SENTINEL = Symbol.for('react.memo_cache_sentinel');

/**
 * Resets a React Compiler memo cache array in place whenever the active locale changes.
 * Paraglide's `m.*()` reads a module variable invisible to the compiler, so without this every
 * compiled component would keep its cached strings in the previous language.
 */
export function syncLocaleCache(cache: unknown[], size: number, locale: string): unknown[] {
	if (cache[size] !== locale) {
		if (cache[size] !== SENTINEL) cache.fill(SENTINEL, 0, size);
		cache[size] = locale;
	}
	return cache;
}

/** Drop-in wrapper for `react/compiler-runtime`'s `c`, wired for `src/` in `vite.config.ts`. */
export function c(size: number): unknown[] {
	'use no memo';
	const locale = useLocale();
	const cache = useReactMemoCache(size + 1);
	return syncLocaleCache(cache, size, locale);
}
