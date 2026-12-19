import pkg from '../package.json' with { type: 'json' };

// Mirrors Vite's `define.__VIXELY_VERSION__` when running tests under `bun test`.
Object.assign(globalThis, { __VIXELY_VERSION__: pkg.version });
