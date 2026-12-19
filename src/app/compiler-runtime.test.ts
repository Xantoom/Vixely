import { describe, expect, it } from 'bun:test';
import { syncLocaleCache } from './compiler-runtime';

const SENTINEL = Symbol.for('react.memo_cache_sentinel');

describe('syncLocaleCache', () => {
	it('records the initial locale without touching populated slots while unchanged', () => {
		const cache: unknown[] = [SENTINEL, SENTINEL, SENTINEL];
		syncLocaleCache(cache, 2, 'en');
		expect(cache).toEqual([SENTINEL, SENTINEL, 'en']);

		cache[0] = 'Update';
		cache[1] = 'Cancel';
		syncLocaleCache(cache, 2, 'en');
		expect(cache).toEqual(['Update', 'Cancel', 'en']);
	});

	it('resets every memo slot to the sentinel when the locale changes', () => {
		const cache: unknown[] = ['Update', 'Cancel', 'en'];
		syncLocaleCache(cache, 2, 'fr');
		expect(cache).toEqual([SENTINEL, SENTINEL, 'fr']);

		cache[0] = 'Mettre à jour';
		cache[1] = 'Annuler';
		syncLocaleCache(cache, 2, 'fr');
		expect(cache).toEqual(['Mettre à jour', 'Annuler', 'fr']);
	});
});
