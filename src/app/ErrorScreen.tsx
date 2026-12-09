import { ErrorPage } from 'xantoom-design/react';
import { m } from '@/paraglide/messages.js';

/** Shown when a screen crashes, in place of the router's own message. */
export function ErrorScreen() {
	return (
		<ErrorPage
			title={m.error_title()}
			text={m.error_body()}
			retryLabel={m.error_reload()}
			onRetry={() => {
				location.reload();
			}}
		/>
	);
}
