# SET solver
Client-only SET solver: pick the cards on your table and see whether a set exists (e.g. to check a game in progress). Not a way to play SET. Vite + React 19 + TypeScript (strict). No backend, no router, no state library. Target: GitHub Pages (`vite.config.ts` has `base: './'`). Scaffold and look copied from the sibling `outer-space/` project (do not edit that one).

## Commands
- Gates (keep green): `npx tsc -b`, `npx vitest run`, `npx oxlint src`.
- Dev: `npx vite --port 5174`, http://localhost:5174. Reuse a running server rather than starting a second.
- Check UI changes in the browser with DOM queries and the console; screenshots only on request.

## Map (read a file only when you need it)
- `src/App.tsx`: app bar (title, letters toggle `Aa`, controls panel, tour), `SharedDefs` once, the `Solver`. Tour/controls text lives in `TOUR` / `CONTROLS`.
- `src/components/Solver.tsx`: 81-card picker (9 columns on wide screens: rows = number x shape, columns = shading x colour; auto-fill on phones), result panel (sticky right; above the picker on phones) with status, Clear all, picked cards (tap to remove) and the list of sets. Hover/focus a set to highlight its cards in picker and tray.
- `src/components/CardSvg.tsx`: `SharedDefs` injects each `src/assets/*.svg` as `<symbol id="set-<name>">` (`card-defs.svg` only contributes its `<defs>`: stripe patterns); `SetCard` composes `<use>` of `set-shape-*` with fill/stroke from colour and shading. `letters` adds an R/G/P corner letter (colour-blind mode).
- `src/components/Tour.tsx`, `ControlsPanel.tsx`: copied from Outer Space (spotlight tour, floating controls list); targets are `[data-tour=...]`.
- `src/logic/set.ts`: `Card` = 4 values 0..2 in `ATTRS` order (number, shape, shading, colour), `DECK` (index = `cardId`), `third`, `isSet`, `failingAttrs`, `explain`, `findSets` (O(n^2) via third lookup), `describe`. Tests beside it.

## Rules (never break)
- Three cards are a set when each attribute is all-same or all-different; for values 0..2 that is sum % 3 === 0, third = -(a+b) mod 3. Identical cards never form a set.
- Card art ids must stay unique per page: never put `<defs>`/ids inside a per-card `<svg>`; add art as a file in `src/assets/`.
- localStorage keys (wrap in try/catch): `set-tour-seen`, `set-letters`.
- Floating UI (tour, controls panel) uses `createPortal` to `document.body`.
- No new dependencies without asking.

## Tests
`npx vitest run`: deck, third/isSet, 1080 sets in the deck, explain, `findSets` vs brute force (300 random 12-card layouts), ~1 in 30 12-card layouts has no set (seeded), a 20-card set-free layout exists (DFS). The upper bound (21 is impossible) is a known theorem, not tested.

## Next
Pick cards from a phone photo or upload (camera): needs a card detector; not started.
