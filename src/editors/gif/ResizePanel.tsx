import { Radios } from 'xantoom-design/react';
import { Section } from '@/editor/panel-parts';
import type { Size } from '@/editor/picture/document';
import { SharedResizePanel } from '@/editor/ResizePanel';
import { m } from '@/paraglide/messages.js';
import { naturalSize } from './document';
import { exportLayout } from './export';
import { useGifDoc, useGifEditor } from './store';

/** Widths offered, when narrower than the frame: what chats, forums and pages commonly show. */
const WIDTHS = [1080, 800, 640, 480, 320, 240, 128];

/** Largest side typed, in pixels. */
const LARGEST = 4096;

/**
 * The size the animation is exported at: typed in pixels, as a share of the frame, or from common
 * widths, and how it is scaled.
 */
export function GifResizePanel({ source }: { source: Size }) {
	const doc = useGifDoc();
	const settings = useGifEditor((state) => state.exportSettings);
	const setExport = useGifEditor((state) => state.setExport);

	const natural = naturalSize(doc, source);
	const current = exportLayout(doc, source, { ...settings, format: 'gif' });
	const exact = settings.exact ?? null;
	const sampling = settings.sampling ?? 'smooth';
	const untouched = exact === null && settings.width === null;
	const common = exact ? 'custom' : settings.width === null ? 'original' : String(settings.width);

	const setSize = (size: Size) => {
		const same = size.width === natural.width && size.height === natural.height;
		setExport(same ? { exact: null, width: null } : { exact: size, width: null });
	};

	return (
		<SharedResizePanel
			natural={natural}
			current={current}
			untouched={untouched}
			maxSide={LARGEST}
			sampling={sampling}
			onSetSize={setSize}
			onOriginal={() => {
				setExport({ exact: null, width: null });
			}}
			onReset={() => {
				setExport({ exact: null, width: null, sampling: 'smooth' });
			}}
			onSampling={(value) => {
				setExport({ sampling: value });
			}}
			common={
				<Section title={m.resize_common()}>
					<Radios
						hideLegend
						legend={m.resize_common()}
						value={common}
						options={[
							{
								value: 'original',
								label: m.size_original(),
								detail: `${natural.width} × ${natural.height}`,
							},
							...WIDTHS.filter((width) => width < natural.width).map((width) => ({
								value: String(width),
								label: `${width} × ${Math.max(1, Math.round((natural.height * width) / natural.width))}`,
							})),
						]}
						onChange={(value) => {
							setExport({ exact: null, width: value === 'original' ? null : Number(value) });
						}}
					/>
				</Section>
			}
		/>
	);
}
