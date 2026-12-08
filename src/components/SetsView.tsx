import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DECK, describe } from '../logic/set.ts';
import { Icon, SetCard } from './CardSvg.tsx';

// The list of sets starts hidden as rows of ? ? ?. Tap a card to reveal it; the eye shows or hides all.

// A bitmask per set of the cards shown (bit k = card k; FULL = all 3).
const FULL = 7;
const has = (m: number, k: number) => ((m >> k) & 1) === 1;

// The parent remounts this when the sets change (a pick that adds no set keeps what you revealed).
export function SetsView({
  sets,
  ids,
  letters,
  onHover,
  onShow,
  extra,
}: {
  sets: readonly (readonly number[])[];
  ids: number[];
  letters: boolean;
  onHover: (cards: readonly number[] | null) => void; // the shown cards of a set, to light on the photo
  onShow?: (cards: readonly number[]) => void; // phones: light the set on the photo and in Your cards, and switch to them
  extra?: ReactNode; // more buttons in the header
}) {
  const [rev, setRev] = useState<number[]>(() => sets.map(() => 0));
  const hovered = useRef<number | null>(null); // the row under the pointer: report changes only
  const hoverRef = useRef(onHover);
  hoverRef.current = onHover;
  useEffect(() => () => hoverRef.current(null), []); // remounted for new sets: drop the old highlight
  const show = (r: number[]) => {
    const n = hovered.current; // the row under the pointer lights its newly revealed cards at once
    if (n !== null) onHover(r[n] ? sets[n].filter((_, k) => has(r[n], k)) : null);
    setRev(r);
  };
  const all = rev.every((r) => r === FULL);
  if (!sets.length) return null;

  const reveal = (n: number, bit: number) => show(rev.map((r, i) => (i === n ? r | bit : r)));
  const name = (s: readonly number[], m: number) => {
    const shown = s.filter((_, k) => has(m, k)).map((i) => describe(DECK[ids[i]]));
    return m === FULL ? shown.join(', ') : m ? `Hint: ${shown.join(', ')}` : 'Hidden set';
  };

  const tools = (
    <div className="sets-tools">
      {extra}
      <button type="button" className="icon-toggle" aria-pressed={all} aria-label="Show all sets" title="Show all sets" onClick={() => show(sets.map(() => (all ? 0 : FULL)))}>
        <Icon name={all ? 'eye' : 'eye-off'} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      </button>
    </div>
  );
  // each hidden card is its own button; a row lights the photo once fully shown
  const list = (
    <ol
      className="sets"
      // hover: the row nearest the pointer, so moving across the gaps between rows does not flicker
      onMouseMove={(e) => {
        // the row under the pointer; in a gap between rows the last one stays lit (no layout reads: 1080 rows with 81 cards)
        const li = (e.target as Element).closest('li');
        if (!li) return;
        const n = [...e.currentTarget.children].indexOf(li);
        if (n === hovered.current) return;
        hovered.current = n;
        const s = sets[n];
        onHover(s && rev[n] ? s.filter((_, k) => has(rev[n], k)) : null);
      }}
      onMouseLeave={() => {
        hovered.current = null;
        onHover(null);
      }}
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
                <button key={i} type="button" className="card-q" aria-label={`Reveal card ${k + 1} of ${s.length}`} title="Tap to reveal this card" onClick={(e) => {
                  // the button goes away: keep focus in the row (next hidden card, else the row itself)
                  const row = e.currentTarget.closest<HTMLElement>('.set-row');
                  reveal(n, 1 << k);
                  setTimeout(() => (row?.querySelector<HTMLElement>('.card-q') ?? row)?.focus());
                }}>
                  ?
                </button>
              ),
            )}
            {onShow && (
              // a preview shows the whole set: reveal it here too
              <button type="button" className="icon-toggle show-in-photo" aria-label="Show in your cards" title="Show in your cards" onClick={() => { reveal(n, FULL); onShow(s); }}>
                <Icon name="camera" />
              </button>
            )}
          </div>
        </li>
      ))}
    </ol>
  );

  return (
    <div data-tour="sets">
      <div className="sets-head">
        <h2>Sets ({sets.length})</h2>
        {tools}
      </div>
      {list}
    </div>
  );
}
