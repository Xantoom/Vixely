import { afterEach, describe, expect, it, vi } from 'bun:test';
import { hasOpenFile, type OpenedFile, useSession } from '@/media/session';
import { autoUpdateWhenIdle, usePwa } from './pwa';

function sampleOpened(): OpenedFile {
	return {
		file: new File(['x'], 'clip.mp4', { type: 'video/mp4' }),
		kind: 'video',
		format: 'mp4',
		info: null,
		poster: null,
	};
}

function resetStores() {
	usePwa.setState({ updateReady: false, installable: false });
	useSession.setState({
		opened: {},
		current: null,
		batch: null,
		batchKind: null,
		batchKey: null,
		reading: null,
		error: null,
	});
}

describe('autoUpdateWhenIdle', () => {
	afterEach(() => {
		resetStores();
	});

	it('updates immediately when an update arrives and no file is open', () => {
		const apply = vi.fn();
		const stop = autoUpdateWhenIdle(
			() => {
				const state = useSession.getState();
				return !hasOpenFile(state) && state.reading === null;
			},
			(listener) => useSession.subscribe(listener),
			apply,
		);
		try {
			expect(apply).not.toHaveBeenCalled();
			usePwa.setState({ updateReady: true });
			expect(apply).toHaveBeenCalledTimes(1);
		} finally {
			stop();
		}
	});

	it('waits while a file is loaded in an editor and updates automatically once it is closed', () => {
		const opened = sampleOpened();
		useSession.setState({ opened: { video: opened }, current: opened });
		expect(hasOpenFile(useSession.getState())).toBe(true);

		const apply = vi.fn();
		const stop = autoUpdateWhenIdle(
			() => {
				const state = useSession.getState();
				return !hasOpenFile(state) && state.reading === null;
			},
			(listener) => useSession.subscribe(listener),
			apply,
		);
		try {
			usePwa.setState({ updateReady: true });
			expect(apply).not.toHaveBeenCalled();

			useSession.getState().close('video');
			expect(hasOpenFile(useSession.getState())).toBe(false);
			expect(apply).toHaveBeenCalledTimes(1);
		} finally {
			stop();
		}
	});

	it('waits while a batch is open or a file is being read', () => {
		useSession.setState({
			batch: [{ id: 1, file: new File(['a'], 'a.png', { type: 'image/png' }), format: 'png' }],
			batchKind: 'image',
		});
		expect(hasOpenFile(useSession.getState())).toBe(true);

		const apply = vi.fn();
		const stop = autoUpdateWhenIdle(
			() => {
				const state = useSession.getState();
				return !hasOpenFile(state) && state.reading === null;
			},
			(listener) => useSession.subscribe(listener),
			apply,
		);
		try {
			usePwa.setState({ updateReady: true });
			expect(apply).not.toHaveBeenCalled();

			useSession.setState({ batch: null, batchKind: null, reading: 'Reading clip.mp4' });
			expect(apply).not.toHaveBeenCalled();

			useSession.setState({ reading: null });
			expect(apply).toHaveBeenCalledTimes(1);
		} finally {
			stop();
		}
	});
});
