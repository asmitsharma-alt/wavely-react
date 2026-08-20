# Wavely — React (Vite)

React + Vite port of the original single-file `index.html` music player.

## Run

```bash
npm install
npm run dev      # dev server (http://localhost:5173)
npm run build    # production build -> dist/
npm run preview  # serve the production build
```

## Architecture

The original app is ~5,300 lines of imperative vanilla JS (audio engine, canvas
visualizers, lyrics, playlists, localStorage) that manipulate the DOM directly
and register ~100 inline `onclick` handlers resolving against global scope. A
full idiomatic React rewrite of all of that at once would be high-risk, so this
port uses an **incremental** strategy:

- **React owns the shell.** `src/App.jsx` renders the static layout — title bar,
  sidebar, main region, now-playing, player bar, mobile nav, and body-level
  overlays — as components under `src/components/`. `#app` is a CSS grid whose
  children are positioned by `grid-template-areas`, so each component's root IS
  the real grid element (correct `id` + grid-area); no wrapper divs are added.

- **The engine runs as-is.** The original runtime is kept verbatim in
  `public/engine.js` and loaded as a classic (non-module) global script from
  `App.jsx` *after* the shell mounts, exactly once. It binds to the shell by
  `id`, just as it did in the original document.

- **Icon-dense markup is injected verbatim.** Shell inner-HTML (hundreds of
  inline SVGs) lives in `src/shell/*.html` and is imported with Vite's `?raw`
  and injected via `dangerouslySetInnerHTML`. This guarantees pixel-identical
  icons and is the migration seam: convert one component's `raw` import to real
  JSX at a time without touching the rest.

- **Desktop shim** (`public/tauri-shim.js`) loads before the engine and
  self-guards when not running inside Tauri.

### Layout

```
index.html            Vite entry (head metadata, CSP, favicon, loads tauri-shim)
public/
  engine.js           Original runtime, unchanged
  tauri-shim.js       Tauri desktop bridge (no-op in the browser)
  favicon.svg
src/
  main.jsx            React entry
  App.jsx             Shell assembly + one-time engine loader
  styles/app.css      Extracted <style> block, unchanged
  components/*.jsx     TitleBar, Sidebar, MainView, NowPlaying, PlayerBar,
                      MobileNav, Background, Overlays
  shell/*.html        Verbatim inner-HTML slices consumed via ?raw
```

## Migrating a component to idiomatic React

1. Pick a component (e.g. `PlayerBar.jsx`).
2. Replace its `dangerouslySetInnerHTML` with hand-written JSX (convert
   `class`→`className`, `stroke-width`→`strokeWidth`, etc.).
3. Move the behavior it needs out of `engine.js` into React state/hooks, or keep
   calling the engine's global functions until fully ported.
4. Delete the corresponding `src/shell/*.html` slice once unused.
