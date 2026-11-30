/// <reference types="vitest/config" />
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Cross-origin isolation enables SharedArrayBuffer, which the multithreaded WASM encoders need.
// Production serves the same headers from public/_headers.
const isolationHeaders = {
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Embedder-Policy': 'require-corp',
};

const pkg: unknown = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const version =
	typeof pkg === 'object' && pkg !== null && 'version' in pkg && typeof pkg.version === 'string'
		? pkg.version
		: '0.0.0';

// The preview also runs under the site's policy, so the browser checks see what it blocks.
const policy =
	/Content-Security-Policy: (.+)/.exec(readFileSync(new URL('./public/_headers', import.meta.url), 'utf8'))?.[1] ??
	'';
const compilerRuntime = fileURLToPath(new URL('./src/app/compiler-runtime.ts', import.meta.url));
const compilerRuntimeNormalized = compilerRuntime.replaceAll('\\', '/');

export default defineConfig({
	// The app's version, written into the files it makes (ASS scripts name it as their editor).
	define: { __VIXELY_VERSION__: JSON.stringify(version) },
	plugins: [
		{
			// Compiled components import `c` from `react/compiler-runtime`: routing `src/` through
			// our wrapper resets every component's memo cache in place when the language changes, so
			// Paraglide's `m.*()` updates live without unmounting editors.
			name: 'vixely:locale-compiler-runtime',
			enforce: 'pre',
			resolveId(source, importer) {
				if (source !== 'react/compiler-runtime' || !importer) return null;
				const clean = importer.split('?', 1)[0]?.replaceAll('\\', '/') ?? '';
				if (!clean.includes('/src/') || clean === compilerRuntimeNormalized) return null;
				return compilerRuntime;
			},
		},
		{
			// The examples of the editors (public/samples) are for development: production doesn't ship them.
			name: 'vixely:drop-samples',
			apply: 'build',
			closeBundle() {
				rmSync(fileURLToPath(new URL('./dist/samples', import.meta.url)), { recursive: true, force: true });
			},
		},
		tanstackRouter({ target: 'react', autoCodeSplitting: true }),
		react({ compiler: true }),
		tailwindcss(),
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/paraglide',
			emitTsDeclarations: true,
			// On disk: scripts/prerender.tsx reads the messages without Vite.
			outputStructure: 'message-modules',
			// Client-only app: remember the choice locally, otherwise follow the browser language
			// (src/app/locale.ts puts French addresses first). The language found is then kept in a
			// variable: every message asks for it, and storage is read only once.
			strategy: ['globalVariable', 'localStorage', 'preferredLanguage', 'baseLocale'],
		}),
	],
	resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
	// JASSUB finds its worker and WASM next to its own files: it must stay out of the pre-bundle,
	// which only takes the packages it imports.
	optimizeDeps: {
		exclude: ['jassub'],
		include: [
			'jassub > abslink',
			'jassub > abslink/w3c',
			'jassub > lfa-ponyfill',
			'jassub > rvfc-polyfill',
			'jassub > throughput',
		],
	},
	server: { headers: isolationHeaders },
	preview: { headers: { ...isolationHeaders, 'Content-Security-Policy': policy } },
	// The manifest tells scripts/prerender.tsx which files each page needs, to announce them early.
	build: { target: 'es2023', manifest: true },
	// Workers share chunks with the app: the default format copies what they import lazily into each.
	worker: { format: 'es' },
	test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
