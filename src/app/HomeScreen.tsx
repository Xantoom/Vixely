import { Link } from '@tanstack/react-router';
import { type KeyboardEvent, useId, useState } from 'react';
import { EDITOR_ORDER, EDITORS, type MediaKind } from '@/editors/registry';
import { Tile } from '@/ui/Tile';
import { DropZone } from './DropZone';
import { usePageHead } from './head';
import { homeCopy } from './home/copy';
import { Shot } from './home/Shot';
import { useLocale } from './locale';
import { SiteFooter } from './SiteFooter';
import { SiteHeader } from './SiteHeader';
import { TASKS } from './tasks';

const SECTION = 'grid scroll-mt-20 gap-8 pt-[clamp(4rem,8vw,6.5rem)] max-md:gap-6 max-md:pt-14';
const H2 = 'text-2xl font-bold tracking-tight text-balance md:text-3xl';

/** The pictures of an editor, wrapping cleanly so every caption stays readable on phones too. */
function ShotTabs({
	shots,
	shot,
	onShot,
}: {
	shots: readonly { name: string; caption: string }[];
	shot: number;
	onShot: (index: number) => void;
}) {
	return (
		<figcaption className="flex flex-wrap gap-1.5">
			{shots.map((item, index) => (
				<button
					key={item.name}
					type="button"
					aria-pressed={index === shot}
					onClick={() => {
						onShot(index);
					}}
					className="text-sm text-fg-faint hover:text-fg aria-pressed:bg-sunken aria-pressed:text-fg rounded-full px-3.5 py-1.5 font-medium transition-colors"
				>
					{item.caption}
				</button>
			))}
		</figcaption>
	);
}

function SectionHeader({ id, title, lede }: { id: string; title: string; lede?: string }) {
	return (
		<header className="grid max-w-[46rem] gap-3">
			<h2 id={id} className={H2}>
				{title}
			</h2>
			{lede && <p className="text-base leading-relaxed text-fg-muted">{lede}</p>}
		</header>
	);
}

/**
 * The top of the page is the way in: the same drop zone as in the editors, which takes a dropped,
 * pasted or chosen file and opens the editor made for it.
 */
function Hero() {
	const copy = homeCopy();
	return (
		<section className="grid gap-6 pt-[clamp(1.5rem,3vw,2.5rem)] max-md:pt-4" aria-labelledby="start">
			<h1 id="start" className="sr-only">
				<span className="pointer-coarse:hidden">{copy.title}</span>
				<span className="pointer-fine:hidden">{copy.touchTitle}</span>
			</h1>
			<div className="mx-auto w-full max-w-[60rem]">
				<DropZone large />
			</div>
		</section>
	);
}

function EditorTabs() {
	const copy = homeCopy();
	const [kind, setKind] = useState<MediaKind>('video');
	const [shot, setShot] = useState(0);
	const base = useId();
	const editor = copy.editors[kind];
	const current = editor.shots[shot] ?? editor.shots[0];

	const choose = (next: MediaKind) => {
		setKind(next);
		setShot(0);
	};
	// Arrow keys move between tabs, as in any tab list.
	const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
		if (!step) return;
		event.preventDefault();
		const index = (EDITOR_ORDER.indexOf(kind) + step + EDITOR_ORDER.length) % EDITOR_ORDER.length;
		const next = EDITOR_ORDER[index] ?? 'video';
		choose(next);
		document.getElementById(`${base}-tab-${next}`)?.focus();
	};

	return (
		<section className={SECTION} aria-labelledby="editors">
			<SectionHeader id="editors" title={copy.editorsTitle} />
			<div role="tablist" aria-labelledby="editors" className="flex flex-wrap gap-2">
				{EDITOR_ORDER.map((id) => (
					<button
						key={id}
						id={`${base}-tab-${id}`}
						type="button"
						role="tab"
						data-media={id}
						aria-selected={id === kind}
						aria-controls={`${base}-panel`}
						tabIndex={id === kind ? 0 : -1}
						onClick={() => {
							choose(id);
						}}
						onKeyDown={onKeyDown}
						className="text-sm flex items-center gap-2.5 rounded-full py-1.5 pe-4 ps-1.5 font-medium shadow-[inset_0_0_0_1px_var(--x-line-strong)] transition-[background-color,box-shadow] duration-150 hover:bg-[var(--x-sunken)] aria-selected:bg-[var(--x-sunken)] aria-selected:shadow-[inset_0_0_0_1.5px_var(--ed)]"
					>
						<Tile kind={id} className="!rounded-full" />
						{copy.editors[id].title}
					</button>
				))}
			</div>
			<div
				id={`${base}-panel`}
				role="tabpanel"
				aria-labelledby={`${base}-tab-${kind}`}
				data-media={kind}
				className="grid items-start gap-[clamp(1.5rem,4vw,3.5rem)] lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
			>
				<figure className="grid gap-3">
					<div className="border-line overflow-hidden rounded-lg border">
						{current && (
							<Shot
								key={current.name}
								name={current.name}
								alt={current.alt}
								sizes="(min-width: 1024px) 700px, 94vw"
								eager
							/>
						)}
					</div>
					<ShotTabs key={kind} shots={editor.shots} shot={shot} onShot={setShot} />
				</figure>
				<div className="grid gap-5">
					<h3 className="text-2xl font-bold tracking-tight">{editor.title}</h3>
					<p className="text-base leading-relaxed text-fg-muted">{editor.lede}</p>
					<ul className="grid gap-4">
						{editor.points.map(([title, text]) => (
							<li key={title} className="grid gap-1">
								<span className="text-[0.9375rem] font-semibold text-fg">{title}</span>
								<span className="text-[0.9375rem] leading-relaxed text-fg-muted">{text}</span>
							</li>
						))}
					</ul>
					<Link
						to={EDITORS[kind].path}
						className="x-button justify-self-start"
						data-variant="primary"
						data-size="lg"
					>
						{editor.open}
					</Link>
				</div>
			</div>
		</section>
	);
}

function Tasks() {
	const copy = homeCopy();
	return (
		<section className={SECTION} aria-labelledby="tasks">
			<SectionHeader id="tasks" title={copy.tasksTitle} />
			<div className="grid grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] gap-x-8 gap-y-10 max-md:hidden">
				{EDITOR_ORDER.map((kind) => (
					<div key={kind} data-media={kind} className="grid content-start gap-3">
						<h3 className="flex items-center gap-2.5 font-bold">
							<Tile kind={kind} size="sm" />
							{copy.editors[kind].title}
						</h3>
						<ul className="x-list text-sm">
							{TASKS.filter((task) => task.editor === kind).map((task) => (
								<li key={task.slug}>
									<Link to="/tools/$task" params={{ task: task.slug }}>
										{task.title()}
									</Link>
								</li>
							))}
						</ul>
					</div>
				))}
			</div>
			<div className="border-line -mt-2 grid border-t md:hidden">
				{EDITOR_ORDER.map((kind) => {
					const tasks = TASKS.filter((task) => task.editor === kind);
					return (
						<details key={kind} data-media={kind} className="x-accordion">
							<summary>
								<Tile kind={kind} size="sm" />
								<span className="flex-1">{copy.editors[kind].title}</span>
								<span className="text-sm text-fg-faint x-tabular">{tasks.length}</span>
							</summary>
							<ul className="grid ps-10">
								{tasks.map((task) => (
									<li key={task.slug}>
										<Link
											to="/tools/$task"
											params={{ task: task.slug }}
											className="text-sm text-fg-muted active:text-fg block py-2.5"
										>
											{task.title()}
										</Link>
									</li>
								))}
							</ul>
						</details>
					);
				})}
			</div>
		</section>
	);
}

function Formats() {
	const copy = homeCopy();
	return (
		<section className={SECTION} aria-labelledby="formats">
			<SectionHeader id="formats" title={copy.formatsTitle} />
			<dl className="x-list">
				{copy.formats.map((group) => (
					<div key={group.kind} data-media={group.kind}>
						<dt className="flex items-center gap-2.5">
							<span className="bg-ed size-2 rounded-full" aria-hidden="true" />
							{group.title}
						</dt>
						<dd>{group.items.join(', ')}</dd>
					</div>
				))}
			</dl>
		</section>
	);
}

function Faq() {
	const copy = homeCopy();
	return (
		<section className={SECTION} aria-labelledby="faq">
			<SectionHeader id="faq" title={copy.faqTitle} />
			<div>
				{copy.faq.map(([question, answer]) => (
					<details key={question} className="x-accordion">
						<summary>{question}</summary>
						<p className="max-w-[62ch]">{answer}</p>
					</details>
				))}
			</div>
		</section>
	);
}

export function HomeScreen() {
	useLocale();
	usePageHead(null);
	return (
		<div className="flex min-h-full flex-col">
			<SiteHeader />
			<main className="x-container pb-[clamp(4rem,8vw,6.5rem)]">
				<Hero />
				<EditorTabs />
				<Tasks />
				<Formats />
				<Faq />
			</main>
			<SiteFooter />
		</div>
	);
}
