// Filter language shared by the search box and the filter rows.
//   red|green   colour is red or green        -striped   not striped
//   !red|green  colour is neither              same:color / diff:color   compared with the picked cards
// Other words are prefix searches on the card description ("-ov" excludes ovals, "ov|dia" either).
import { ATTRS, describe, VALUES, type Card } from './set.ts';

export type Row = { inc: number[]; exc: number[]; not: boolean; rel: 'same' | 'diff' | null };
export type Loose = { raw: string; neg: boolean; alts: string[] };
export type Parsed = { rows: Row[]; loose: Loose[] };

export const ATTR_NAMES = ['number', 'shape', 'shading', 'color'];
export const valueOf = (w: string, a: number) => VALUES[ATTRS[a]].findIndex((n) => w === n || w === `${n}s`);
const attrOf = (w: string) => ATTR_NAMES.indexOf(w === 'colour' ? 'color' : w);
const uniq = (xs: number[]) => [...new Set(xs)];

export function parse(query: string): Parsed {
  const rows: Row[] = ATTRS.map(() => ({ inc: [], exc: [], not: false, rel: null }));
  const loose: Loose[] = [];
  for (const raw of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const rel = /^(same|diff):(\w+)$/.exec(raw);
    if (rel && attrOf(rel[2]) >= 0) {
      rows[attrOf(rel[2])].rel = rel[1] as 'same' | 'diff';
      continue;
    }
    const neg = raw[0] === '-';
    const bang = raw[0] === '!';
    const alts = raw.slice(neg || bang ? 1 : 0).split('|').filter(Boolean);
    const a = alts.length ? ATTRS.findIndex((_, i) => alts.every((w) => valueOf(w, i) >= 0)) : -1;
    if (a < 0) {
      if (alts.length) loose.push({ raw, neg: neg || bang, alts }); // "!ov" excludes like "-ov"
      continue;
    }
    const vs = alts.map((w) => valueOf(w, a));
    const r = rows[a];
    // "!a|b" beside a positive token of the same row ("red|green !purple") excludes a and b; alone it is "neither"
    if (neg || (bang && r.inc.length && !r.not)) r.exc = uniq([...r.exc, ...vs]);
    else if (bang) { r.inc = uniq([...r.inc, ...vs]); r.not = true; }
    else {
      if (r.not) { r.exc = uniq([...r.exc, ...r.inc]); r.inc = []; r.not = false; }
      r.inc = uniq([...r.inc, ...vs]);
    }
  }
  return { rows, loose };
}

export function serialize({ rows, loose }: Parsed): string {
  const out = loose.map((l) => l.raw);
  rows.forEach((r, a) => {
    const name = (v: number) => VALUES[ATTRS[a]][v];
    if (r.inc.length) out.push((r.not ? '!' : '') + r.inc.map(name).join('|'));
    out.push(...r.exc.map((v) => `-${name(v)}`));
    if (r.rel) out.push(`${r.rel}:${ATTR_NAMES[a]}`);
  });
  return out.join(' ');
}

// The query with `rows` swapped in, keeping the typed order: tokens of an unchanged row stay where they are, a changed
// row's tokens are replaced at the place of its first token (new rows go at the end).
export function update(query: string, rows: Row[]): string {
  const old = parse(query).rows;
  const key = (r: Row) => JSON.stringify([[...r.inc].sort(), [...r.exc].sort(), r.not, r.rel]);
  const changed = rows.map((r, a) => key(r) !== key(old[a]));
  const only = (a: number) => serialize({ rows: rows.map((r, i) => (i === a ? r : { inc: [], exc: [], not: false, rel: null })), loose: [] });
  const out: string[] = [];
  const placed = new Set<number>();
  for (const t of query.split(/\s+/).filter(Boolean)) {
    const a = parse(t).rows.findIndex((r) => r.inc.length || r.exc.length || r.rel); // -1: a loose word
    if (a < 0 || !changed[a]) out.push(t);
    else if (!placed.has(a)) {
      placed.add(a);
      out.push(only(a));
    }
  }
  rows.forEach((_, a) => changed[a] && !placed.has(a) && out.push(only(a)));
  return out.filter(Boolean).join(' ');
}

// Active rows are joined with AND (or OR when anyRow); loose words always must hold.
export function matches(c: Card, p: Parsed, anyRow = false, picks: readonly Card[] = []): boolean {
  const results: boolean[] = [];
  p.rows.forEach((r, a) => {
    const rel = r.rel && picks.length > 0;
    if (!r.inc.length && !r.exc.length && !rel) return;
    let ok = !r.inc.length || r.inc.includes(c[a]) !== r.not;
    if (r.exc.includes(c[a])) ok = false;
    if (rel) ok = ok && picks.some((q) => q[a] === c[a]) === (r.rel === 'same');
    results.push(ok);
  });
  const rowsOk = !results.length || (anyRow ? results.some(Boolean) : results.every(Boolean));
  const text = describe(c).split(' ');
  return rowsOk && p.loose.every((l) => l.alts.some((w) => text.some((t) => t.startsWith(w))) !== l.neg);
}

