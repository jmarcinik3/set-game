import { useEffect, useState } from 'react';
import { SharedDefs } from './components/CardSvg.tsx';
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
  { target: 'photo', title: 'Read a photo', text: 'Upload or take a photo of your table; it is read on this device. The tour loads an example photo: tap an outline to check or fix a card.' },
  { target: 'picker', title: 'Pick your cards', text: 'Or open Pick cards by hand and tap every card you can see on your table. Tap again to remove it.' },
  { target: 'status', title: 'Result', text: 'Shows at once whether a set exists among your cards, and how many.' },
  { target: 'tray', title: 'Your cards', text: 'The cards you picked. Tap one to remove it.' },
  { target: 'letters', title: 'Colour-blind mode', text: 'Adds an R, G or P letter to each card for its colour.' },
];

const CONTROLS: [string, string][] = [
  ['Tap a card', 'Add or remove it from your cards.'],
  ['Hover / focus a set', 'Highlights its three cards among the ones you picked.'],
  ['Tab / Enter', 'Move between cards; Enter or Space picks one.'],
  ['Tap a missed card in the photo', 'Finds that card, reads it and adds it to your cards.'],
  ['Clear all', 'Remove every picked card.'],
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
  }, [theme]);
  const next = theme === 'dark' ? 'light' : 'dark';

  return (
    <>
      <header className="app-bar">
        <h1>SET Solver</h1>
        <div className="palette app-tools">
          <button
            type="button"
            data-tour="letters"
            aria-pressed={letters}
            title="Show a colour letter on each card"
            onClick={() => {
              write('set-letters', letters ? '0' : '1');
              setLetters(!letters);
            }}
          >
            Aa
          </button>
          <button type="button" aria-label="Controls" aria-pressed={showControls} onClick={() => setShowControls(!showControls)}>
            <KeyboardIcon />
          </button>
          <button type="button" aria-label="Tour" onClick={() => setTour(true)}>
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
            <svg className="theme-icon" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {next === 'dark' ? (
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
              ) : (
                <>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                </>
              )}
            </svg>
          </button>
        </div>
      </header>
      <SharedDefs />
      <main>
        <Solver letters={letters} />
      </main>
      {showControls && <ControlsPanel items={CONTROLS} onClose={() => setShowControls(false)} />}
      {tour && (
        <Tour
          steps={TOUR}
          onClose={() => {
            write('set-tour-seen', '1');
            setTour(false);
          }}
        />
      )}
    </>
  );
}
