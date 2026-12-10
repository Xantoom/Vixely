import { Radios } from 'xantoom-design/react';
import { Group } from '@/editor/panel-parts';
import { effectiveCrop, fitWithin, type Size } from '@/editor/picture/document';
import { SharedResizePanel } from '@/editor/ResizePanel';
import { m } from '@/paraglide/messages.js';
import { outputSize } from './export';
import { useImageDoc, useImageEditor } from './store';

/** Longest sides offered, smaller or larger than the picture. */
const SIZE_STEPS = [7680, 3840, 2560, 1920, 1600, 1280, 1080, 800, 640];

/** Names screens are known by, for the longest sides that have one. */
const SIZE_NAMES: Partial<Record<number, string>> = {
	7680: '8K',
	3840: '4K',
	2560: 'QHD',
	1920: 'Full HD',
	1280: 'HD',
};

/** Largest side typed, in pixels: what the encoders and the canvas accept. */
const LARGEST = 16384;

/**
 * The size the picture is exported at: typed in pixels, as a share of the cropped picture, or
 * from common sizes, and how it is scaled.
 */
export function ResizePanel({ source }: { source: Size }) {
	const doc = useImageDoc();
	const settings = useImageEditor((state) => state.exportSettings);
	const setExport = useImageEditor((state) => state.setExport);

	const crop = effectiveCrop(doc, source);
	const longest = Math.max(crop.width, crop.height);
	const current = outputSize(doc, source, settings);
	const untouched = settings.exact === null && settings.longestSide === null;
	const common = settings.exact
		? `${settings.exact.width}x${settings.exact.height}`
		: settings.longestSide === null
			? 'original'
			: String(settings.longestSide);

	const setSize = (size: Size) => {
		const same = size.width === crop.width && size.height === crop.height;
		setExport(same ? { exact: null, longestSide: null } : { exact: size, longestSide: null });
	};

	return (
		<SharedResizePanel
			natural={crop}
			current={current}
			untouched={untouched}
			maxSide={LARGEST}
			sampling={settings.sampling}
			onSetSize={setSize}
			onOriginal={() => {
				setExport({ exact: null, longestSide: null });
			}}
			onReset={() => {
				setExport({ exact: null, longestSide: null, sampling: 'smooth' });
			}}
			onSampling={(sampling) => {
				setExport({ sampling });
			}}
			common={
				<Group
					title={m.resize_common()}
					changed={settings.longestSide !== null}
					defaultOpen={settings.longestSide !== null}
				>
					<Radios
						hideLegend
						legend={m.resize_common()}
						value={common}
						options={[
							{ value: 'original', label: m.size_original(), detail: `${crop.width} × ${crop.height}` },
							...[
								...SIZE_STEPS.filter((step) => step < longest),
								...SIZE_STEPS.filter((step) => step > longest).toReversed(),
							].map((step) => {
								const size =
									step < longest
										? fitWithin(crop, step)
										: {
												width: Math.round((crop.width * step) / longest),
												height: Math.round((crop.height * step) / longest),
											};
								return {
									value: step < longest ? String(step) : `${size.width}x${size.height}`,
									label: `${size.width} × ${size.height}`,
									detail:
										step < longest
											? SIZE_NAMES[step]
											: [SIZE_NAMES[step], m.resize_enlarged()].filter(Boolean).join(' · '),
								};
							}),
						]}
						onChange={(value) => {
							if (value.includes('x')) {
								const [width = 1, height = 1] = value.split('x').map(Number);
								setExport({ exact: { width, height }, longestSide: null });
							} else {
								setExport({ exact: null, longestSide: value === 'original' ? null : Number(value) });
							}
						}}
					/>
				</Group>
			}
		/>
	);
}
