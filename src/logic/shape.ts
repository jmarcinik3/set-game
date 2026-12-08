// Shape of each symbol's filled mask (TW x TH, normalised along its own axes by `normalise`, so the symbol fills
// the grid end to end). Values: 0 diamond, 1 oval, 2 squiggle (set.ts order).
import { templates, TH, TW } from './shapes.ts';

// clean: open by one pixel (erode, then dilate) and keep the largest piece, so a smudge touching the symbol or a
// speck beside it does not change the outline. Falls back to the input when nothing survives.
function clean(m: Uint8Array): Uint8Array {
  const N = TW * TH, er = new Uint8Array(N), op = new Uint8Array(N);
  // erode then dilate by the 4-neighbourhood (outside the grid = 0)
  for (let j = 0, k = 0; j < TH; j++) for (let i = 0; i < TW; i++, k++)
    er[k] = +!!(m[k] && i > 0 && m[k - 1] && i < TW - 1 && m[k + 1] && j > 0 && m[k - TW] && j < TH - 1 && m[k + TW]);
  for (let j = 0, k = 0; j < TH; j++) for (let i = 0; i < TW; i++, k++)
    op[k] = +!!(er[k] || (i > 0 && er[k - 1]) || (i < TW - 1 && er[k + 1]) || (j > 0 && er[k - TW]) || (j < TH - 1 && er[k + TW]));
  const lab = new Int32Array(TW * TH);
  let best = 0, bestN = 0, id = 0;
  for (let s = 0; s < TW * TH; s++) {
    if (!op[s] || lab[s]) continue;
    id++;
    let n = 0;
    const st = [s];
    lab[s] = id;
    while (st.length) {
      const p = st.pop()!, i = p % TW;
      n++;
      if (i < TW - 1 && op[p + 1] && !lab[p + 1]) { lab[p + 1] = id; st.push(p + 1); }
      if (i > 0 && op[p - 1] && !lab[p - 1]) { lab[p - 1] = id; st.push(p - 1); }
      if (p + TW < N && op[p + TW] && !lab[p + TW]) { lab[p + TW] = id; st.push(p + TW); }
      if (p - TW >= 0 && op[p - TW] && !lab[p - TW]) { lab[p - TW] = id; st.push(p - TW); }
    }
    if (n > bestN) { bestN = n; best = id; }
  }
  if (!bestN) return m;
  const out = new Uint8Array(N);
  for (let k = 0; k < N; k++) out[k] = +(lab[k] === best && op[k] === 1);
  return out;
}

// per column: ink height and the centre of the ink (centreline)
function widths(m: Uint8Array): number[] {
  return Array.from({ length: TW }, (_, i) => { let n = 0; for (let j = 0; j < TH; j++) n += m[j * TW + i]; return n; });
}
function centres(m: Uint8Array): number[] {
  return Array.from({ length: TW }, (_, i) => { let n = 0, s = 0; for (let j = 0; j < TH; j++) if (m[j * TW + i]) { n++; s += j; } return n ? s / n : TH / 2; });
}

const norm = (w: number[]) => { const top = Math.max(...w) || 1; return w.map((v) => v / top); };
// the squiggle and oval templates' wave (unflipped)
let waves: number[] | null = null;
const refWave = () => (waves ??= templates().map((v) => wave(v[0])));

const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };

// wave: mean distance of the centreline from its straight-line trend, over the symbol's thickness (squiggle bends)
function wave(m: Uint8Array): number {
  const c = centres(m), n = c.length, mx = (n - 1) / 2, my = c.reduce((a, v) => a + v, 0) / n;
  let sxy = 0, sxx = 0;
  c.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; });
  const b = sxy / sxx, top = Math.max(...widths(m)) || 1;
  return c.reduce((a, v, i) => a + Math.abs(v - my - b * (i - mx)), 0) / n / top;
}

// ideal: no templates for diamond vs oval. A wave nearer the squiggle's than the others' is a squiggle; else the
// width profile is compared with an ideal diamond (straight taper 0..1..0) and an ideal ellipse
export function shapeIdeal(m: Uint8Array): number {
  // cleaned, then diamond first: a straight taper is plain to see, while a smudge bends the centreline and faked a
  // wave. Widths compared by median (a few smudged columns do not decide it)
  m = clean(m);
  const w = norm(widths(m)), tri: number[] = [], ell: number[] = [];
  w.forEach((v, i) => { const x = 2 * (i + 0.5) / TW - 1; tri.push(Math.abs(v - (1 - Math.abs(x)))); ell.push(Math.abs(v - Math.sqrt(1 - x * x))); });
  if (median(tri) < median(ell)) return 0;
  const r = refWave(), wv = wave(m);
  return Math.abs(wv - r[2]) < Math.abs(wv - r[1]) ? 2 : 1;
}
