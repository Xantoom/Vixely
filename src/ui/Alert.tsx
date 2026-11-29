import type { ReactNode } from 'react';
import { Dialog } from 'xantoom-design/react';

/**
 * A short message that waits for an answer: the design system's alert dialog, never the browser's `alert()` or
 * `confirm()`. A title, a few words, and the buttons that answer it; Escape dismisses it. Shown while it is mounted.
 */
export function Alert({
	title,
	children,
	actions,
	onClose,
	icon,
	media,
}: {
	title: string;
	children: ReactNode;
	/** The answers, the main one last. */
	actions: ReactNode;
	onClose: () => void;
	/** Drawn beside the title: what kind of message it is. */
	icon?: ReactNode;
	/** The editor's colour inside, as `data-media` gives it. */
	media?: string;
}) {
	return (
		<Dialog
			open
			variant="alert"
			data-media={media}
			title={title}
			icon={icon}
			description={children}
			actions={actions}
			onClose={onClose}
		/>
	);
}
