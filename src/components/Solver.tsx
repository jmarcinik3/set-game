import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ATTR_NAMES, matches, parse, update } from '../logic/filter.ts';
import { decodeCards, encodeCards } from '../logic/link.ts';
import { ATTRS, cardId, DECK, describe, findSets, VALUES, type Card } from '../logic/set.ts';
import { Icon, SetCard } from './CardSvg.tsx';
import PhotoPicker, { type Shot } from './PhotoPicker.tsx';
import { FilterRows, MergedIcon } from './Selection.tsx';
import { SetsView } from './SetsView.tsx';

// Phone tabs (below 900 px) and the sections each shows
type Tab = 'add' | 'mine' | 'sets';
const TABS: { id: Tab; label: string; areas: string[] }[] = [
  { id: 'add', label: 'Add', areas: ['input', 'photo', 'hand'] },
  { id: 'mine', label: 'Cards', areas: ['mine'] },
  { id: 'sets', label: 'Sets', areas: ['sets'] },
];

// Picker order: shape, number (rows), colour, shading (columns). The filter rows list colour, number, shape,
// shading: roughly the order the attributes are noticed.
const ORDER = [1, 0, 3, 2];
const FILTER_ORDER = [3, 0, 1, 2];
const ALL3 = [0, 1, 2];
const sortKey = (id: number) => ORDER.reduce((k, a) => k * 3 + DECK[id][a], 0);
const narrowQuery = '(max-width: 600px)';
const GridCard = memo(SetCard); // 81 of them: skip re-rendering on hover and drag steps
// The picked cards survive a reload (phones drop background tabs); the photo does not.
const TABLE_KEY = 'set-table';
const validIds = (ids: unknown): ReadonlySet<number> =>
  new Set(Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id) && id >= 0 && id < DECK.length) : []);
const loadStored = (): ReadonlySet<number> => {
  try {
    return validIds(JSON.parse(localStorage.getItem(TABLE_KEY) ?? '[]'));
  } catch {
    return new Set();
  }
};
// A shared link (#c=<code>, logic/link.ts) wins over the stored table. Read once at load, then dropped from the address bar.
// Until you change it, it lives in this tab's sessionStorage: a reload keeps it, other tabs keep their own table.
const SHARED = (() => {
  const m = /^#c=([\w-]*)$/.exec(location.hash);
  const linked = m?.[1] ? decodeCards(m[1]) : null;
  let ids: ReadonlySet<number> | null = null;
  try {
    ids = linked ? validIds(linked) : sessionStorage.getItem(TABLE_KEY) ? validIds(JSON.parse(sessionStorage.getItem(TABLE_KEY)!)) : null;
    if (ids) sessionStorage.setItem(TABLE_KEY, JSON.stringify([...ids]));
  } catch {
    /* storage blocked: the link still loads once */
  }
  if (m?.[1]) history.replaceState(null, '', location.pathname + location.search); // an empty link keeps the stored table
  return ids;
})();
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// A button that goes away or turns disabled: focus what now sits in its place in the same group.
const refocus = (el: HTMLElement) => {
  const g = el.parentElement, k = g ? [...g.children].indexOf(el) : -1;
  setTimeout(() => {
    const a = document.activeElement as HTMLButtonElement | null;
    if (a && a !== document.body && !a.disabled) return;
    const now = g?.isConnected ? [...g.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)')] : [];
    now[Math.min(k, now.length - 1)]?.focus();
  });
};
const sameSet = (a: ReadonlySet<number>, b: ReadonlySet<number>) => a.size === b.size && [...a].every((x) => b.has(x));
// Undo steps share a photo's pixels until a new photo is read: keep at most this many photos in the history.
const MAX_SHOTS = 5;
type Snap = { picked: ReadonlySet<number>; shot: Shot | null };
const capped = (p: Snap[]) => {
  const seen = new Set<ImageData>();
  let i = p.length;
  for (; i > 0; i--) {
    const px = p[i - 1].shot?.pixels;
    if (px && !seen.has(px)) {
      if (seen.size === MAX_SHOTS) break;
      seen.add(px);
    }
  }
  return p.slice(i);
};
type Toast = { text: string; undo?: boolean };

// Pick the cards you can see; the solver lists every set among them.
export default function Solver({ letters }: { letters: boolean }) {
  const [picked, setPickedRaw] = useState<ReadonlySet<number>>(() => SHARED ?? loadStored()); // deck ids
  const [shot, setShot] = useState<Shot | null>(null); // the photo panel; undo steps carry it with the picks
  const [past, setPast] = useState<Snap[]>([]);
  const [future, setFuture] = useState<Snap[]>([]);
  const [hover, setHover] = useState<readonly number[] | null>(null); // the shown cards of the hovered set (indices into `ids`)
  const [pin, setPin] = useState<readonly number[] | null>(null); // "Show in photo" on phones: a set lit without hover
  const [toast, setToast] = useState<Toast | null>(null);
  const [epoch, setEpoch] = useState(0); // bumped by Clear all / undo / redo: a photo still being read is dropped
  const [hold, setHold] = useState(false); // pointer or focus on the toast: it stays
  useEffect(() => {
    if (!toast) setHold(false); // it went away under the pointer: no mouseleave comes
  }, [toast]);
  useEffect(() => {
    if (!toast || hold) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 6000 : 3500);
    return () => clearTimeout(t);
  }, [toast, hold]);
  const redoBtn = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  // Small widths: three cards per row, rows split by the first three attributes.
  const [narrow, setNarrow] = useState(() => matchMedia(narrowQuery).matches);
  useEffect(() => {
    const m = matchMedia(narrowQuery);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);

  const ids = useMemo(() => [...picked].sort((a, b) => a - b), [picked]);
  const sets = useMemo(() => findSets(ids.map((id) => DECK[id])), [ids]);
  const count = (t: (typeof TABS)[number]) => (t.id === 'sets' ? sets.length : t.id === 'mine' ? ids.length : 0); // nav badges
  const lit: number[] = (hover ?? pin ?? []).map((i) => ids[i]);

  // Every change to the picks goes through here so undo can step back.
  const dirty = useRef(!SHARED); // a shared link is saved only once you change it, so other tabs keep their table
  const commit = (next: ReadonlySet<number>, from: ReadonlySet<number> = picked, nextShot: Shot | null = shot) => {
    dirty.current = true;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search); // a copied link no longer matches
    setPast((p) => capped([...p.slice(-99), { picked: from, shot }]));
    setFuture([]);
    setPickedRaw(next);
    setShot(nextShot);
    setHover(null);
    setPin(null);
    setToast(null); // an Undo toast would now undo this change instead
  };
  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    commit(next);
  };
  const undo = () => {
    if (!past.length) return;
    setFuture((f) => [{ picked, shot }, ...f]);
    paint.current = null; setFrozen(null); // a drag still held: its end would put the undone picks back
    setEpoch((n) => n + 1);
    setPickedRaw(past[past.length - 1].picked);
    setShot(past[past.length - 1].shot);
    setPast(past.slice(0, -1));
    setHover(null);
    setPin(null);
    setToast(null);
  };
  const redo = () => {
    if (!future.length) return;
    setPast((p) => capped([...p, { picked, shot }]));
    paint.current = null; setFrozen(null); // a drag still held: its end would put the undone picks back
    setEpoch((n) => n + 1);
    setPickedRaw(future[0].picked);
    setShot(future[0].shot);
    setFuture(future.slice(1));
    setHover(null);
    setPin(null);
    setToast(null);
  };
  const clearCards = () => {
    commit(new Set(), picked, shot);
    setToast({ text: `Cleared ${ids.length} card${ids.length > 1 ? 's' : ''}.`, undo: true });
  };
  const clearPhoto = () => {
    commit(picked, picked, null);
    setEpoch((n) => n + 1); // a photo still being read is dropped too
    setToast({ text: 'Removed the photo.', undo: true });
  };
  // Another tab changed the table: follow it (as an undo step).
  const sync = (next: ReadonlySet<number>) => !paint.current && !sameSet(next, picked) && commit(next); // mid-drag: this tab's drag wins
  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Y or Shift+Z redo; not while typing in the search box.
  const undoRef = useRef({ undo, redo, sync });
  undoRef.current = { undo, redo, sync };
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === TABLE_KEY && dirty.current && undoRef.current.sync(loadStored()); // an unchanged shared link keeps its cards
    addEventListener('storage', onStorage);
    return () => removeEventListener('storage', onStorage);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target instanceof Element && e.target.closest('input, textarea, select')) || document.querySelector('[aria-modal="true"]')) return;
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
  useEffect(() => {
    if (frozen || !dirty.current) return; // mid-drag: saved once the drag ends
    try {
      sessionStorage.removeItem(TABLE_KEY); // a shared link, once changed, is your table
      localStorage.setItem(TABLE_KEY, JSON.stringify([...picked]));
    } catch {
      /* storage blocked: picks just are not kept */
    }
  }, [picked, frozen]);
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
  const hints: string[] = [];
  // Typing mistakes that would otherwise just show no card, or be ignored.
  const toks = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rels = toks.map((t) => /^(same|diff):(.*)$/.exec(t)).filter((m) => m !== null);
  const relAttr = (w: string) => ATTR_NAMES.indexOf(w === 'colour' ? 'color' : w);
  if (rels.length && !ids.length) hints.push('same: and diff: need picked cards. Pick some first.');
  for (const m of rels) if (m[2] && relAttr(m[2]) < 0) hints.push(`"${m[2]}" is not an attribute: use number, shape, shading or color`);
  const cardWords = ['1', '2', '3', ...ATTRS.flatMap((a) => VALUES[a].flatMap((n) => [n, `${n}s`]))];
  for (const l of parsed.loose)
    if (!/^(same|diff):/.test(l.raw) && !l.alts.some((w) => cardWords.some((n) => n.startsWith(w)))) hints.push(`"${l.raw}" matches no card`);
  const implied = ATTRS.map((_, a) => (matching.length && matching.every((c) => c[a] === matching[0][a]) ? matching[0][a] : null));
  const shown = DECK.map((_, id) => id)
    .filter((id) => matches(DECK[id], parsed, false, pickCards)) // grid layout; picked cards show as empty slots
    .sort((a, b) => sortKey(a) - sortKey(b));

  // the card count is on "Your cards (N)"
  const status =
    ids.length < 3 ? <small>Pick at least 3 cards</small> : sets.length ? <span className="ok">{`${sets.length} ${sets.length === 1 ? 'set' : 'sets'}`}</span> : <span className="error">No set</span>;

  const cardBtn = (id: number, brk = false) => (
    <button
      key={id}
      style={brk ? { gridColumnStart: 2 } : undefined}
      type="button"
      data-id={id}
      className={`pick${lit.includes(id) ? ' hl' : ''}`}
      title={describe(DECK[id])}
      onClick={(e) => {
        if (!(e.detail === 0 || tapped.current)) return; // keyboard or tap; mouse clicks are handled by dragging
        toggle(id);
        if (e.detail !== 0) return;
        // keyboard: the picked card leaves the grid, so keep focus on the card that takes its place
        const grid = e.currentTarget.closest('.picker'), k = grid ? [...grid.querySelectorAll('button[data-id]')].indexOf(e.currentTarget) : -1;
        setTimeout(() => {
          const now = grid?.isConnected ? [...grid.querySelectorAll<HTMLElement>('button[data-id]')] : [];
          (now[k] ?? now[k - 1])?.focus();
        }); // after React has re-rendered the grid
      }}
    >
      <GridCard card={DECK[id]} letters={letters} />
    </button>
  );

  // Grid with icon headers: rows by `rowAttrs`, columns by `colAttrs`, `fixed` pins single-value attributes.
  const headGrid = (rowAttrs: number[], colAttrs: number[], fixed: [number, number][], label: string, present: number[][] = [ALL3, ALL3, ALL3, ALL3]) => {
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
    // column headers only when they tell apart more than one row and more than one column;
    // row headers whenever the row icon names at least one value (a row attribute, or one the shown cards all share)
    const grid2 = rowsLeft.length > 1 && colsLeft.length > 1;
    const showRows = rowAttrs.length + fixed.length > 0;
    return (
      <div className="picker grid9 paint" style={{ gridTemplateColumns: `48px repeat(${narrow ? 3 : 9}, var(--pick, minmax(0, 1fr)))` }} role="group" aria-label={label} {...paintHandlers}>
        {grid2 && <span className="corner sticky" />}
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
        <div className="picker paint" style={{ gridTemplateColumns: `repeat(${narrow ? 3 : 9}, var(--pick, minmax(0, 1fr)))` }} role="group" aria-label="Matching cards" {...paintHandlers}>
          {shown.map((id) => (hidden.has(id) ? <span key={id} className="slot" /> : cardBtn(id)))}
        </div>
      );
    // each attribute keeps only its present values; columns = the longest tail of the order fitting in `lim`
    const lim = narrow ? 3 : 9;
    const n = (as: number[]) => as.reduce((m, x) => m * present[x].length, 1);
    const free = ORDER.filter((a) => present[a].length > 1);
    let k = free.length;
    while (k > 0 && n(free.slice(k - 1)) <= lim) k--;
    let [rowA, colA] = [free.slice(0, k), free.slice(k)];
    if (n(rowA) > n(colA) && n(rowA) <= lim) [rowA, colA] = [colA, rowA]; // transpose: wide, not tall
    return headGrid(rowA, colA, ORDER.filter((a) => present[a].length === 1).map((a) => [a, present[a][0]]), 'Matching cards', present);
  };

  const share = async () => {
    const url = `${location.origin}${location.pathname}#c=${encodeCards(ids)}`;
    try {
      await navigator.clipboard.writeText(url);
      setToast({ text: 'Link copied.' });
    } catch {
      history.replaceState(null, '', url); // no clipboard (e.g. not https): the link goes in the address bar
      setToast({ text: 'Copy the link from the address bar.' });
    }
  };

  // below 900 px a bottom nav switches between the cards (photo + picker) and the sets
  const [tab, setTab] = useState<Tab>('add');
  const [input, setInput] = useState<'photo' | 'hand'>('photo'); // which way to add cards fills the wide column
  const off = (area: string) => (TABS.find((t) => t.id === tab)?.areas.includes(area) ? '' : ' off');
  // the tab (and in B the input) that shows the photo
  const toPhoto = useRef(() => {});
  toPhoto.current = () => {
    setTab('add');
    setInput('photo');
  };
  useEffect(() => {
    const onExample = () => toPhoto.current(); // the tour starts on the photo
    addEventListener('set-example', onExample);
    // a tour step: show the tab and input that hold its target (the picker and the photo share the wide column)
    const onStep = (e: Event) => {
      const t = (e as CustomEvent<string>).detail;
      if (t === 'photo') toPhoto.current();
      else if (t === 'picker') { setTab('add'); setInput('hand'); }
      else if (t === 'tray') setTab('mine');
    };
    addEventListener('set-tour-step', onStep);
    return () => { removeEventListener('set-example', onExample); removeEventListener('set-tour-step', onStep); };
  }, []);
  const shareBtn = (
    <button type="button" className="icon-toggle" onClick={share} aria-label="Copy a link to these cards" title="Copy a link to these cards">
      <Icon name="link" />
    </button>
  );
  // Clear your cards: in the top-right corner of Your cards; the photo stays (its own trash is on the photo)
  const clearBtn = (
    <div className="iconbar mine-tools">
      <button type="button" onClick={(e) => { refocus(e.currentTarget); clearCards(); }} disabled={!ids.length} aria-label="Clear your cards" title="Clear your cards">
        <Icon name="trash" />
      </button>
    </div>
  );
  // Your cards: a section of its own, above the sets
  const mine = (
    <div className="your-cards" data-tour="tray">
      <div className="mine-head">
        <h3>Your cards ({ids.length})</h3>
        {clearBtn}
      </div>
      <div className="tray">
        {ids.map((id) => (
          <button key={id} type="button" className={`pick${lit.includes(id) ? ' hl' : ''}`} aria-label={`Remove ${describe(DECK[id])}`} title="Tap to remove" onClick={(e) => { refocus(e.currentTarget); toggle(id); }}>
            <SetCard card={DECK[id]} letters={letters} />
          </button>
        ))}
      </div>
    </div>
  );
  // the card picker: shares the wide column with the photo
  const handEl = (
  <section className={`box a-hand${off('hand')}${input !== 'hand' ? ' off-input' : ''}`} data-tour="picker" aria-label="Card picker">
    <div className="tool filter-tool">
      <FilterRows order={FILTER_ORDER} rows={parsed.rows} implied={implied} matched={matched} onChange={(rows) => setQuery(update(query, rows))} />
      <div className="search-row">
        <label className="search">
          Search
          <span className="search-box">
            <input type="search" value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. red -oval" />
            {query && (
              // clears the filter rows too (one query string); focus stays in the box
              <button type="button" className="search-clear" aria-label="Clear search and filters" title="Clear" onClick={(e) => { e.preventDefault(); setQuery(''); e.currentTarget.parentElement?.querySelector('input')?.focus(); }}>
                <Icon name="search-clear" />
              </button>
            )}
          </span>
        </label>
        {hints.length > 0 && <p className="filter-hint">{hints[0]}</p>}
      </div>
    </div>
    {picker()}
  </section>
  );
  // Undo / Redo: in the photo panel's head row
  const tools = (
    <div className="iconbar" role="group" aria-label="Edit your cards">
      <button type="button" onClick={(e) => { refocus(e.currentTarget); undo(); }} disabled={!past.length} aria-label="Undo" title="Undo (Ctrl+Z)" aria-keyshortcuts="Control+Z">
        <Icon name="undo" /* spans y 4-20: centred like the other icons */ />
      </button>
      <button ref={redoBtn} type="button" onClick={(e) => { refocus(e.currentTarget); redo(); }} disabled={!future.length} aria-label="Redo" title="Redo (Ctrl+Y)" aria-keyshortcuts="Control+Y">
        <Icon name="redo" />
      </button>
    </div>
  );
  return (
    <>
    <div className="solver" data-tab={tab}>
      {/* the answer for screen readers; on screen it is the Sets (N) heading; quiet while dragging: every card crossed would be announced */}
      <span className="sr-only" role="status" aria-live={frozen ? 'off' : 'polite'}>{status}</span>
      {(
        <div className={`segmented input-tabs${off('input')}`} role="group" aria-label="Add cards with">
          <button type="button" aria-pressed={input === 'photo'} className={input === 'photo' ? 'hand' : undefined} onClick={() => setInput('photo')}>Add a photo</button>
          <button type="button" aria-pressed={input === 'hand'} className={input === 'hand' ? 'hand' : undefined} onClick={() => setInput('hand')}>Pick by hand</button>
        </div>
      )}
      <section className={`box a-photo${off('photo')}${input !== 'photo' ? ' off-input' : ''}`} aria-label="Photo">
        <PhotoPicker
          shot={shot}
          epoch={epoch}
          onCards={(found, s) => {
            paint.current = null; setFrozen(null); setInput('photo'); // a drag still held would overwrite this read's picks with its own
            const next = found.length ? new Set(found) : picked; // nothing read: keep the picks
            const replaced = found.length > 0 && picked.size > 0 && !sameSet(next, picked);
            commit(next, picked, s);
            if (replaced) setToast({ text: `Photo replaced your ${picked.size} card${picked.size > 1 ? 's' : ''}.`, undo: true });
          }}
          onRemove={(from, s) => {
            const next = new Set(picked);
            if (from !== null) next.delete(from);
            commit(next, picked, s);
          }}
          onToast={(text, undo) => setToast({ text, undo })}
          onShot={(s) => commit(picked, picked, s)}
          onFix={(from, to, s) => {
            const next = new Set(picked);
            if (from !== null) next.delete(from);
            next.add(to);
            commit(next, picked, s);
          }}
          tools={tools}
          lit={lit}
          trash={
            <div className="iconbar photo-trash">
              <button type="button" onClick={clearPhoto} aria-label="Remove your photo" title="Remove your photo">
                <Icon name="trash" />
              </button>
            </div>
          }
          onOpen={() => setPin(null)}
          count={ids.length}
          picked={picked}
          tray={null}
        />
      </section>

      {handEl}

      {/* Your cards and the sets: one side column on wide screens (display: contents on phones) */}
      <div className="side">
      {(
        <section className={`box a-mine${off('mine')}`} aria-label="Your cards">
          {ids.length > 0 ? mine : (
            <div className="your-cards">
              <div className="mine-head">
                <h3>Your cards (0)</h3>
                {clearBtn}
              </div>
              <p className="hint">No cards yet: add a photo or pick them by hand.</p>
            </div>
          )}
        </section>
      )}
      {/* after the picker in the DOM: Tab goes photo, picker, sets, as the columns read at 1200 px */}
      {sets.length > 0 ? (
        <section className={`box a-sets${off('sets')}`} aria-label="Sets">
          <SetsView
            key={sets.map((s) => s.map((i) => ids[i]).join('.')).join()}
            sets={sets}
            ids={ids}
            letters={letters}
            onHover={setHover}
            extra={shareBtn}
            onShow={(cards) => {
              setPin(cards);
              // the tab with the photo, or with none the one with Your cards
              if (shot) toPhoto.current();
              else setTab('mine');
              // to the photo, or with none to Your cards; focus goes there too (the Sets list is now hidden)
              requestAnimationFrame(() => {
                const el = document.querySelector<HTMLElement>(shot ? '.a-photo' : '.your-cards');
                if (!el) return;
                el.tabIndex = -1;
                el.focus({ preventScroll: true });
                el.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
              });
            }}
          />
        </section>
      ) : (
        <section className={`box a-sets sets-empty${off('sets')}`} aria-label="Sets">
          <div className="sets-head" data-tour="sets">
            <h2>Sets (0)</h2>
          </div>
          <p className="hint">{ids.length < 3 ? 'Add at least 3 cards to see sets.' : 'No set yet. Add more cards.'}</p>
        </section>
      )}

      </div>

      <nav className="app-nav" aria-label="Views" style={{ '--i': TABS.findIndex((t) => t.id === tab), '--n': TABS.length } as CSSProperties}>
        {/* the overline, and an accent copy of the icons and labels clipped to it: both slide to the current page, so the colour changes column by column under the line */}
        <span className="nav-line" aria-hidden />
        <span className="nav-ink" aria-hidden>
          {TABS.map((t) => (
            <span key={t.id}>
              <Icon name={t.id === 'mine' ? 'cards' : t.id} />
              {t.label}
            </span>
          ))}
        </span>
        {TABS.map((t) => (
          <button key={t.id} type="button" data-tour={t.id === 'sets' ? 'sets' : undefined} aria-label={count(t) ? `${t.label}, ${count(t)}` : undefined} aria-current={tab === t.id ? 'page' : undefined} onClick={() => { setTab(t.id); if (t.id === 'sets') setPin(null); scrollTo(0, 0); }}>
            <Icon name={t.id === 'mine' ? 'cards' : t.id} />
            {t.label}
            {count(t) > 0 && <span className="badge" aria-hidden>{count(t)}</span>}
          </button>
        ))}
      </nav>
      {/* one live region, always mounted, so screen readers announce each toast */}
      {createPortal(
        <div className="toast-region" role="status">
          {toast && (
            <div className="toast" key={toast.text} onMouseEnter={() => setHold(true)} onMouseLeave={() => setHold(false)} onFocus={() => setHold(true)} onBlur={() => setHold(false)}>
              <span>{toast.text}</span>
              {toast.undo && (
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => {
                    undo();
                    setHold(false);
                    setTimeout(() => redoBtn.current?.focus()); // the toast goes away: focus lands on Redo, now enabled
                  }}
                >
                  Undo
                </button>
              )}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
    </>
  );
}
