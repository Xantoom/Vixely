# Vixely

Video, image, GIF, audio and subtitle editors that run entirely in the browser: files never leave the device. Static
site, no backend. Read this before changing anything.

## Stack

React 19, TypeScript, Tailwind CSS 4, Vite, Bun, TanStack Router, Zustand, Paraglide (English and French), Mediabunny,
WebCodecs, WebGL2, and Rust crates compiled to WebAssembly (`vixely-*`). Served by Cloudflare Workers as static assets
(`wrangler.jsonc`, `public/_headers`), with one small Worker for visit counting (`worker/`). `.github/workflows/ci.yml`
checks every push, then deploys `main` to vixely.app.

## Commands

```bash
bun install && bun run dev
bun run typecheck && bun run lint && bun run fmt:check && bun run test
bun run test:rust
```

- After changing a patched package, delete `node_modules/.vite` and restart the dev server.
- `FFMPEG=/path/to/ffmpeg bun scripts/app-samples.ts` rewrites the example files the editors offer (`public/samples/`).
  The home page pictures (`public/shots/`, 1920 and 960 px WebP, light and dark, en and fr) and `public/og-image.png` are
  drawn from the built app in Brave or Chrome: `<canvas content="drawable">` around an `<iframe drawable>` of 1440 × 900,
  then `drawElementImage()`. 2D canvases are missing from that drawing, so each first gets its `toDataURL()` as its own
  CSS background.
- A page can `import('/src/...')` from the dev server but `/@fs` paths fail: put temporary probe modules in `src/` and
  delete them after.

## Layout

- `src/editors/<kind>`: one folder per editor; `src/editor`: what they share; `src/media`: reading, decoding, saving.
- `src/workers`: everything heavy runs off the main thread. `src/document`: rules shared by timed editors.
- `src/app`: site shell, pages and the service worker's client; `messages/`: every string, in both languages.
- `patches/`: bun patches of Mediabunny (TrueHD in transport streams, ALAC in MP4/MKV, HDR, 10 bits) and JASSUB. Port them when upgrading: `bun patch <pkg>`,
  reapply with `patch -p1`, delete any `.rej` or `.orig` left behind, then `bun patch --commit`. bun applies patches
  without fuzz: on a shifted file it can insert hunks at the wrong line and still succeed. Only `dist/modules` is
  patched; `src/media/mediabunny-patch.test.ts` guards the M2TS and ALAC paths.
- `vendor/`: gifski without threads for WebAssembly, truehd without what took 15 GB to compile; see their `VIXELY.md`.

## Rules of the product

- Nothing of the user's files is ever sent anywhere. Any new request to another site goes in the privacy page.
- Encoding on the graphics card that fails offers a retry in software. No silent fallback.
- A size limit is a ceiling: it never inflates a file, and estimates must be honest.
- 7.1 TrueHD is decoded as 5.1, because Web Audio drops dialogue with 8 channels; copying keeps the 7.1.
- Never cut features, codecs, fallbacks or format support to save download size. Size cuts are only those that lose
  nothing (lazy loading, deduplication, compression).

## Rules of the interface

- Built on the Xantoom design system (see below): its tokens, Geist and Geist Mono, focus ring and scrollbars.
  Quiet flat chrome; colour only carries meaning. The only gradient is the logo's, on the main button outside the
  editors; inside an editor, filled controls take its colour (`--ed`). No glows, cards in panels or ALL CAPS.
- As little text as possible: icons with short tooltips, no marketing copy, no em dashes. Text must fit in both languages.
- Everything clickable has `cursor: pointer`; what drags sideways has `ew-resize`.
- Alerts are in-app dialogs, never `alert()` or `confirm()`. Scrollbars come from the design system.
- Export is a tab of the tool rail. Zoom has no buttons, only wheel and keyboard. Every editor can close its file.
- Phones: media full width at the top, then the timeline, the panel and the tool bar at the bottom.
- Aim for 120 fps: animate only `transform` and `opacity`, no CSS blur on large areas.
- Check every interface change in French and English at 1440, 1100, 820 and 390 px, light and dark.
- Home: a big drop zone at the top (phones too), then a plain list of what the app does.
- Behind media: a blurred ambient copy of the picture (`Ambient`), never flat black. Phones: full-bleed media, no black
  bars.
- Info panel: never repeat the file name, flag only what can't play. Tooltips never repeat visible words.
- One shared player bar (`PlayerControls`) for video, GIF and audio: time and fit on the left, play centred, volume
  bubble left of the track menus.
- Compare: a hold-to-compare button plus a side-by-side toggle with a draggable line (original on the left).
- Video editor: no multi-track montage. The Info timeline only seeks; cutting is in Edit. Sound and subtitle tracks are
  one HandBrake-style Tracks tab (one table per kind, one line unfolds at a time).
- Clicking a subtitle line seeks to its start, even while playing. GIFs loop with a stop button; over 1 min they start
  paused.
- Menus: a fixed title, the check on the left, the selected item not bold.
- Panels slide open without making the rest of the app jump.

## Local files

Personal tooling stays out of the repository: `.claude/`, `.impeccable/` and the like are ignored and must not be added.

## Design system

This project uses the Xantoom design system. Before any UI work (pages, components, styles, motion, icons,
layout), load the `xantoom-design` skill (installed on the machine, not in this repository) and follow it.
`bun run lint` also runs its lint. An exception kept on purpose carries its reason: `x-lint-ignore <rule>: <reason>`.
