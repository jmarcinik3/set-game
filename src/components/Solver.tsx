import { useState } from 'react';
import { DECK, describe, findSets } from '../logic/set.ts';
import { SetCard } from './CardSvg.tsx';

// Pick the cards you can see; the solver lists every set among them.
export default function Solver({ letters }: { letters: boolean }) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set()); // deck ids
  const [hover, setHover] = useState<number | null>(null); // index into `sets`

  const ids = [...picked].sort((a, b) => a - b);
  const sets = findSets(ids.map((id) => DECK[id]));
  const lit: number[] = hover !== null && sets[hover] ? sets[hover].map((i) => ids[i]) : [];

  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
    setHover(null);
  };

  const status =
    ids.length < 3 ? (
      <span>Pick at least 3 cards.</span>
    ) : sets.length ? (
      <span className="ok">
        {sets.length} {sets.length === 1 ? 'set' : 'sets'} found
      </span>
    ) : (
      <span className="error">No set among these {ids.length} cards</span>
    );

  return (
    <div className="solver">
      <section data-tour="picker">
        <h2>All 81 cards</h2>
        <div className="picker" role="group" aria-label="All cards">
          {DECK.map((card, id) => (
            <button
              key={id}
              type="button"
              className={`pick${picked.has(id) ? ' sel' : ''}${lit.includes(id) ? ' hl' : ''}`}
              aria-pressed={picked.has(id)}
              title={describe(card)}
              onClick={() => toggle(id)}
            >
              <SetCard card={card} letters={letters} />
            </button>
          ))}
        </div>
      </section>

      <aside className="panel" aria-label="Your cards">
        <h2 data-tour="status">Result</h2>
        <p className="status" role="status">
          {status}
        </p>
        <div className="palette">
          <button type="button" onClick={() => setPicked(new Set())} disabled={!ids.length} data-tour="clear">
            Clear all
          </button>
        </div>

        <h2 className="gap">Your cards ({ids.length})</h2>
        <div className="tray" data-tour="tray">
          {ids.length ? (
            ids.map((id) => (
              <button
                key={id}
                type="button"
                className={`pick${lit.includes(id) ? ' hl' : ''}`}
                aria-label={`Remove ${describe(DECK[id])}`}
                title="Click to remove"
                onClick={() => toggle(id)}
              >
                <SetCard card={DECK[id]} letters={letters} />
              </button>
            ))
          ) : (
            <p className="hint">Tap cards on the left to add them.</p>
          )}
        </div>

        {sets.length > 0 && (
          <div data-tour="sets">
            <h2 className="gap">Sets</h2>
            <ol className="sets">
              {sets.map((s, n) => (
                <li key={s.join()}>
                  <button
                    type="button"
                    aria-label={s.map((i) => describe(DECK[ids[i]])).join(', ')}
                    onMouseEnter={() => setHover(n)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(n)}
                    onBlur={() => setHover(null)}
                  >
                    {s.map((i) => (
                      <SetCard key={i} card={DECK[ids[i]]} letters={letters} />
                    ))}
                  </button>
                </li>
              ))}
            </ol>
          </div>
        )}
      </aside>
    </div>
  );
}
