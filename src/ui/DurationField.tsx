/*
 * A duration in seconds, typed and stepped like the design system's NumberField. The design system dropped its
 * DurationField in 0.24.0 (Vixely alone used it): this is its v0.23.1 code, kept here.
 */
import { type KeyboardEvent, type PointerEvent, type ReactElement, type Ref, useMemo, useRef, useState } from 'react';
import { Field, type ControlProps, type NumberFieldProps } from 'xantoom-design/react';

const ICON = {
	viewBox: '0 0 24 24',
	fill: 'none',
	stroke: 'currentcolor',
	strokeWidth: 2,
	strokeLinecap: 'round',
	strokeLinejoin: 'round',
	'aria-hidden': true,
} as const;

const decimalsOf = (step: number): number => (String(step).split('.')[1] ?? '').length;

/** The locale's decimal mark. */
const decimalMark = (locale: string | undefined): string =>
	new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';

type SpinProps = Omit<NumberFieldProps, 'format' | 'locale'> & {
	show: (value: number) => string;
	/** The typed text as a number (NaN when it is not one). */
	read: (text: string) => number;
	decimal: boolean;
	/** Decimals kept (default: the step's). */
	digits?: number;
	ref?: Ref<HTMLInputElement>;
};

/** Typing, keys, the grip and the two arrows. */
function Spin({
	label,
	hint,
	error,
	required,
	className,
	value,
	onChange,
	min = Number.NEGATIVE_INFINITY,
	max = Number.POSITIVE_INFINITY,
	step = 1,
	unit,
	disabled,
	name,
	ref,
	show,
	read,
	decimal,
	digits = decimalsOf(step),
	...named
}: SpinProps): ReactElement {
	const [text, setText] = useState<string | null>(null);
	const [scrubbing, setScrubbing] = useState(false);
	const drag = useRef<{ x: number; from: number } | null>(null);

	const set = (next: number): void => {
		const fitted = Math.min(max, Math.max(min, Number(next.toFixed(digits))));
		if (fitted !== value) onChange(fitted);
	};
	const commit = (): void => {
		if (text === null) return;
		const parsed = read(text);
		if (text.trim() !== '' && Number.isFinite(parsed)) set(parsed);
		setText(null);
	};
	const keys = (event: KeyboardEvent<HTMLInputElement>): void => {
		const big = event.shiftKey ? 10 : 1;
		const by: Record<string, number> = {
			ArrowUp: step * big,
			ArrowDown: -step * big,
			PageUp: step * 10,
			PageDown: -step * 10,
		};
		if (event.key === 'Enter') {
			commit();
			return;
		}
		if (event.key === 'Escape' && text !== null) {
			event.preventDefault();
			setText(null);
			return;
		}
		let next: number | undefined;
		if (event.key in by) next = value + (by[event.key] ?? 0);
		else if (event.key === 'Home' && Number.isFinite(min)) next = min;
		else if (event.key === 'End' && Number.isFinite(max)) next = max;
		if (next === undefined) return;
		event.preventDefault();
		setText(null);
		set(next);
	};

	// The grip: 4 px of drag per step (Shift: ten steps), from the value it started at.
	const press = (event: PointerEvent<HTMLSpanElement>): void => {
		if (disabled || event.button !== 0) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		commit();
		drag.current = { x: event.clientX, from: value };
		setScrubbing(true);
	};
	const move = (event: PointerEvent<HTMLSpanElement>): void => {
		if (!drag.current) return;
		const rtl = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
		const steps = Math.trunc(((event.clientX - drag.current.x) * rtl) / 4);
		set(drag.current.from + steps * step * (event.shiftKey ? 10 : 1));
	};
	const release = (): void => {
		drag.current = null;
		setScrubbing(false);
	};

	const shown = text ?? (Number.isFinite(value) ? show(value) : '');
	const body = (control: Partial<ControlProps> & typeof named): ReactElement => (
		// data-x-ready: React drives it, extras.js `numbers()` leaves it alone.
		<div
			className={label === undefined && className ? `x-number ${className}` : 'x-number'}
			data-x-ready=""
			data-scrubbing={scrubbing ? '' : undefined}
		>
			<span
				className="x-number-scrub"
				aria-hidden="true"
				onPointerDown={press}
				onPointerMove={move}
				onPointerUp={release}
				onPointerCancel={release}
			>
				<svg {...ICON}>
					<path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
				</svg>
			</span>
			<input
				{...control}
				ref={ref}
				name={name}
				type="text"
				inputMode={decimal || min < 0 ? 'decimal' : 'numeric'}
				role="spinbutton"
				autoComplete="off"
				disabled={disabled}
				aria-valuenow={Number.isFinite(value) ? value : undefined}
				aria-valuemin={Number.isFinite(min) ? min : undefined}
				aria-valuemax={Number.isFinite(max) ? max : undefined}
				aria-valuetext={unit ? `${show(value)} ${unit}` : show(value)}
				value={shown}
				onChange={(event) => {
					setText(event.target.value);
				}}
				onBlur={commit}
				onKeyDown={keys}
			/>
			{unit ? <span className="x-number-unit">{unit}</span> : null}
			<span className="x-number-steps" aria-hidden="true">
				<button
					type="button"
					tabIndex={-1}
					data-step="up"
					disabled={disabled || value >= max}
					onClick={() => {
						set(value + step);
					}}
				/>
				<button
					type="button"
					tabIndex={-1}
					data-step="down"
					disabled={disabled || value <= min}
					onClick={() => {
						set(value - step);
					}}
				/>
			</span>
		</div>
	);
	if (label === undefined) return body(named);
	return (
		<Field label={label} hint={hint} error={error} required={required} className={className}>
			{body}
		</Field>
	);
}
/** Seconds as m:ss.cc (h:mm:ss.cc from an hour), with the locale's decimal mark. */
function clock(value: number, decimal: string, digits: number): string {
	// Rounded first, so 59.999 reads 1:00.00 and never 0:60.00.
	const seconds = Number(value.toFixed(digits));
	const whole = Math.floor(seconds);
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = (seconds % 60)
		.toFixed(digits)
		.padStart(digits ? digits + 3 : 2, '0')
		.replace('.', decimal);
	return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "1:04.25", "1:02:03", "64.25" or "64,25" as seconds. */
function seconds(text: string): number {
	const parts = text.trim().replace(',', '.').split(':');
	if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d*)?$/.test(p))) return Number.NaN;
	return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * A duration in seconds, shown m:ss.cc: the grip, arrows and keys of NumberField (a tenth of a second by default,
 * Shift ten times that), and free typing ("2:30", "150.5" or "150,5").
 */
export function DurationField({
	locale,
	step = 0.1,
	min = 0,
	...props
}: Omit<NumberFieldProps, 'format' | 'unit'>): ReactElement {
	const decimal = useMemo(() => decimalMark(locale ?? (document.documentElement.lang || undefined)), [locale]);
	const digits = Math.max(2, decimalsOf(step));
	return (
		<Spin
			{...props}
			step={step}
			min={min}
			show={(n) => clock(n, decimal, digits)}
			read={seconds}
			decimal
			digits={digits}
		/>
	);
}
