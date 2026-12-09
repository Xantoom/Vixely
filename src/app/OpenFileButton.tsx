import { useNavigate } from '@tanstack/react-router';
import { Upload } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { EDITORS } from '@/editors/registry';
import { useSession } from '@/media/session';
import { Button } from '@/ui/Button';

/**
 * Opens files from a button, in the editor made for them: the way in of the pages around the
 * editors, where the whole window also takes dropped and pasted files.
 */
export function OpenFileButton({
	children,
	reading,
}: {
	children: ReactNode;
	/** Shown while a file is read. */
	reading: string;
}) {
	const open = useSession((state) => state.open);
	const busy = useSession((state) => state.reading !== null);
	const navigate = useNavigate();
	const inputRef = useRef<HTMLInputElement>(null);
	return (
		<>
			<Button
				variant="primary"
				busy={busy}
				onClick={() => {
					inputRef.current?.click();
				}}
			>
				<Upload aria-hidden="true" />
				{busy ? reading : children}
			</Button>
			<input
				ref={inputRef}
				type="file"
				multiple
				className="hidden"
				tabIndex={-1}
				onChange={(event) => {
					const files = [...(event.target.files ?? [])];
					event.target.value = '';
					void open(files).then(async (kind) => {
						if (kind) await navigate({ to: EDITORS[kind].path });
					});
				}}
			/>
		</>
	);
}
