// Filter rows (segmented controls per attribute) and the value icons used by them and the grid headers.
import type { ReactNode } from 'react';
import type { Row } from '../logic/filter.ts';
import { ATTRS, VALUES } from '../logic/set.ts';
import { INK as CARD_INK } from './CardSvg.tsx';

const FILTER_LABEL = ['Number', 'Shape', 'Shading', 'Color'];
export const SHAPE_ICON = ['diamond', 'oval', 'squiggle'];

// Filter: one row per attribute. Tap a value to include it; several values in a row mean OR.
// `implied[a]`: the one value of attribute a left among the cards the search matches (shown as selected).
export function FilterRows({ rows, implied, matched, onChange, order = [0, 1, 2, 3], verb = 'Filter by', aside }: {
  order?: readonly number[]; // attribute order: the picker's rows first, then its columns
  rows: readonly Row[];
  implied: readonly (number | null)[];
  matched: readonly (readonly (string | null)[])[]; // the typed word this value's name starts with
  onChange: (rows: Row[]) => void;
  verb?: string; // group label prefix, e.g. "Filter by colour"
  aside?: (a: number) => ReactNode; // shown after a row's buttons (photo fix: confidence)
}) {
  const put = (a: number, r: Row) => onChange(rows.map((x, i) => (i === a ? r : x)));
  // A typed "not red" shows as its complement (green and purple pressed), so the buttons only ever mean "one of".
  // A typed "neither red nor green" (`!red|green`) shows as purple pressed.
  const picks = (r: Row) =>
    r.not ? [0, 1, 2].filter((v) => !r.inc.includes(v) && !r.exc.includes(v)) : r.exc.length ? [0, 1, 2].filter((v) => !r.exc.includes(v) && (!r.inc.length || r.inc.includes(v))) : r.inc;
  const press = (a: number, v: number) => {
    const cur = picks(rows[a]);
    const inc = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v].sort(); // several values in a row mean OR
    put(a, { ...rows[a], inc, exc: [], not: false });
  };
  return (
    <div className="filter-rows">
      {order.map((a) => {
        const attr = ATTRS[a];
        const r = rows[a];
        return (
          <div key={attr} className="filter-line">
            <span>{FILTER_LABEL[a]}</span>
            <div className="filter-row">
              <div className="segmented" role="group" aria-label={`${verb} ${FILTER_LABEL[a].toLowerCase()}`}>
                {VALUES[attr].map((name, v) => {
                  const sel = picks(r).includes(v);
                  const on = sel || implied[a] === v;
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      aria-label={name}
                      title={name}
                      // two states: hand = in the filter (clicked or typed), search = fits the search (the only value left, or a typed word matches its name)
                      className={sel ? 'hand' : implied[a] === v || matched[a][v] ? 'search' : undefined}
                      data-implied={!sel && implied[a] === v ? '' : undefined}
                      style={attr === 'colour' ? { color: `var(--ink-${v})` } : undefined} /* per theme: --ink-* in index.css */
                      onClick={() => press(a, v)}
                    >
                      <MergedIcon attrs={[a]} vals={[v]} maxH={16} edge={a === 3 && on ? 'var(--icon-edge)' : undefined} />
                      <span className="lab" aria-hidden>
                        {matched[a][v] ? (
                          <>
                            <mark>{name.slice(0, matched[a][v]!.length)}</mark>
                            {name.slice(matched[a][v]!.length)}
                          </>
                        ) : (
                          name
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              {aside?.(a)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Shading icons: a rounded box, filled / striped (vertical, across the shape like the cards) / outline. No ids, so stripes are drawn inside the box.
// One icon for several values (grid headers): missing number = 1, shape = sharp rectangle on the shapes' bounding box (2..58 x 2..28) (not confused with the oval), colour = text colour, shading = solid. Stripes are clipped by set-icon-clip-* in card-defs.svg.
// Left and right edge of each icon shape (viewBox 0 0 60 30), from src/assets/shape-*.svg.
const STRIPE_SPAN: Record<string, [number, number]> = { diamond: [2, 58], oval: [3, 57], squiggle: [2, 58], rect: [2, 58] };
// maxH caps the height (tall number stacks shrink to fit a button); edge overrides the outline colour.
export function MergedIcon({ attrs, vals, maxH = Infinity, edge }: { attrs: number[]; vals: number[]; maxH?: number; edge?: string }) {
  const v = (a: number) => (attrs.includes(a) ? vals[attrs.indexOf(a)] : -1);
  const n = Math.max(0, v(0)) + 1, shape = v(1), shading = v(2), ink = v(3) < 0 ? 'currentColor' : CARD_INK[v(3)]; // same ink as the cards
  const h = 30 * n + 6 * (n - 1);
  return (
    <svg viewBox={`0 0 60 ${h}`} width={Math.min(22, (maxH * 60) / h)} height={Math.min((22 * h) / 60, maxH)} aria-hidden>
      {Array.from({ length: n }, (_, i) => {
        const p = { fill: shading <= 0 ? ink : 'none', stroke: ink, strokeWidth: 4, style: edge ? { stroke: edge } : undefined }; // a var() works in style, not in an attribute
        const name = shape < 0 ? 'rect' : SHAPE_ICON[shape];
        const [left, right] = STRIPE_SPAN[name];
        return (
          <g key={i} transform={`translate(0 ${i * 36})`}>
            {shape < 0 ? <rect x="2" y="2" width="56" height="26" {...p} /> : <use href={`#set-shape-${name}`} width="60" height="30" {...p} />}
            {shading === 1 && (
              // five stripes, evenly spaced with the shape's left and right edge
              <g clipPath={`url(#set-icon-clip-${name})`} stroke={ink} strokeWidth="3">
                {[1, 2, 3, 4, 5].map((k) => {
                  const x = left + ((right - left) * k) / 6;
                  return <line key={k} x1={x} x2={x} y1="0" y2="30" />;
                })}
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

