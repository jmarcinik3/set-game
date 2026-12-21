import { useEffect, useState } from 'react';
import { Icon, SharedDefs } from './components/CardSvg.tsx';
import { ControlsPanel, KeyboardIcon, TourIcon } from './components/ControlsPanel.tsx';
import Solver from './components/Solver.tsx';
import { Tour, type TourStep } from './components/Tour.tsx';

// localStorage can throw (private mode, blocked storage): treat that as "not seen" / "not saved".
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
};

const TOUR: TourStep[] = [
  { target: 'photo', title: 'Read a photo', text: 'Take or upload a photo of your table. Tap an outline to check or fix a card; dotted ones are unsure.' },
  { target: 'picker', title: 'Card picker', text: 'Tap each card you see on the table. Tap it again to remove it.' },
  { target: 'tray', title: 'Your cards', text: 'Every card you picked, or found in the photo. Tap one to remove it.' },
  { target: 'sets', title: 'The answer', text: 'How many sets your cards hold. The Sets list hides each card as a ?: tap one to reveal it.' },
];

const CONTROLS: [string, string][] = [
  ['Tap a card', 'Adds or removes it. With a mouse, drag across cards to pick many.'],
  ['Photo', 'Tap an outline to check a card, or a missed card to add it. Dashed outlines are not in your cards. Shoot from above, in even light. Photos stay on this device.'],
  ['Search', 'red|green: red or green. -oval: not oval. same:color or diff:shape: compared with your cards.'],
  ['Sets', 'Tap a ? to reveal a card; the eye shows all. Hover a set to light its cards on the photo.'],
  ['Ctrl+Z, Ctrl+Y', 'Undo, redo (Ctrl+Shift+Z also redoes).'],
  ['Aa', 'Letters on cards (R, G, P), for color blindness.'],
];

export default function App() {
  const [letters, setLetters] = useState(() => read('set-letters') === '1');
  const [showControls, setShowControls] = useState(false);
  const [tour, setTour] = useState(() => !read('set-tour-seen'));
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const t = read('set-theme');
    return t === 'light' || t === 'dark' ? t : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });
  // Show the example photo while the tour runs. Child effects run first, so PhotoPicker is already listening.
  useEffect(() => {
    if (tour) dispatchEvent(new Event('set-example'));
  }, [tour]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#efeadb' : '#1b1824'); // phone browser bar
    // the favicon follows the page's theme, not only the system's: keep or drop its dark-mode rule
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    let live = true; // the theme changed while the file loaded: that stale icon must not win
    fetch('./favicon.svg')
      .then((r) => r.text())
      .then((svg) => {
        const forced = svg.replace(/@media \(prefers-color-scheme:dark\)\{(\.tile\{[^}]*\})\}/, theme === 'dark' ? '$1' : '');
        if (live && icon && forced !== svg) icon.href = `data:image/svg+xml,${encodeURIComponent(forced)}`;
      })
      .catch(() => {}); // offline: the system-themed icon stays
    return () => {
      live = false;
    };
  }, [theme]);
  const next = theme === 'dark' ? 'light' : 'dark';

  return (
    <>
      <header className="app-bar">
        <h1>SET Solver</h1>
        <div className="palette app-tools">
          <button
            type="button"
            aria-label="Color letters"
            aria-pressed={letters}
            title="Show R, G or P on each card, for color blindness"
            onClick={() => {
              write('set-letters', letters ? '0' : '1');
              setLetters(!letters);
            }}
          >
            Aa
          </button>
          <button type="button" data-help aria-label="Controls" title="Controls" aria-expanded={showControls} aria-controls={showControls ? 'controls-panel' : undefined} onClick={() => setShowControls(!showControls)}>
            <KeyboardIcon />
          </button>
          <button type="button" aria-label="Take the tour" title="Take the tour" onClick={() => { setShowControls(false); setTour(true); }}>
            <TourIcon />
          </button>
          <button
            type="button"
            aria-label={`Switch to ${next} mode`}
            title={`Switch to ${next} mode`}
            onClick={() => {
              write('set-theme', next);
              setTheme(next);
            }}
          >
            {/* icon of the mode a click switches to: moon in light mode, sun in dark mode */}
            <Icon name={next === 'dark' ? 'moon' : 'sun'} className="theme-icon" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          </button>
        </div>
      </header>
      <SharedDefs />
      <main>
        <Solver letters={letters} />
      </main>
      {showControls && (
        <ControlsPanel items={CONTROLS} onClose={() => setShowControls(false)} />
      )}
      {tour && (
        <Tour
          steps={TOUR}
          onClose={() => {
            write('set-tour-seen', '1');
            setTour(false); // the example photo stays: the user can keep checking it
          }}
        />
      )}
    </>
  );
}
