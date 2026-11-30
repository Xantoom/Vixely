import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { hasOpenFile, useSession } from '@/media/session';
import { m } from '@/paraglide/messages.js';
import { Alert } from '@/ui/Alert';
import { Button } from '@/ui/Button';
import { applyUpdate, usePwa } from './pwa';

/**
 * Shown only when a new version is ready while a file is loaded in an editor: without one the app
 * updates automatically (main.tsx). Loading it closes the file, so the button asks first.
 */
export function UpdateButton() {
	const ready = usePwa((state) => state.updateReady);
	const fileOpen = useSession(hasOpenFile);
	const [asking, setAsking] = useState(false);
	if (!ready || !fileOpen) return null;
	return (
		<>
			<Button
				variant="primary"
				data-tip={m.app_update_title()}
				aria-label={m.app_update()}
				onClick={() => {
					setAsking(true);
				}}
				className="mr-1 h-8 flex-none gap-1.5 px-3 whitespace-nowrap max-lg:w-8 max-lg:px-0"
			>
				<RefreshCw className="size-4 flex-none" aria-hidden="true" />
				<span className="max-lg:hidden">{m.app_update_short()}</span>
			</Button>
			{asking && (
				<Alert
					title={m.app_update_title()}
					icon={<RefreshCw className="text-fg-muted size-5" aria-hidden="true" />}
					onClose={() => {
						setAsking(false);
					}}
					actions={
						<>
							<Button
								onClick={() => {
									setAsking(false);
								}}
							>
								{m.app_update_later()}
							</Button>
							<Button
								variant="primary"
								onClick={() => {
									applyUpdate();
								}}
							>
								{m.app_update_short()}
							</Button>
						</>
					}
				>
					{m.app_update_body()}
				</Alert>
			)}
		</>
	);
}
