import { Check } from 'lucide-react';
import { useState } from 'react';
import type { ItemStatus } from '@/editor/BatchList';
import { ExportAnnounce } from '@/editor/ExportAnnounce';
import { useExportRunner } from '@/editor/use-export-runner';
import { type FolderTargets, openFolderTargets } from '@/media/save-target';
import type { BatchFile } from '@/media/session';
import { m } from '@/paraglide/messages.js';
import { Button } from '@/ui/Button';
import { exportVideoBatch } from './batch';
import { useVideoEditor } from './store';

/** Converts every video of the batch into a folder, one after the other. */
export function VideoBatchFooter({
	batch,
	onStatus,
	onRunning,
}: {
	batch: BatchFile[];
	onStatus: (id: number, status: ItemStatus | null) => void;
	onRunning: (running: boolean) => void;
}) {
	const settings = useVideoEditor((state) => state.exportSettings);
	const runner = useExportRunner(onRunning);
	const [exported, setExported] = useState(0);

	const run = async () => {
		if (!settings) return;
		let folder: FolderTargets | null;
		try {
			folder = await openFolderTargets('videos');
		} catch {
			return;
		}
		for (const item of batch) onStatus(item.id, null);
		const signal = runner.begin();
		try {
			const count = await exportVideoBatch({
				items: batch,
				settings,
				folder,
				signal,
				onStatus,
				onProgress: runner.setProgress,
			});
			setExported(count);
			runner.finish(signal.aborted ? 'idle' : count > 0 ? 'saved' : 'failed');
		} catch {
			runner.finish('failed');
		}
	};

	const saving = runner.status === 'saving';
	const progress = runner.progress ?? 0;

	return (
		<>
			{saving && (
				<div className="bg-sunken-strong h-1 overflow-hidden rounded-full" aria-hidden="true">
					<div
						className="bg-ed h-full origin-left transition-transform duration-200 motion-reduce:transition-none"
						style={{ transform: `scaleX(${progress})` }}
					/>
				</div>
			)}
			<div className="flex gap-2">
				<Button
					variant="primary"
					className="h-11 flex-1"
					disabled={!settings}
					busy={saving}
					onClick={() => void run()}
				>
					{saving ? (
						m.exporting_percent({ percent: Math.floor(progress * 100) })
					) : runner.status === 'saved' ? (
						<>
							<Check size={17} strokeWidth={2.4} aria-hidden="true" />
							{m.batch_saved_audio({ count: exported })}
						</>
					) : (
						m.export_batch_audio_button({ count: batch.length })
					)}
				</Button>
				{saving && (
					<Button className="h-11" onClick={runner.cancel}>
						{m.stop()}
					</Button>
				)}
			</div>
			<ExportAnnounce status={runner.status} />
			{runner.status === 'failed' && (
				<p role="alert" className="text-sm text-danger">
					{m.mux_failed()}
				</p>
			)}
		</>
	);
}
