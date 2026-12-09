import { Link } from '@tanstack/react-router';
import { EDITOR_ORDER, EDITORS } from '@/editors/registry';
import { m } from '@/paraglide/messages.js';
import { LogoMark } from '@/ui/Logo';
import { homeCopy } from './home/copy';
import { TASKS } from './tasks';

/** Tasks worth a place at the foot of every page. */
const FOOT_TASKS = new Set(['compress-video', 'video-to-gif', 'compress-image', 'normalize-audio', 'resync-subtitles']);

/** Every page's foot: the editors, the main tasks, the pages about the site and its source. */
export function SiteFooter() {
	const copy = homeCopy();
	return (
		<footer className="x-site-footer">
			<div className="x-container">
				<div>
					<Link to="/" aria-label={m.app_home()} className="x-site-name">
						<LogoMark size={28} />
						<span translate="no">Vixely</span>
					</Link>
					<p className="mt-2 max-w-[26ch]">{copy.footer.tagline}</p>
				</div>
				<nav aria-label={copy.footer.editors}>
					<h2>{copy.footer.editors}</h2>
					{EDITOR_ORDER.map((kind) => (
						<Link key={kind} to={EDITORS[kind].path}>
							{EDITORS[kind].label()}
						</Link>
					))}
				</nav>
				<nav aria-label={copy.footer.tasks}>
					<h2>{copy.footer.tasks}</h2>
					{TASKS.filter((task) => FOOT_TASKS.has(task.slug)).map((task) => (
						<Link key={task.slug} to="/tools/$task" params={{ task: task.slug }}>
							{task.title()}
						</Link>
					))}
				</nav>
				<nav aria-label={copy.footer.resources}>
					<h2>{copy.footer.resources}</h2>
					<Link to="/" hash="faq">
						{copy.nav.faq}
					</Link>
					<Link to="/system">{copy.footer.system}</Link>
					<a href="https://github.com/Xantoom/Vixely">{copy.footer.source}</a>
				</nav>
				<nav aria-label={copy.footer.legal}>
					<h2>{copy.footer.legal}</h2>
					<Link to="/about">{m.page_about()}</Link>
					<Link to="/privacy">{m.page_privacy()}</Link>
					<Link to="/terms">{m.page_terms()}</Link>
					<Link to="/legal">{m.page_legal()}</Link>
				</nav>
			</div>
		</footer>
	);
}
