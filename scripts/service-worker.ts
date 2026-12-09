/**
 * After the build and the prerendered pages: the service worker (src/service-worker.ts), given the
 * list of files it caches. Its content changes with every build that changes a file, which is how
 * browsers learn there is a new version.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const DIST = 'dist';

function walk(directory: string): string[] {
	return readdirSync(directory).flatMap((name) => {
		const path = join(directory, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

const files = walk(DIST)
	.map((path) => `/${relative(DIST, path).replaceAll('\\', '/')}`)
	.filter(
		(path) =>
			![
				'/sw.js',
				'/robots.txt',
				'/sitemap.xml',
				'/og-image.png',
				'/404.html',
				'/_headers',
				'/_redirects',
				'/healthz',
			].includes(path) && !path.startsWith('/.'),
	)
	.toSorted();

// Cached once used, not ahead: subtitle fonts, WOFF copies attached to exports, home screenshots,
// stickers (184 SVGs), non-root prerendered HTML shells (offline navigation falls back to /index.html),
// heavy per-editor WASM modules and codec encoders/decoders.
const SUBTITLE_FONTS =
	/\/(arimo|tinos|cousine|gelasio|comic-neue|carlito|geist|geist-mono|oswald|playfair-display|caveat|anton|bebas-neue|pacifico|permanent-marker)-latin(-ext)?-(400|700)-(normal|italic)-[^/]+\.woff2$|\/default-[^/]+\.woff2$/;
const NON_LATIN_UI_FONT = /\/geist(-mono)?-(cyrillic|vietnamese|symbols2)[^/]*-wght-[^/]+\.woff2$/;
const lazy = files.filter(
	(path) =>
		(path.endsWith('.html') && path !== '/index.html') ||
		SUBTITLE_FONTS.test(path) ||
		NON_LATIN_UI_FONT.test(path) ||
		path.endsWith('.woff') ||
		path.startsWith('/shots/') ||
		path.startsWith('/stickers/') ||
		path.startsWith('/icons/') ||
		path.endsWith('.wasm') ||
		/\/mediabunny-(dts|ac3|prores|aac-encoder|mp3-encoder|flac-encoder)-|\/libheif-bundle-/.test(path),
);
// The app shell: /index.html, what the first page loads, and the web manifest.
const index = readFileSync(join(DIST, 'index.html'), 'utf8');
const linked = new Set([...index.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]));
// And the interface's own Latin fonts, which its style sheet names (other scripts cache on use).
for (const sheet of [...linked].filter((path) => path?.endsWith('.css'))) {
	const css = readFileSync(join(DIST, sheet ?? ''), 'utf8');
	for (const match of css.matchAll(/url\((\/assets\/[^)]+\.woff2)\)/g)) {
		if (match[1] && !NON_LATIN_UI_FONT.test(match[1])) linked.add(match[1]);
	}
}
const shell = files.filter((path) => path === '/index.html' || linked.has(path) || path === '/manifest.webmanifest');
const rest = files.filter((path) => !shell.includes(path) && !lazy.includes(path));

const built = await Bun.build({
	entrypoints: ['src/service-worker.ts'],
	minify: true,
	target: 'browser',
	define: { SHELL: JSON.stringify(shell), REST: JSON.stringify(rest), LAZY: JSON.stringify(lazy) },
});
const [output] = built.outputs;
if (!built.success || !output) throw new Error(built.logs.join('\n'));
writeFileSync(join(DIST, 'sw.js'), await output.text());

const size = (list: string[]) =>
	(list.reduce((sum, path) => sum + statSync(join(DIST, path)).size, 0) / 1e6).toFixed(1);
console.log(
	`Service worker: ${shell.length} files at install (${size(shell)} MB), ${rest.length} after (${size(rest)} MB), ${lazy.length} on use (${size(lazy)} MB).`,
);
