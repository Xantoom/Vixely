import type { Size } from './document';

export type FixedAspect =
	| 'free'
	| 'original'
	| '1:1'
	| '4:5'
	| '5:4'
	| '4:3'
	| '3:4'
	| '3:2'
	| '2:3'
	| '16:9'
	| '9:16'
	| '21:9';

/** A listed aspect, or any other ratio a format preset asks for, as `width:height`. */
export type AspectId = FixedAspect | `${number}:${number}`;

/** The whole picture first: it is where a crop starts. */
export const ASPECTS: FixedAspect[] = ['original', 'free', '1:1', '4:5', '4:3', '3:2', '16:9', '9:16', '21:9'];

export function isFixedAspect(aspect: AspectId): aspect is FixedAspect {
	return (ASPECTS as string[]).includes(aspect);
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The aspect of a size, reduced: 1080 × 1350 is 4:5. */
export function aspectOf(width: number, height: number): AspectId {
	const divisor = gcd(width, height);
	return `${width / divisor}:${height / divisor}`;
}

/** Width over height for an aspect, or null when free. `original` follows the oriented image. */
export function cropRatio(aspect: AspectId, bounds: Size): number | null {
	if (aspect === 'free') return null;
	if (aspect === 'original') return bounds.width / bounds.height;
	const [w = 1, h = 1] = aspect.split(':').map(Number);
	return w / h;
}

/** The same aspect after a quarter turn: 16:9 becomes 9:16. Aspects without a mirror become free. */
export function turnedAspect(aspect: AspectId): AspectId {
	if (aspect === 'free' || aspect === 'original' || aspect === '1:1') return aspect;
	const [w = 1, h = 1] = aspect.split(':').map(Number);
	return aspectOf(h, w);
}
