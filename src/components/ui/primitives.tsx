import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { cva } from 'class-variance-authority';
import { Check, Languages, Loader2, Search, X } from 'lucide-react';
import {
	type ButtonHTMLAttributes,
	createContext,
	type ReactElement,
	type ReactNode,
	type Ref,
	useContext,
	useId,
	useState,
} from 'react';
import { type BrandName, brand } from 'xantoom-design/brand';
import { type FlagCode, flag } from 'xantoom-design/flags';
import { cn } from '@/lib/utils';

const CloseContext = createContext<(() => void) | undefined>(undefined);

/** Returns a function that closes the nearest Popover or Dialog. */
export function useClose(): () => void {
	const close = useContext(CloseContext);
	return close ?? (() => {});
}

export const buttonVariants = cva(
	'inline-flex shrink-0 items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
	{
		variants: {
			variant: {
				primary: 'bg-primary text-primary-foreground shadow-xs hover:opacity-90',
				secondary: 'border border-border bg-secondary text-secondary-foreground hover:bg-accent',
				ghost: 'text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-accent-text',
				danger: 'bg-destructive text-destructive-foreground hover:opacity-90',
			},
			size: {
				sm: 'h-8 px-2.5 text-xs [&_svg]:size-3.5',
				md: 'h-9 px-3.5 text-sm [&_svg]:size-4',
				lg: 'h-10 px-5 text-sm [&_svg]:size-4',
			},
		},
		defaultVariants: { variant: 'secondary', size: 'md' },
	},
);

export function Button({
	variant = 'secondary',
	size = 'md',
	busy = false,
	disabled,
	className,
	children,
	type = 'button',
	onClick,
	ref,
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
	variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
	size?: 'sm' | 'md' | 'lg';
	busy?: boolean;
	ref?: Ref<HTMLButtonElement>;
}) {
	return (
		<button
			ref={ref}
			type={type}
			disabled={disabled}
			aria-disabled={busy || undefined}
			onClick={busy ? undefined : onClick}
			className={cn(buttonVariants({ variant, size }), 'relative', className)}
			{...props}
		>
			{busy ? (
				<>
					<span className="invisible inline-flex items-center gap-2">{children}</span>
					<Loader2 className="absolute size-4 animate-spin" aria-hidden="true" />
				</>
			) : (
				children
			)}
		</button>
	);
}

export function IconButton({
	label,
	tooltip,
	variant = 'ghost',
	size = 'md',
	className,
	children,
	type = 'button',
	ref,
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
	label: string;
	tooltip?: string | false;
	variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
	size?: 'sm' | 'md' | 'lg';
	ref?: Ref<HTMLButtonElement>;
}) {
	const tip = tooltip === false ? undefined : (tooltip ?? label);
	const box = size === 'sm' ? 'size-8' : size === 'lg' ? 'size-10' : 'size-9';
	return (
		<button
			ref={ref}
			type={type}
			aria-label={label}
			title={tip}
			className={cn(buttonVariants({ variant, size }), box, 'p-0', className)}
			{...props}
		>
			{children}
		</button>
	);
}

export function Dialog({
	open,
	onClose,
	title,
	description,
	icon,
	actions,
	closeLabel,
	variant = 'default',
	className,
	children,
	'data-media': media,
}: {
	open: boolean;
	onClose: () => void;
	title?: ReactNode;
	description?: ReactNode;
	icon?: ReactNode;
	actions?: ReactNode;
	closeLabel?: string;
	variant?: 'default' | 'alert' | 'sheet';
	className?: string;
	children?: ReactNode;
	'data-media'?: string;
}) {
	return (
		<BaseDialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<BaseDialog.Portal>
				<BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
				<BaseDialog.Popup
					data-media={media}
					className={cn(
						'fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg outline-none transition-transform duration-150 data-[ending-style]:scale-95 data-[starting-style]:scale-95',
						variant === 'alert' && 'w-[min(26rem,calc(100vw-2rem))]',
						className,
					)}
				>
					<CloseContext value={onClose}>
						{title || closeLabel ? (
							<div className="flex items-start justify-between gap-3">
								<div className="flex items-center gap-2.5">
									{icon ? <span className="shrink-0 text-accent-text">{icon}</span> : null}
									{title ? (
										<BaseDialog.Title className="text-base font-semibold tracking-tight text-foreground">
											{title}
										</BaseDialog.Title>
									) : null}
								</div>
								{closeLabel ? (
									<BaseDialog.Close
										aria-label={closeLabel}
										className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
									>
										<X className="size-4" aria-hidden="true" />
									</BaseDialog.Close>
								) : null}
							</div>
						) : null}
						{description ? (
							<BaseDialog.Description className="text-sm leading-relaxed text-muted-foreground">
								{description}
							</BaseDialog.Description>
						) : null}
						{children}
						{actions ? <div className="mt-2 flex flex-wrap justify-end gap-2">{actions}</div> : null}
					</CloseContext>
				</BaseDialog.Popup>
			</BaseDialog.Portal>
		</BaseDialog.Root>
	);
}

export type TriggerProps = {
	'aria-expanded'?: boolean;
	'aria-haspopup'?: 'menu' | 'dialog' | 'listbox' | 'true' | 'false' | boolean;
	onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
};

export function Menu({
	label,
	trigger,
	children,
	className,
	align = 'start',
	side = 'bottom',
}: {
	label?: string;
	rows?: number;
	align?: 'start' | 'center' | 'end';
	side?: 'top' | 'bottom' | 'left' | 'right';
	className?: string;
	trigger: (props: Record<string, unknown>) => ReactElement;
	children: ReactNode;
}) {
	return (
		<BaseMenu.Root>
			<BaseMenu.Trigger render={(props) => trigger({ ...props })} />
			<BaseMenu.Portal>
				<BaseMenu.Positioner side={side} align={align} sideOffset={6} className="z-50 outline-none">
					<BaseMenu.Popup
						aria-label={label}
						className={cn(
							'max-h-80 min-w-44 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none transition-transform duration-100 data-[ending-style]:scale-95 data-[starting-style]:scale-[0.98]',
							className,
						)}
					>
						{children}
					</BaseMenu.Popup>
				</BaseMenu.Positioner>
			</BaseMenu.Portal>
		</BaseMenu.Root>
	);
}

export function MenuItem({
	icon,
	description,
	detail,
	checked,
	disabled,
	onSelect,
	href,
	children,
	className,
}: {
	icon?: ReactNode;
	description?: string;
	detail?: string;
	checked?: boolean;
	disabled?: boolean;
	onSelect?: () => void;
	href?: string;
	children: ReactNode;
	className?: string;
}) {
	const inner = (
		<>
			{checked !== undefined ? (
				<span
					className="inline-flex size-4 shrink-0 items-center justify-center text-accent-text"
					aria-hidden="true"
				>
					{checked ? <Check className="size-3.5" /> : null}
				</span>
			) : null}
			{icon ? <span className="inline-flex shrink-0 items-center text-muted-foreground">{icon}</span> : null}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate">{children}</span>
				{description ? <span className="truncate text-xs text-muted-foreground">{description}</span> : null}
			</span>
			{detail ? <span className="ml-2 shrink-0 text-xs text-muted-foreground">{detail}</span> : null}
		</>
	);
	const cls = cn(
		'flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
		className,
	);
	if (href) {
		return (
			<BaseMenu.Item disabled={disabled} className={cls} render={<a href={href} />}>
				{inner}
			</BaseMenu.Item>
		);
	}
	return (
		<BaseMenu.Item disabled={disabled} onClick={onSelect} className={cls}>
			{inner}
		</BaseMenu.Item>
	);
}

export function MenuLabel({ children, className }: { children: ReactNode; className?: string }) {
	return <div className={cn('px-2.5 py-1.5 text-xs font-semibold text-muted-foreground', className)}>{children}</div>;
}

export function MenuSeparator({ className }: { className?: string }) {
	return <BaseMenu.Separator className={cn('my-1 h-px bg-border', className)} />;
}

export function Popover({
	label,
	trigger,
	children,
	className,
	align = 'center',
	side = 'bottom',
}: {
	label?: string;
	trigger: (props: Record<string, unknown>) => ReactElement;
	children: ReactNode;
	className?: string;
	align?: 'start' | 'center' | 'end';
	side?: 'top' | 'bottom' | 'left' | 'right';
}) {
	const [open, setOpen] = useState(false);
	return (
		<BasePopover.Root open={open} onOpenChange={setOpen}>
			<BasePopover.Trigger render={(props) => trigger({ ...props })} />
			<BasePopover.Portal>
				<BasePopover.Positioner side={side} align={align} sideOffset={6} className="z-50 outline-none">
					<BasePopover.Popup
						aria-label={label}
						className={cn(
							'rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg outline-none transition-transform duration-100 data-[ending-style]:scale-95 data-[starting-style]:scale-[0.98]',
							className,
						)}
					>
						<CloseContext
							value={() => {
								setOpen(false);
							}}
						>
							{children}
						</CloseContext>
					</BasePopover.Popup>
				</BasePopover.Positioner>
			</BasePopover.Portal>
		</BasePopover.Root>
	);
}

export interface CommandItem {
	id: string;
	label: string;
	icon?: ReactNode;
	hint?: ReactNode;
	onSelect: () => void;
}

export interface CommandGroup {
	id: string;
	label: string;
	items: CommandItem[];
}

export function CommandPalette({
	open,
	onClose,
	label,
	placeholder,
	query,
	onQueryChange,
	groups,
	empty,
}: {
	open: boolean;
	onClose: () => void;
	label: string;
	placeholder: string;
	query: string;
	onQueryChange: (value: string) => void;
	groups: CommandGroup[];
	empty: string;
}) {
	const visible = groups.filter((g) => g.items.length > 0);
	return (
		<BaseDialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<BaseDialog.Portal>
				<BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px]" />
				<BaseDialog.Popup className="fixed top-[15%] left-1/2 z-50 flex max-h-[70dvh] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none">
					<div className="flex items-center gap-2 border-b border-border px-3.5">
						<Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<input
							type="search"
							autoFocus
							aria-label={label}
							placeholder={placeholder}
							value={query}
							onChange={(event) => {
								onQueryChange(event.target.value);
							}}
							className="h-11 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
						/>
					</div>
					<div className="flex-1 overflow-y-auto p-1.5">
						{visible.length === 0 ? (
							<p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
						) : (
							visible.map((group) => (
								<div key={group.id} className="mb-2 last:mb-0">
									<div className="px-2.5 py-1 text-xs font-semibold text-muted-foreground">
										{group.label}
									</div>
									{group.items.map((item) => (
										<button
											key={item.id}
											type="button"
											onClick={() => {
												item.onSelect();
												onClose();
											}}
											className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
										>
											{item.icon ? (
												<span className="shrink-0 text-muted-foreground">{item.icon}</span>
											) : null}
											<span className="flex-1 truncate">{item.label}</span>
											{item.hint}
										</button>
									))}
								</div>
							))
						)}
					</div>
				</BaseDialog.Popup>
			</BaseDialog.Portal>
		</BaseDialog.Root>
	);
}

export function StatusPage({
	code,
	title,
	text,
	children,
}: {
	code?: string;
	title: string;
	text?: string;
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
			{code ? <p className="font-mono text-sm font-medium text-muted-foreground">{code}</p> : null}
			<h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
			{text ? <p className="max-w-md text-sm text-muted-foreground">{text}</p> : null}
			{children ? <div className="mt-3 flex flex-col items-center gap-2">{children}</div> : null}
		</div>
	);
}

export function ErrorPage({
	title,
	text,
	retryLabel,
	onRetry,
}: {
	title: string;
	text: string;
	retryLabel: string;
	onRetry: () => void;
}) {
	return (
		<StatusPage title={title} text={text}>
			<Button variant="primary" onClick={onRetry}>
				{retryLabel}
			</Button>
		</StatusPage>
	);
}

export function Brand({
	name,
	size = 24,
	label,
	className,
}: {
	name: BrandName;
	size?: number;
	label?: string;
	className?: string;
}) {
	const id = useId().replaceAll(':', '');
	const svg = brand(name, label === undefined ? { size, id } : { size, label, id });
	return (
		<span
			className={cn('inline-flex shrink-0 items-center justify-center', className)}
			// oxlint-disable-next-line react/no-danger -- trusted SVG bundled from xantoom-design/brand
			dangerouslySetInnerHTML={{ __html: svg }}
		/>
	);
}

export function Flag({ code, className }: { code: FlagCode; className?: string }) {
	const svg = flag(code, className ? { className } : undefined);
	return (
		<span
			className="inline-flex shrink-0 items-center"
			// oxlint-disable-next-line react/no-danger -- trusted SVG bundled from xantoom-design/flags
			dangerouslySetInnerHTML={{ __html: svg }}
		/>
	);
}

export function SystemIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinejoin="round"
			aria-hidden="true"
			className={cn('size-5', className)}
		>
			<circle cx="12" cy="12" r="9" />
			<path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
		</svg>
	);
}

export function ThemeCycle({
	value,
	labels,
	icons,
	onChange,
	className,
}: {
	value: 'system' | 'light' | 'dark';
	labels: Record<'system' | 'light' | 'dark', string>;
	icons: Record<'system' | 'light' | 'dark', ReactNode>;
	onChange: (next: 'system' | 'light' | 'dark') => void;
	className?: string;
}) {
	const order: readonly ('system' | 'light' | 'dark')[] = ['system', 'light', 'dark'];
	const next = order[(order.indexOf(value) + 1) % order.length] ?? 'system';
	const label = labels[value];
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			onClick={() => {
				onChange(next);
			}}
			className={cn(
				'x-touch-target relative grid h-10 min-w-10 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-sunken hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
				className,
			)}
		>
			{icons[value]}
		</button>
	);
}

export function LanguageMenu<T extends string>({
	label,
	value,
	languages,
	onChange,
}: {
	label: string;
	value: T;
	languages: { code: T; name: string; flag: FlagCode }[];
	onChange: (code: T) => void;
}) {
	return (
		<Menu
			label={label}
			align="end"
			trigger={(props) => (
				<button
					{...props}
					type="button"
					aria-label={label}
					title={label}
					className="x-touch-target relative grid h-10 min-w-10 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-sunken hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
				>
					<Languages className="size-5" aria-hidden="true" />
				</button>
			)}
		>
			{languages.map((lang) => (
				<MenuItem
					key={lang.code}
					checked={lang.code === value}
					icon={<Flag code={lang.flag} />}
					onSelect={() => {
						if (lang.code !== value) onChange(lang.code);
					}}
				>
					{lang.name}
				</MenuItem>
			))}
		</Menu>
	);
}
