import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { matches, parse, serialize } from '../logic/filter.ts';
import { ATTRS, cardId, DECK, describe, findSets, VALUES, type Card } from '../logic/set.ts';
import { SetCard } from './CardSvg.tsx';
import PhotoPicker, { type Shot } from './PhotoPicker.tsx';
import { FilterRows, MergedIcon } from './Selection.tsx';
import { SetsView } from './SetsView.tsx';

// Picker order: shape, number (rows), colour, shading (columns). The filter rows list colour, number, shape,
// shading: roughly the order the attributes are noticed.
const ORDER = [1, 0, 3, 2];
const FILTER_ORDER = [3, 0, 1, 2];
const ALL3 = [0, 1, 2];
const sortKey = (id: number) => ORDER.reduce((k, a) => k * 3 + DECK[id][a], 0);
const FLIP_TIP = 'Transposed: rows and columns are swapped so the grid is wider than it is tall';
const narrowQuery = '(max-width: 600px)';

// Pick the cards you can see; the solver lists every set among them.
export default function Solver({ letters }: { letters: boolean }) {
  const [picked, setPickedRaw] = useState<ReadonlySet<number>>(new Set()); // deck ids
  const [shot, setShot] = useState<Shot | null>(null); // the photo panel; undo steps carry it with the picks
  type Snap = { picked: ReadonlySet<number>; shot: Shot | null };
  const [past, setPast] = useState<Snap[]>([]);
  const [future, setFuture] = useState<Snap[]>([]);
  const [hover, setHover] = useState<readonly number[] | null>(null); // the shown cards of the hovered set (indices into `ids`)
  const [query, setQuery] = useState('');
  // Small widths: three cards per row, rows split by the first three attributes.
  const [narrow, setNarrow] = useState(() => matchMedia(narrowQuery).matches);
  useEffect(() => {
    const m = matchMedia(narrowQuery);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);

  const ids = [...picked].sort((a, b) => a - b);
  const sets = findSets(ids.map((id) => DECK[id]));
  const lit: number[] = hover ? hover.map((i) => ids[i]) : [];

  // Every change to the picks goes through here so undo can step back.
  const commit = (next: ReadonlySet<number>, from: ReadonlySet<number> = picked, nextShot: Shot | null = shot) => {
    setPast((p) => [...p.slice(-99), { picked: from, shot }]);
    setFuture([]);
    setPickedRaw(next);
    setShot(nextShot);
    setHover(null);
  };
  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    commit(next);
  };
  const undo = () => {
    if (!past.length) return;
    setFuture((f) => [{ picked, shot }, ...f]);
    setPickedRaw(past[past.length - 1].picked);
    setShot(past[past.length - 1].shot);
    setPast(past.slice(0, -1));
    setHover(null);
  };
  const redo = () => {
    if (!future.length) return;
    setPast((p) => [...p, { picked, shot }]);
    setPickedRaw(future[0].picked);
    setShot(future[0].shot);
    setFuture(future.slice(1));
    setHover(null);
  };
  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Y or Shift+Z redo; not while typing in the search box.
  const undoRef = useRef({ undo, redo });
  undoRef.current = { undo, redo };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target instanceof Element && e.target.closest('input, textarea, select'))) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undoRef.current.undo();
      }
      if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        undoRef.current.redo();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  // Drag to select (mouse only; touch and pen tap, so the grid still scrolls on phones): the first card sets the
  // direction (pick or unpick), every card crossed follows it. While dragging the grid keeps the cards hidden at the
  // start, so cards do not shift under the pointer.
  const tapped = useRef(false);
  const paint = useRef<{ to: boolean; set: Set<number>; start: ReadonlySet<number> } | null>(null);
  const [frozen, setFrozen] = useState<ReadonlySet<number> | null>(null);
  const hidden = frozen ?? picked;
  const cardUnder = (e: PointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-id]');
    return el ? Number(el.dataset.id) : null;
  };
  const paintAt = (id: number | null) => {
    const p = paint.current;
    if (!p || id === null || p.set.has(id) === p.to) return;
    if (p.to) p.set.add(id);
    else p.set.delete(id);
    setPickedRaw(new Set(p.set));
  };
  const endPaint = () => {
    const p = paint.current;
    paint.current = null;
    setFrozen(null);
    if (p) commit(new Set(p.set), p.start);
  };
  const paintHandlers = {
    onPointerDown: (e: PointerEvent) => {
      tapped.current = e.pointerType !== 'mouse';
      const id = cardUnder(e);
      if (tapped.current || id === null || e.button !== 0) return;
      paint.current = { to: !picked.has(id), set: new Set(picked), start: picked };
      setFrozen(picked);
      paintAt(id);
    },
    onPointerMove: (e: PointerEvent) => paintAt(cardUnder(e)),
    onPointerUp: endPaint,
    onPointerLeave: endPaint,
    onPointerCancel: endPaint,
  };

  // Search and filter rows share one source: the query text is parsed into the rows (see logic/filter.ts).
  const parsed = parse(query);
  const pickCards = ids.map((id) => DECK[id]);
  const matching = query.trim() ? DECK.filter((c) => matches(c, parsed, false, pickCards)) : [];
  const words = parsed.loose.filter((l) => !l.neg).flatMap((l) => l.alts);
  const matched = ATTRS.map((attr) => VALUES[attr].map((n) => words.find((w) => n.startsWith(w)) ?? null));
  // A typed word that starts values of more than one attribute, e.g. "o" = oval, open or one.
  const hints = words
    .map((w) => [w, ATTRS.flatMap((attr) => VALUES[attr].filter((n) => n.startsWith(w)))] as const)
    .filter(([, names]) => names.length > 1)
    .map(([w, names]) => `"${w}" matches ${names.join(' or ')}`);
  const implied = ATTRS.map((_, a) => (matching.length && matching.every((c) => c[a] === matching[0][a]) ? matching[0][a] : null));
  const shown = DECK.map((_, id) => id)
    .filter((id) => matches(DECK[id], parsed, false, pickCards)) // grid layout; picked cards show as empty slots
    .sort((a, b) => sortKey(a) - sortKey(b));

  const among = <small>among {ids.length} cards</small>;
  const status =
    ids.length < 3 ? (
      <small>Pick at least 3 cards</small>
    ) : sets.length ? (
      <>
        <span className="ok">{`${sets.length} ${sets.length === 1 ? 'set' : 'sets'}`}</span> {among}
      </>
    ) : (
      <>
        <span className="error">No set</span> {among}
      </>
    );

  const cardBtn = (id: number, brk = false) => (
    <button
      key={id}
      style={brk ? { gridColumnStart: 2 } : undefined}
      type="button"
      data-id={id}
      className={`pick${picked.has(id) ? ' sel' : ''}${lit.includes(id) ? ' hl' : ''}`}
      aria-pressed={picked.has(id)}
      title={describe(DECK[id])}
      onClick={(e) => {
        if (e.detail === 0 || tapped.current) toggle(id); // keyboard or tap; mouse clicks are handled by dragging
      }}
    >
      <SetCard card={DECK[id]} letters={letters} />
    </button>
  );

  // Grid corner; when the grid is transposed it shows a swap-axes icon with a tooltip.
  const corner = (flip: boolean) => (
    <span key="corner" className={`corner sticky${flip ? ' flip' : ''}`} {...(flip ? { role: 'img', tabIndex: 0, 'aria-label': FLIP_TIP, 'data-tip': FLIP_TIP } : {})}>
      {flip && (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
          <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 12 V6 a2 2 0 0 1 2-2 H12" />
            <path d="M10 2 L12 4 L10 6 M2 10 L4 12 L6 10" />
          </g>
        </svg>
      )}
    </span>
  );
  // Grid with icon headers: rows by `rowAttrs`, columns by `colAttrs`, `fixed` pins single-value attributes.
  const headGrid = (rowAttrs: number[], colAttrs: number[], fixed: [number, number][], label: string, present: number[][] = [ALL3, ALL3, ALL3, ALL3], flip = false) => {
    // index k -> values, mixed radix over each attribute's present values (last attribute fastest)
    const split = (attrs: number[], k: number) => {
      const out: number[] = [];
      for (let i = attrs.length - 1; i >= 0; i--) {
        const vs = present[attrs[i]];
        out[i] = vs[k % vs.length];
        k = Math.floor(k / vs.length);
      }
      return out;
    };
    const count = (attrs: number[]) => attrs.reduce((n, a) => n * present[a].length, 1);
    const names = (attrs: number[], vals: number[]) => attrs.map((a, i) => VALUES[ATTRS[a]][vals[i]]).join(' ');
    const idAt = (r: number, j: number) => {
      const c = [0, 0, 0, 0];
      split(rowAttrs, r).forEach((v, i) => (c[rowAttrs[i]] = v));
      split(colAttrs, j).forEach((v, i) => (c[colAttrs[i]] = v));
      fixed.forEach(([a, v]) => (c[a] = v));
      return cardId(c as unknown as Card);
    };
    // Only rows and columns that still hold a shown card stay; the column tracks keep their size.
    const allCols = Array.from({ length: count(colAttrs) }, (_, j) => j);
    const rowsLeft = Array.from({ length: count(rowAttrs) }, (_, r) => r).filter((r) => allCols.some((j) => shown.includes(idAt(r, j))));
    const colsLeft = allCols.filter((j) => rowsLeft.some((r) => shown.includes(idAt(r, j))));
    if (!rowsLeft.length) return <p className="hint">No card matches.</p>;
    // headers only when they tell apart more than one row and more than one column
    const grid2 = rowsLeft.length > 1 && colsLeft.length > 1;
    const showRows = rowAttrs.length > 0 && grid2;
    return (
      <div className="picker grid9 paint" style={{ gridTemplateColumns: `48px repeat(${narrow ? 3 : 9}, minmax(0, 1fr))` }} role="group" aria-label={label} {...paintHandlers}>
        {(grid2 || (flip && showRows)) && corner(flip)}
        {grid2 &&
          colsLeft.map((j) => (
            <span key={`c${j}`} role="img" className="head col sticky" aria-label={names(colAttrs, split(colAttrs, j))}>
              <MergedIcon attrs={colAttrs} vals={split(colAttrs, j)} />
            </span>
          ))}
        {rowsLeft.map((r) => {
          // row icons also show the pinned values (e.g. only squiggle): every card in the row has them
          const ra = [...rowAttrs, ...fixed.map(([f]) => f)], rv = [...split(rowAttrs, r), ...fixed.map(([, v]) => v)];
          return [
            showRows && (
              <span key={`r${r}`} role="img" className="head row" style={{ gridColumnStart: 1 }} aria-label={names(ra, rv)}>
                <MergedIcon attrs={ra} vals={rv} />
              </span>
            ),
            ...colsLeft.map((j, k) => {
              const id = idAt(r, j);
              const brk = !showRows && k === 0; // no row header: start each row in the first card column
              return shown.includes(id) && !hidden.has(id) ? cardBtn(id, brk) : <span key={id} className="slot" style={brk ? { gridColumnStart: 2 } : undefined} />;
            }),
          ];
        })}
      </div>
    );
  };
  const picker = () => {
    const filtered = shown.length > 0 && shown.length < DECK.length;
    if (!filtered) return headGrid(ORDER.slice(0, narrow ? 3 : 2), ORDER.slice(narrow ? 3 : 2), [], 'All cards');
    const present = ATTRS.map((_, a) => ALL3.filter((v) => shown.some((id) => DECK[id][a] === v)));
    // not a full product of the present values (OR across attributes in the search): packed cards, no headers
    if (shown.length !== present.reduce((m, p) => m * p.length, 1))
      return (
        <div className="picker paint" style={{ gridTemplateColumns: `repeat(${narrow ? 3 : 9}, minmax(0, 1fr))` }} role="group" aria-label="Matching cards" {...paintHandlers}>
          {shown.filter((id) => !hidden.has(id)).map((id) => cardBtn(id))}
        </div>
      );
    // each attribute keeps only its present values; columns = the longest tail of the order fitting in `lim`
    const lim = narrow ? 3 : 9;
    const n = (as: number[]) => as.reduce((m, x) => m * present[x].length, 1);
    const free = ORDER.filter((a) => present[a].length > 1);
    let k = free.length;
    while (k > 0 && n(free.slice(k - 1)) <= lim) k--;
    let [rowA, colA] = [free.slice(0, k), free.slice(k)];
    const flip = n(rowA) > n(colA) && n(rowA) <= lim; // transpose: wide, not tall
    if (flip) [rowA, colA] = [colA, rowA];
    return headGrid(rowA, colA, ORDER.filter((a) => present[a].length === 1).map((a) => [a, present[a][0]]), 'Matching cards', present, flip);
  };

  // the manual picker starts open on wide screens, folded on phones (the photo comes first there)
  const [handOpen, setHandOpen] = useState(() => typeof matchMedia === 'undefined' || matchMedia('(min-width: 900px)').matches);
  return (
    <div className="solver">
      <section className="box a-photo" aria-label="Photo">
        <PhotoPicker
          shot={shot}
          onCards={(found, s) => commit(new Set(found), picked, s)}
          onShot={(s) => commit(picked, picked, s)}
          onFix={(from, to, s) => {
            const next = new Set(picked);
            if (from !== null) next.delete(from);
            next.add(to);
            commit(next, picked, s);
          }}
          lit={lit}
          count={ids.length}
          picked={picked}
          tools={
            <div className="iconbar" role="toolbar" aria-label="Edit your cards">
              <button type="button" onClick={undo} disabled={!past.length} aria-label="Undo" title="Undo (Ctrl+Z)" aria-keyshortcuts="Control+Z">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2" /></svg>
              </button>
              <button type="button" onClick={redo} disabled={!future.length} aria-label="Redo" title="Redo (Ctrl+Y)" aria-keyshortcuts="Control+Y">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 7 5 5-5 5m5-5H9a5 5 0 0 0 0 10h2" /></svg>
              </button>
              <button type="button" onClick={() => commit(new Set(), picked, null)} disabled={!ids.length && !shot} aria-label="Clear all" title="Clear all" data-tour="clear">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
              </button>
            </div>
          }
          onAdd={(id) => commit(new Set([...picked, id]), picked, shot)}
          tray={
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
                    <SetCard card={DECK[id]} letters={letters} small />
                  </button>
                ))
              ) : (
                <p className="hint">Add a photo, or pick cards by hand below.</p>
              )}
            </div>
          }
        />
      </section>

      <section className="box a-head" aria-label="Result">
        <div className="panel-head">
          <h2 className="status" role="status" data-tour="status">
            {status}
          </h2>
        </div>

      </section>
      {sets.length > 0 && (
        <section className="box a-sets" aria-label="Sets">
          <SetsView key={ids.join()} sets={sets} ids={ids} letters={letters} onHover={setHover} />
        </section>
      )}

      <details className="box a-hand by-hand" data-tour="picker" open={handOpen} onToggle={(e) => setHandOpen(e.currentTarget.open)}>
        <summary>
          <h2>Pick cards by hand</h2>
        </summary>
        <div className="tool filter-tool">
          <div className="filter-head">
            <h3>Filter</h3>
            <button type="button" className="clear-filters" disabled={!query.trim()} onClick={() => setQuery('')}>
              Clear filters
            </button>
          </div>
          <FilterRows order={FILTER_ORDER} rows={parsed.rows} implied={implied} matched={matched} onChange={(rows) => setQuery(serialize({ ...parsed, rows }))} />
          <div className="search-row">
            <label className="search">
              Search <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="purple oval" />
            </label>
            {hints.length > 0 && <p className="filter-hint">{hints.join(' · ')}</p>}
          </div>
        </div>
        {picker()}
      </details>

    </div>
  );
}
