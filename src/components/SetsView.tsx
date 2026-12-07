import { useState } from 'react';
import { DECK, describe } from '../logic/set.ts';
import { SetCard } from './CardSvg.tsx';

// Prototype: the list of sets starts hidden as rows of ? ? ?. Tap a card to reveal it, the bulb reveals the next
// hidden card, the eye shows or hides all.
const ICON = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const Eye = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" {...ICON}>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
    {!open && <path d="M4 4l16 16" />}
  </svg>
);
const Bulb = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" {...ICON}>
    <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" />
  </svg>
);

// A bitmask per set of the cards shown (bit k = card k; FULL = all 3).
const FULL = 7;
const has = (m: number, k: number) => ((m >> k) & 1) === 1;
const nextBit = (m: number) => [1, 2, 4].find((b) => !(m & b)) ?? 0; // first hidden card

// The parent remounts this per card set.
export function SetsView({
  sets,
  ids,
  letters,
  onHover,
}: {
  sets: readonly (readonly number[])[];
  ids: number[];
  letters: boolean;
  onHover: (cards: readonly number[] | null) => void; // the shown cards of a set, to light on the photo
}) {
  const [rev, setRev] = useState<number[]>(() => sets.map(() => 0));
  const all = rev.every((r) => r === FULL);
  if (!sets.length) return null;

  const hint = () => {
    const k = rev.findIndex((r) => r < FULL);
    if (k >= 0) setRev(rev.map((r, i) => (i === k ? r | nextBit(r) : r)));
  };
  const reveal = (n: number, bit: number) => setRev(rev.map((r, i) => (i === n ? r | bit : r)));
  const hintLabel = () => {
    const k = rev.findIndex((r) => r < FULL);
    return rev[k] === 0 ? (k === 0 ? 'one card' : 'next set') : 'next card';
  };
  const name = (s: readonly number[], m: number) => {
    const shown = s.filter((_, k) => has(m, k)).map((i) => describe(DECK[ids[i]]));
    return m === FULL ? shown.join(', ') : m ? `Hint: ${shown.join(', ')}` : 'Hidden set';
  };

  const tools = (
    <div className="sets-tools">
      <button type="button" className="icon-toggle" aria-label={all ? 'All sets shown' : `Reveal the next card (${hintLabel()})`} title={all ? 'All sets shown' : 'Reveal the next hidden card'} disabled={all} onClick={hint}>
        <Bulb />
      </button>
      <button type="button" className="icon-toggle" aria-pressed={all} aria-label={all ? 'Hide sets' : 'Show all sets'} title={all ? 'Hide sets' : 'Show all sets'} onClick={() => setRev(sets.map(() => (all ? 0 : FULL)))}>
        <Eye open={all} />
      </button>
    </div>
  );
  // each hidden card is its own button; a row lights the photo once fully shown
  const list = (
    <ol
      className="sets"
      // hover: the row nearest the pointer, so moving across the gaps between rows does not flicker
      onMouseMove={(e) => {
        const rows = [...e.currentTarget.children];
        const dist = (el: Element) => { const r = el.getBoundingClientRect(); return Math.max(0, r.top - e.clientY, e.clientY - r.bottom); };
        const n = rows.reduce((b, el, i) => (dist(el) < dist(rows[b]) ? i : b), 0);
        const s = sets[n];
        onHover(s && rev[n] ? s.filter((_, k) => has(rev[n], k)) : null);
      }}
      onMouseLeave={() => onHover(null)}
    >
      {sets.map((s, n) => (
        <li key={s.join()}>
          <div
            className="set-row"
            role="group"
            aria-label={name(s, rev[n])}
            tabIndex={rev[n] ? 0 : undefined}
            onFocus={() => rev[n] && onHover(s.filter((_, k) => has(rev[n], k)))}
            onBlur={() => onHover(null)}
          >
            {s.map((i, k) =>
              has(rev[n], k) ? (
                <SetCard key={i} card={DECK[ids[i]]} letters={letters} small />
              ) : (
                <button key={i} type="button" className="card-q" aria-label={`Reveal card ${k + 1}`} title="Tap to reveal this card" onClick={() => reveal(n, 1 << k)}>
                  ?
                </button>
              ),
            )}
          </div>
        </li>
      ))}
    </ol>
  );

  return (
    <div data-tour="sets">
      <div className="sets-head gap">
        <h2>Sets ({sets.length})</h2>
        {tools}
      </div>
      {list}
    </div>
  );
}
