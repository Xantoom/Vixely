import { useEffect, useRef, useState } from 'react';

/** How long a save button confirms completion before returning to its normal label. */
export const SAVED_FEEDBACK = 2500;

export type ExportStatus = 'idle' | 'saving' | 'saved' | 'failed';

/**
 * Shared lifecycle for export actions across editors: manages AbortController, progress,
 * saved confirmation timer, and cancellation on unmount.
 */
export function useExportRunner(onRunning?: (running: boolean) => void) {
	const [status, setStatus] = useState<ExportStatus>('idle');
	const [progress, setProgress] = useState<number | null>(0);
	const [error, setError] = useState<string | null>(null);
	const controller = useRef<AbortController | null>(null);

	useEffect(() => {
		if (status !== 'saved') return;
		const timer = setTimeout(() => {
			setStatus('idle');
		}, SAVED_FEEDBACK);
		return () => {
			clearTimeout(timer);
		};
	}, [status]);

	useEffect(
		() => () => {
			controller.current?.abort();
		},
		[],
	);

	const begin = () => {
		controller.current?.abort();
		const next = new AbortController();
		controller.current = next;
		setStatus('saving');
		setProgress(0);
		setError(null);
		onRunning?.(true);
		return next.signal;
	};

	const finish = (nextStatus: Exclude<ExportStatus, 'saving'>, message: string | null = null) => {
		controller.current = null;
		setStatus(nextStatus);
		setError(message);
		onRunning?.(false);
	};

	const cancel = () => {
		controller.current?.abort();
	};

	return { status, setStatus, progress, setProgress, error, setError, begin, finish, cancel };
}
