import { useEffect, useMemo } from 'react';

export interface BlobSourceData {
	data: Uint8Array;
	mimeType: string;
}

/** Creates an object URL for binary image/media data and revokes it automatically on change or unmount. */
export function useBlobUrl(source: BlobSourceData | null): string | null {
	const url = useMemo(
		() => (source ? URL.createObjectURL(new Blob([source.data.slice()], { type: source.mimeType })) : null),
		[source],
	);
	useEffect(
		() => () => {
			if (url) URL.revokeObjectURL(url);
		},
		[url],
	);
	return url;
}
