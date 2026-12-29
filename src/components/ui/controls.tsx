import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { Check, ChevronDown, RotateCcw, Search, X } from 'lucide-react';
import {
	type CSSProperties,
	type InputHTMLAttributes,
	type KeyboardEvent,
	type PointerEvent,
	type ReactElement,
	type ReactNode,
	useId,
	useMemo,
	useRef,
	useState,
} from 'react';
import { cn } from '@/lib/utils';
import { Popover, useClose } from './primitives';

export interface ControlProps {
	id: string;
	'aria-describedby'?: string;
	'aria-invalid'?: boolean;
	required?: boolean;
}

export function Field({
	label,
	hint,
	error,
	required,
	className,
	children,
}: {
	label?: string;
	hint?: ReactNode;
	error?: ReactNode;
	required?: boolean;
	className?: string;
	children: (props: ControlProps) => ReactElement;
}) {
	const id = useId();
	return (
		<div className={cn('flex flex-col gap-1.5', className)}>
			{label ? (
				<label htmlFor={id} className="text-sm font-medium text-foreground">
					{label}
				</label>
			) : null}
			{children({ id, ...(error ? { 'aria-invalid': true } : {}), ...(required ? { required: true } : {}) })}
			{error ? <p className="text-xs text-destructive">{error}</p> : null}
			{hint && !error ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
		</div>
	);
}

export function TextField({
	label,
	hint,
	error,
	required,
	className,
	...props
}: InputHTMLAttributes<HTMLInputElement> & { label?: string; hint?: ReactNode; error?: ReactNode }) {
	return (
		<Field label={label} hint={hint} error={error} required={required} className={className}>
			{(control) => (
				<input
					{...control}
					{...props}
					className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
				/>
			)}
		</Field>
	);
}

export function SearchField({
	label,
	placeholder,
	value,
	onChange,
	clearLabel,
	className,
}: {
	label: string;
	placeholder?: string;
	value: string;
	onChange: (value: string) => void;
	clearLabel?: string;
	className?: string;
}) {
	return (
		<div className={cn('relative flex items-center', className)}>
			<Search className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground" aria-hidden="true" />
			<input
				type="search"
				aria-label={label}
				placeholder={placeholder ?? label}
				value={value}
				onChange={(event) => {
					onChange(event.target.value);
				}}
				className="h-9 w-full rounded-md border border-input bg-card pr-8 pl-8.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-search-cancel-button]:hidden"
			/>
			{value !== '' ? (
				<button
					type="button"
					aria-label={clearLabel ?? 'Clear'}
					onClick={() => {
						onChange('');
					}}
					className="absolute right-2 inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<X className="size-3.5" aria-hidden="true" />
				</button>
			) : null}
		</div>
	);
}

export interface NumberFieldProps {
	id?: string;
	label?: string;
	hint?: ReactNode;
	error?: ReactNode;
	required?: boolean;
	className?: string;
	value: number;
	onChange: (value: number) => void;
	min?: number;
	max?: number;
	step?: number;
	unit?: string;
	disabled?: boolean;
	name?: string;
	locale?: string;
	format?: Intl.NumberFormatOptions;
}

export function NumberField({
	id,
	value,
	onChange,
	min = Number.NEGATIVE_INFINITY,
	max = Number.POSITIVE_INFINITY,
	step = 1,
	unit,
	disabled,
	className,
	locale,
	format,
}: NumberFieldProps) {
	const [text, setText] = useState<string | null>(null);
	const drag = useRef<{ x: number; from: number } | null>(null);
	const fmt = useMemo(() => new Intl.NumberFormat(locale, format), [locale, format]);

	const set = (next: number) => {
		const fitted = Math.min(max, Math.max(min, Math.round(next / step) * step));
		if (fitted !== value) onChange(fitted);
	};
	const commit = () => {
		if (text === null) return;
		const parsed = Number(text.trim().replace(',', '.'));
		if (text.trim() !== '' && Number.isFinite(parsed)) set(parsed);
		setText(null);
	};
	const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === 'Enter') commit();
		else if (event.key === 'Escape') setText(null);
		else if (event.key === 'ArrowUp') {
			event.preventDefault();
			set(value + step * (event.shiftKey ? 10 : 1));
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			set(value - step * (event.shiftKey ? 10 : 1));
		}
	};
	const onDown = (event: PointerEvent<HTMLSpanElement>) => {
		if (disabled || event.button !== 0) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		commit();
		drag.current = { x: event.clientX, from: value };
	};
	const onMove = (event: PointerEvent<HTMLSpanElement>) => {
		if (!drag.current) return;
		const steps = Math.trunc((event.clientX - drag.current.x) / 4);
		set(drag.current.from + steps * step * (event.shiftKey ? 10 : 1));
	};
	const onUp = () => {
		drag.current = null;
	};

	return (
		<div className={cn('x-number', className)}>
			<span
				className="x-number-scrub"
				aria-hidden="true"
				onPointerDown={onDown}
				onPointerMove={onMove}
				onPointerUp={onUp}
			>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					<path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
				</svg>
			</span>
			<input
				id={id}
				type="text"
				inputMode="decimal"
				role="spinbutton"
				autoComplete="off"
				disabled={disabled}
				aria-valuenow={value}
				aria-valuemin={Number.isFinite(min) ? min : undefined}
				aria-valuemax={Number.isFinite(max) ? max : undefined}
				value={text ?? fmt.format(value)}
				onChange={(event) => {
					setText(event.target.value);
				}}
				onBlur={commit}
				onKeyDown={onKey}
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
}

export interface Choice<T extends string = string> {
	value: T;
	label: string;
	group?: string;
	detail?: string;
	description?: string;
	disabled?: boolean;
	reason?: string | null;
	style?: CSSProperties;
}

export interface SelectProps<T extends string = string> {
	id?: string;
	'aria-label'?: string;
	label?: string;
	hint?: ReactNode;
	error?: ReactNode;
	required?: boolean;
	value: T;
	options: readonly Choice<T>[];
	onChange: (value: T) => void;
	disabled?: boolean;
	className?: string;
	search?: { label: string; empty: string };
}

function SelectContent<T extends string>({
	value,
	options,
	onChange,
	search,
}: {
	value: T;
	options: readonly Choice<T>[];
	onChange: (value: T) => void;
	search?: { label: string; empty: string };
}) {
	const close = useClose();
	const [query, setQuery] = useState('');
	const showSearch = search !== undefined && options.length >= 10;
	const needle = query.trim().toLowerCase();
	const filtered = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;

	return (
		<div className="flex w-56 flex-col gap-1">
			{showSearch ? (
				<SearchField label={search.label} value={query} onChange={setQuery} className="mb-1" />
			) : null}
			<div className="max-h-64 overflow-y-auto">
				{filtered.length === 0 ? (
					<p className="py-4 text-center text-xs text-muted-foreground">{search?.empty ?? 'No results'}</p>
				) : (
					filtered.map((opt) => (
						<button
							key={opt.value}
							type="button"
							disabled={opt.disabled}
							title={opt.disabled && opt.reason ? opt.reason : undefined}
							style={opt.style}
							onClick={() => {
								onChange(opt.value);
								close();
							}}
							className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-accent disabled:opacity-50"
						>
							<span className="inline-flex size-4 shrink-0 items-center justify-center text-accent-text">
								{opt.value === value ? <Check className="size-3.5" aria-hidden="true" /> : null}
							</span>
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="truncate">{opt.label}</span>
								{opt.description ? (
									<span className="truncate text-xs text-muted-foreground">{opt.description}</span>
								) : null}
							</span>
							{opt.detail ? (
								<span className="shrink-0 text-xs text-muted-foreground">{opt.detail}</span>
							) : null}
						</button>
					))
				)}
			</div>
		</div>
	);
}

export function Select<T extends string>({
	id,
	'aria-label': ariaLabel,
	value,
	options,
	onChange,
	disabled,
	className,
	search,
}: SelectProps<T>) {
	const chosen = options.find((o) => o.value === value);
	return (
		<Popover
			align="end"
			className="p-1.5"
			trigger={(props) => (
				<button
					{...props}
					id={id}
					type="button"
					disabled={disabled}
					aria-label={ariaLabel}
					aria-labelledby={id && !ariaLabel ? `${id}-label` : undefined}
					className={cn(
						'inline-flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-2.5 text-sm text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
						className,
					)}
				>
					<span className="truncate">{chosen?.label ?? value}</span>
					<ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				</button>
			)}
		>
			<SelectContent value={value} options={options} onChange={onChange} search={search} />
		</Popover>
	);
}

export function Slider({
	label,
	hideLabel = false,
	value,
	min,
	max,
	step = 1,
	neutral = 0,
	format = String,
	track,
	hint,
	reset,
	onChange,
	onCommit,
	className,
}: {
	label: string;
	hideLabel?: boolean;
	value: number;
	min: number;
	max: number;
	step?: number;
	neutral?: number;
	format?: (value: number) => string;
	track?: string;
	hint?: ReactNode;
	reset?: string;
	onChange: (value: number) => void;
	onCommit?: () => void;
	className?: string;
}) {
	const id = useId();
	const canReset = reset !== undefined && value !== neutral;
	return (
		<div className={cn('flex flex-col gap-1.5', className)}>
			<div className="flex items-center justify-between gap-2">
				<label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm text-muted-foreground'}>
					{label}
				</label>
				<div className="flex items-center gap-1.5">
					{canReset ? (
						<button
							type="button"
							aria-label={reset}
							title={reset}
							onClick={() => {
								onChange(neutral);
								onCommit?.();
							}}
							className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<RotateCcw className="size-3" aria-hidden="true" />
						</button>
					) : null}
					<span className="font-mono text-xs text-foreground tabular-nums">{format(value)}</span>
				</div>
			</div>
			<input
				id={id}
				type="range"
				min={min}
				max={max}
				step={step}
				value={value}
				style={track ? { background: track } : undefined}
				onChange={(event) => {
					onChange(Number(event.target.value));
				}}
				onPointerUp={() => {
					onCommit?.();
				}}
				onKeyUp={() => {
					onCommit?.();
				}}
				onDoubleClick={() => {
					onChange(neutral);
					onCommit?.();
				}}
				className="h-2 w-full cursor-pointer appearance-none rounded-full bg-secondary accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
			/>
			{hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
		</div>
	);
}

export function Switch({
	label,
	'aria-label': ariaLabel,
	checked,
	disabled = false,
	'data-tip': tip,
	onChange,
	className,
}: {
	label?: string;
	'aria-label'?: string;
	checked: boolean;
	disabled?: boolean;
	'data-tip'?: string;
	onChange: (checked: boolean) => void;
	className?: string;
}) {
	const id = useId();
	return (
		<div className={cn('inline-flex items-center justify-between gap-3', label && 'w-full', className)} title={tip}>
			{label ? (
				<label htmlFor={id} className="cursor-pointer text-sm text-foreground">
					{label}
				</label>
			) : null}
			<BaseSwitch.Root
				id={id}
				checked={checked}
				disabled={disabled}
				aria-label={ariaLabel}
				onCheckedChange={onChange}
				className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-input transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[checked]:bg-primary"
			>
				<BaseSwitch.Thumb className="pointer-events-none block size-4 translate-x-0.5 rounded-full bg-card shadow-xs transition-transform data-[checked]:translate-x-4" />
			</BaseSwitch.Root>
		</div>
	);
}

export function Radios<T extends string>({
	legend,
	hideLegend = false,
	name,
	value,
	options,
	onChange,
	className,
}: {
	legend?: string;
	hideLegend?: boolean;
	name?: string;
	value: T;
	options: readonly {
		value: T;
		label: ReactNode;
		description?: ReactNode;
		detail?: ReactNode;
		disabled?: boolean;
		reason?: string | null;
	}[];
	onChange: (value: T) => void;
	className?: string;
}) {
	const autoName = useId();
	const groupName = name ?? autoName;
	return (
		<fieldset className={cn('flex flex-col gap-1.5', className)}>
			{legend ? (
				<legend className={hideLegend ? 'sr-only' : 'mb-1 text-xs font-semibold text-muted-foreground'}>
					{legend}
				</legend>
			) : null}
			{options.map((opt) => {
				const selected = opt.value === value;
				return (
					<label
						key={opt.value}
						title={opt.disabled && opt.reason ? opt.reason : undefined}
						className={cn(
							'flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring',
							selected
								? 'border-ring/50 bg-primary/10 text-foreground'
								: 'border-border bg-card text-foreground hover:bg-accent/50',
							opt.disabled && 'pointer-events-none opacity-50',
						)}
					>
						<input
							type="radio"
							name={groupName}
							value={opt.value}
							checked={selected}
							disabled={opt.disabled}
							onChange={() => {
								onChange(opt.value);
							}}
							className="mt-0.5 size-4 accent-primary"
						/>
						<span className="flex min-w-0 flex-1 flex-col">
							<span className="font-medium">{opt.label}</span>
							{opt.description ? (
								<span className="text-xs text-muted-foreground">{opt.description}</span>
							) : null}
						</span>
						{opt.detail ? (
							<span className="shrink-0 text-xs text-muted-foreground">{opt.detail}</span>
						) : null}
					</label>
				);
			})}
		</fieldset>
	);
}

export function Options<T extends string>({
	legend,
	hideLegend = false,
	name,
	value,
	options,
	onChange,
	className,
}: {
	legend?: string;
	hideLegend?: boolean;
	name?: string;
	value: T;
	options: readonly { value: T; label: ReactNode; icon?: ReactNode; disabled?: boolean; reason?: string | null }[];
	onChange: (value: T) => void;
	className?: string;
}) {
	const autoName = useId();
	const groupName = name ?? autoName;
	return (
		<fieldset
			className={cn(
				'inline-flex max-w-full flex-wrap divide-x divide-border overflow-hidden rounded-md border border-border bg-secondary/50',
				className,
			)}
		>
			{legend ? <legend className={hideLegend ? 'sr-only' : 'sr-only'}>{legend}</legend> : null}
			{options.map((opt) => {
				const selected = opt.value === value;
				return (
					<label
						key={opt.value}
						className={cn(
							'inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring',
							selected
								? 'bg-primary/15 text-accent-text'
								: 'text-muted-foreground hover:bg-accent hover:text-foreground',
							opt.disabled && 'pointer-events-none opacity-50',
						)}
					>
						<input
							type="radio"
							name={groupName}
							value={opt.value}
							checked={selected}
							disabled={opt.disabled}
							onChange={() => {
								onChange(opt.value);
							}}
							className="sr-only"
						/>
						{opt.icon}
						<span>{opt.label}</span>
					</label>
				);
			})}
		</fieldset>
	);
}

const SWATCHES = [
	'#ffffff',
	'#cad3f5',
	'#181926',
	'#000000',
	'#ef4444',
	'#f97316',
	'#eab308',
	'#22c55e',
	'#06b6d4',
	'#3b82f6',
	'#8b5cf6',
	'#ec4899',
];

export function ColorPicker({
	value,
	onChange,
	labels,
}: {
	value: string;
	onChange: (hex: string) => void;
	labels?: { plane?: string; hue?: string; hex?: string };
}) {
	const [draft, setDraft] = useState(value);
	const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff';
	return (
		<div className="flex w-52 flex-col gap-2.5">
			<div className="flex items-center gap-2">
				<input
					type="color"
					aria-label={labels?.plane ?? 'Color'}
					value={hex}
					onChange={(event) => {
						setDraft(event.target.value);
						onChange(event.target.value);
					}}
					className="h-9 w-12 cursor-pointer rounded-md border border-border bg-transparent p-0.5"
				/>
				<input
					type="text"
					aria-label={labels?.hex ?? 'Hex'}
					value={draft}
					onChange={(event) => {
						const v = event.target.value;
						setDraft(v);
						if (/^#[0-9a-f]{6}$/i.test(v)) onChange(v);
					}}
					className="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-2.5 font-mono text-xs text-foreground"
				/>
			</div>
			<div className="grid grid-cols-6 gap-1.5">
				{SWATCHES.map((swatch) => (
					<button
						key={swatch}
						type="button"
						aria-label={swatch}
						onClick={() => {
							setDraft(swatch);
							onChange(swatch);
						}}
						style={{ backgroundColor: swatch }}
						className={cn(
							'size-7 rounded-md border border-border transition-transform hover:scale-105',
							value.toLowerCase() === swatch && 'ring-2 ring-ring ring-offset-1 ring-offset-popover',
						)}
					/>
				))}
			</div>
		</div>
	);
}
