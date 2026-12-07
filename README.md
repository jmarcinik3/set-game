# SET Solver

Client-only solver for the card game SET: pick the cards on your table and see every set among them, for example to check a game in progress. It is not a way to play SET.
Vite + React + TypeScript, no backend.

**Live site:** https://jmarcinik3.github.io/set-game/

## Features

**Photo**
- Upload an image, take a photo (phone camera or webcam), or paste an image anywhere. The cards in it are detected and picked for you.
- Outlines are coloured by confidence (High / Medium / Low). Hover an outline to see the card and the confidence of each attribute.
- Click an outline to correct a card: a straightened crop with colour, number, shape and shading buttons. Previous / next step through the unchecked cards.
- Tap a card the detector missed to find it and add it.
- Dashed outlines mark cards in the photo that are not in your cards.

**Pick cards by hand**
- An 81-card grid with icon headers. Drag across cards to pick or unpick many at once.
- Filter by colour, number, shape and shading, or type a query: `red|green` (or), `-oval` (not), `same:` / `diff:` (compared to the picked cards).

**Sets**
- Sets are hidden as ? cards: tap one to reveal it, the bulb reveals the next, the eye shows all.
- Hover a set to highlight its cards in the photo.

Also: undo / redo (Ctrl+Z, Ctrl+Y), a colour-blind letters mode (Aa), light and dark themes, a guided tour and a keyboard-shortcuts panel.

## Development

```
npm install
npm run dev     # http://localhost:5173
npm test
npm run build   # static site in dist/ (relative paths, ready for GitHub Pages)
```

Every push to `main` runs the tests (except the slow photo suite), then builds and deploys the site to GitHub Pages (`.github/workflows/deploy.yml`).

Layout: `src/logic/` (set rules, filter queries, photo detection pipeline, tests), `src/components/` (React views and card renderer), `src/assets/` (static SVG art, injected once as `<symbol>`s).

Photo detection is tuned on synthetic photos (`src/logic/fixtures/scene.ts`) and may misread real photos; every detected card stays editable.
