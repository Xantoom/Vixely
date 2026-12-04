import { useCallback, useState } from 'react';
import type { ItemStatus } from '@/media/batch';

/** Tracks per-item batch export statuses in a Map, returning state, updater and resetter. */
export function useBatchStatuses<T = ItemStatus>() {
	const [statuses, setStatuses] = useState<ReadonlyMap<number, T>>(() => new Map());
	const onStatus = useCallback((id: number, status: T) => {
		setStatuses((current) => {
			const next = new Map(current);
			next.set(id, status);
			return next;
		});
	}, []);
	const resetStatuses = useCallback(() => {
		setStatuses(new Map());
	}, []);
	return { statuses, onStatus, resetStatuses };
}
