// Find SET cards in a photo and read each one. Pure: works on ImageData-shaped pixels, no DOM.
import { cardId, type Card, type V } from './set.ts';
import { homography, type Pt } from './geom.ts';
import { outlines } from './outline.ts';
import { findCards } from './grow.ts';
import { normalise } from './shapes.ts';
import { shapeNearest } from './shape.ts';
import { hasInterior, shadeTrio, shadeVotes } from './shading.ts';
import { cleanInk, countBlobs, countExtent, countLayout } from './count.ts';
import { colourE } from './colour.ts';
import { select } from './select.ts';

export interface Img {
  width: number;
  height: number;
  data: Uint8ClampedArray; // RGBA
}

export const CW = 100; // canonical card size, same units as the SetCard viewBox
export const CH = 150;

// The card inside `quad`, warped to CW x CH (bilinear).
export function warp(img: Img, quad: readonly Pt[]): Img {
  const H = homography([[0, 0], [CW, 0], [CW, CH], [0, CH]], quad);
  const data = new Uint8ClampedArray(CW * CH * 4), src = img.data, W = img.width;
  for (let y = 0; y < CH; y++) {
    for (let x = 0; x < CW; x++) {
      // apply(H, x + 0.5, y + 0.5), inline
      const X = x + 0.5, Y = y + 0.5, hw = H[6] * X + H[7] * Y + H[8];
      const sx = (H[0] * X + H[1] * Y + H[2]) / hw, sy = (H[3] * X + H[4] * Y + H[5]) / hw;
      const x0 = Math.max(0, Math.min(W - 2, Math.floor(sx - 0.5)));
      const y0 = Math.max(0, Math.min(img.height - 2, Math.floor(sy - 0.5)));
      const fx = Math.max(0, Math.min(1, sx - 0.5 - x0)), fy = Math.max(0, Math.min(1, sy - 0.5 - y0));
      const o = (y * CW + x) * 4, i00 = (y0 * W + x0) * 4, i01 = ((y0 + 1) * W + x0) * 4;
      for (let k = 0; k < 3; k++) {
        data[o + k] = (src[i00 + k] * (1 - fx) + src[i00 + 4 + k] * fx) * (1 - fy) + (src[i01 + k] * (1 - fx) + src[i01 + 4 + k] * fx) * fy;
      }
      data[o + 3] = 255;
    }
  }
  return { width: CW, height: CH, data };
}

export interface Features {
  count: number; // shapes found (vertical bands of ink)
  shape: [number, number, number]; // share of symbols read as each shape by shapeNearest (shape.ts): diamond, oval, squiggle
  shading: [number, number, number]; // share of symbols read as each shading by shadeTrio (shading.ts): solid, striped, open
  votes?: number[][]; // per symbol: the frequency, texture and contrast readings (shadeVotes)
  ink?: Uint8Array; // the cleaned ink mask the count reads (CW x CH, 1 = ink)
  masks?: Uint8Array[]; // per symbol: the filled mask shapeNearest reads (TW x TH, normalised)
  agree: number; // share of the readings behind shadeTrio (3 per symbol) that agree with the card's shading
  inks?: Float32Array; // the ink pixels colourShares reads: r, g, b over the card white, darkness; 4 per pixel
  colour: [number, number, number]; // share of saturation-weighted ink pixel votes per colour by colourShares (colour.ts): red, green, purple
  heights: number[];
  checks?: number[]; // independent counts (fit alone, blobs, layout fit on the crop): any disagreeing lowers the number confidence
  cost: number; // how badly the layout fit explains the ink, in entries (0 = perfectly)
  margin: number; // symbol entries the best layout with another count gets wrong beyond the chosen fit (0 = a tie) // px height of each shape (a card is 150 px tall): equal on a clean read, tall when shapes merged
}

const median = (a: ArrayLike<number>) => select(a, a.length >> 1);

// Layout model: n symbols each h long along the layout axis, gaps of g, centred on the card shifted by d.
// axis 0: stacked down the card (fit to rows); axis 1: side by side (fit to columns). Whole card units.
// cost: how badly the fit explains the profile, in entries (see fitLayout); margin: the best fit with another count
// costs this much more (0 = a tie).
export interface Fit { axis: 0 | 1; n: number; h: number; g: number; d: number; cost: number; margin: number }
const AXES = [{ lo: 12, hi: CH - 12, mid: CH / 2 }, { lo: 10, hi: CW - 10, mid: CW / 2 }];
const bands = ({ axis, n, h, g, d }: Pick<Fit, 'axis' | 'n' | 'h' | 'g' | 'd'>) =>
  Array.from({ length: n }, (_, i) => { const c = AXES[axis].mid + d + (i - (n - 1) / 2) * (h + g); return [Math.round(c - h / 2), Math.round(c + h / 2)]; });
const ASPECT = 12; // cost per (log2 of how far a symbol is from twice as long across the axis as along it)^2
const GAP = 3; // cost per entry a gap is narrower than 3: splitting needs some empty space to see

// Fit a layout to one card from its ink extent per row (span[0]) and per column (span[1]). An entry with span >= 15 is
// a symbol entry. cost = symbol entries outside every band (each weighted span / typical span, so a gap through the
// middle of a wide symbol costs more) + empty entries inside a band + a soft prior that a symbol is about twice as
// long across the axis as along it (typical span = median span of the symbol entries) + a cost for gaps under 3
// entries (otherwise one symbol cut into touching pieces would fit as well as the whole) + the gaps seen across the
// axis (see holes). For each axis and count the
// fit starts from the extent of the symbol entries (and from the runs of symbol entries when there are n runs) and
// moves h, g, d one unit at a time while the cost drops: a few dozen evaluations, no bounds on the values.
// only: fit just that count (the hybrid count's extent fallback)
export function fitLayout(span: number[][], only?: number): Fit | null {
  const fits: Omit<Fit, 'margin'>[] = [];
  // Across the layout axis the symbols form one solid block: the empty entries between the first and last symbol
  // entry of the other axis count against this axis (three stacked symbols are not one tall upright one).
  const holes = span.map((sp, a) => {
    const t = sp.map((v, i) => i >= AXES[a].lo && i < AXES[a].hi && v >= 15);
    const first = t.indexOf(true), last = t.lastIndexOf(true);
    return first < 0 ? 0 : t.slice(first, last + 1).filter((x) => !x).length;
  });
  for (const axis of [0, 1] as const) {
    const { lo, hi, mid } = AXES[axis], sp = span[axis];
    const on = (t: number) => t >= lo && t < hi && sp[t] >= 15;
    const spans = sp.filter((_, t) => on(t));
    if (!spans.length) continue;
    const W = median(spans);
    const pre = [0], wpre = [0];
    for (let t = 0; t < sp.length; t++) { pre.push(pre[t] + +on(t)); wpre.push(wpre[t] + (on(t) ? sp[t] / W : 0)); }
    const total = wpre[sp.length];
    const cost = (n: number, h: number, g: number, d: number) => {
      if (h < 1 || g < 0) return Infinity;
      let inside = 0, inWide = 0, inWeight = 0;
      for (const [b0, b1] of bands({ axis, n, h, g, d })) {
        const a = Math.max(0, b0), b = Math.min(sp.length, b1);
        if (b > a) { inside += b - a; inWide += pre[b] - pre[a]; inWeight += wpre[b] - wpre[a]; }
      }
      return holes[1 - axis] + total - inWeight + inside - inWide + ASPECT * Math.log2(W / (2 * h)) ** 2 + (n - 1) * GAP * Math.max(0, 3 - g);
    };
    // runs of symbol entries, and the extent from the first to the last one
    const runs: [number, number][] = [];
    for (let t = lo; t < hi; t++) {
      if (!on(t)) continue;
      const r = runs[runs.length - 1];
      if (r && r[1] === t) r[1] = t + 1;
      else runs.push([t, t + 1]);
    }
    const A = runs[0][0], B = runs[runs.length - 1][1], E = B - A;
    for (let n = 1; n <= 3; n++) {
      if (only && n !== only) continue;
      const h0 = Math.round(E / (n + 0.2 * (n - 1)));
      const starts: [number, number, number][] = [[h0, n === 1 ? 0 : Math.round(0.2 * h0), Math.round((A + B) / 2 - mid)]];
      if (runs.length === n && n > 1) {
        const h1 = Math.round(runs.reduce((m, r) => m + r[1] - r[0], 0) / n);
        starts.push([h1, Math.max(0, Math.round((E - n * h1) / (n - 1))), Math.round((A + B) / 2 - mid)]);
      }
      const moves = n === 1 ? [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] : [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, -1, 0], [-1, 1, 0]];
      for (let [h, g, d] of starts) {
        let c = cost(n, h, g, d);
        for (let step = 0; step < 200; step++) {
          let move: number[] | null = null, mc = c;
          for (const m of moves) {
            const k = cost(n, h + m[0], g + m[1], d + m[2]);
            if (k < mc) [move, mc] = [m, k];
          }
          if (!move) break;
          [h, g, d, c] = [h + move[0], g + move[1], d + move[2], mc];
        }
        fits.push({ axis, n, h, g, d, cost: c });
      }
    }
  }
  if (!fits.length) return null;
  const best = fits.reduce((a, b) => (b.cost < a.cost ? b : a));
  const other = Math.min(...fits.filter((f) => f.n !== best.n).map((f) => f.cost));
  return { ...best, margin: only ? 0 : Math.min(99, other - best.cost) };
}

// one symbol's interior: darkness (1 = card white, 0 = black) of each pixel 4 px inside the outline, NaN elsewhere;
// w x h box, row-major; `ink` = median darkness of the symbol's outline ink
// Least squares from the normal equations: AtA (n x n) and Atb accumulated by the caller. Gaussian elimination
// with partial pivoting; a singular column gets 0.
function solve(AtA: number[][], Atb: number[]): number[] {
  const n = Atb.length, M = AtA.map((r, i) => [...r, Atb[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-9) continue;
    for (let k = 0; k < n; k++) if (k !== i) { const f = M[k][i] / M[i][i]; for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; }
  }
  return M.map((r, i) => (Math.abs(r[i]) < 1e-9 ? 0 : r[n] / r[i]));
}

// The card's brightness: a light direction (linear), plus one round spot of light or shade (centre, size and
// strength fitted) and one straight shadow edge (angle, position and blur fitted; a nearby object gives a sharp
// edge, a farther one a soft edge).

// Fitted shapes on top of the smooth terms. Coordinates: u across, v down, in card widths (v scaled 1.5 so a
// spot is round on the card), centre 0. edge: a soft step, normal angle a, offset t, blur exp(lw); spot: a
// Gaussian at (cx, cy), radius exp(ls). Each also has a linear strength (in the coefficients).
type Part = { kind: 'edge'; a: number; t: number; lw: number } | { kind: 'spot'; cx: number; cy: number; ls: number };
const UV = (x: number, y: number) => [x / CW - 0.5, (y / CH - 0.5) * 1.5];
// value of a part at (u, v) and its derivatives by the part's 3 parameters (into `out`)
// The part's constants (exp, cos, sin of its parameters) are computed once per part, not per pixel.
type PartFn = { value: (u: number, v: number) => number; grad: (u: number, v: number, out: Float64Array) => number };
function partFn(p: Part): PartFn {
  if (p.kind === 'edge') {
    const w = Math.exp(p.lw), ca = Math.cos(p.a), sa = Math.sin(p.a), t = p.t;
    return {
      value: (u, v) => 1 / (1 + Math.exp(-((u * ca + v * sa - t) / w))),
      grad: (u, v, out) => {
        const z = (u * ca + v * sa - t) / w, s = 1 / (1 + Math.exp(-z)), d = s * (1 - s);
        out[0] = (d * (-u * sa + v * ca)) / w; out[1] = -d / w; out[2] = -d * z;
        return s;
      },
    };
  }
  const r2 = Math.exp(2 * p.ls), r22 = 2 * r2, cx = p.cx, cy = p.cy;
  return {
    value: (u, v) => { const du = u - cx, dv = v - cy; return Math.exp(-(du * du + dv * dv) / r22); },
    grad: (u, v, out) => {
      const du = u - cx, dv = v - cy, d2 = du * du + dv * dv, g = Math.exp(-d2 / r22);
      out[0] = (g * du) / r2; out[1] = (g * dv) / r2; out[2] = (g * d2) / r2;
      return g;
    },
  };
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const setPart = (p: Part, q: number[]): Part => (p.kind === 'edge'
  ? { kind: 'edge', a: p.a + q[0], t: clamp(p.t + q[1], -1.2, 1.2), lw: clamp(p.lw + q[2], Math.log(0.008), Math.log(0.4)) }
  : { kind: 'spot', cx: clamp(p.cx + q[0], -1, 1), cy: clamp(p.cy + q[1], -1.5, 1.5), ls: clamp(p.ls + q[2], Math.log(0.05), Math.log(1.5)) });

const smooth = (x: number, y: number) => [1, x / CW - 0.5, y / CH - 0.5];
const PARTS: Part['kind'][] = ['spot', 'edge'];

type Pt3 = { b: number; t: number[]; uv: number[] };
// the model at one point: smooth terms then each part's value, times the coefficients
function at(p: Pt3, c: number[], parts: PartFn[]): number {
  let m = 0;
  for (let q = 0; q < p.t.length; q++) m += p.t[q] * c[q];
  for (let q = 0; q < parts.length; q++) m += c[p.t.length + q] * parts[q].value(p.uv[0], p.uv[1]);
  return m;
}

// Starting guess for each part from the residual of the smooth fit: an edge between the centres of the darker and
// the brighter pixels; a spot at the centre of the residual's stronger sign, radius 0.3.
function guess(pts: Pt3[], res: number[], kind: Part['kind']): Part {
  const cen = (neg: boolean) => {
    let x = 0, y = 0, w = 0;
    res.forEach((r, i) => { if (r < 0 === neg) { const a = Math.abs(r); x += pts[i].uv[0] * a; y += pts[i].uv[1] * a; w += a; } });
    return w ? [x / w, y / w, w] : [0, 0, 0];
  };
  const dk = cen(true), br = cen(false);
  if (kind === 'edge') {
    const a = Math.atan2(br[1] - dk[1], br[0] - dk[0]);
    return { kind: 'edge', a, t: ((dk[0] + br[0]) / 2) * Math.cos(a) + ((dk[1] + br[1]) / 2) * Math.sin(a), lw: Math.log(0.05) };
  }
  const c = br[2] >= dk[2] ? br : dk;
  return { kind: 'spot', cx: c[0], cy: c[1], ls: Math.log(0.3) };
}

// Linear least squares for the smooth terms and the parts' strengths, the parts' shapes fixed.
function linFit(pts: Pt3[], parts: Part[]): number[] | null {
  if (pts.length < 20) return null;
  const n = pts[0].t.length + parts.length, AtA = Array.from({ length: n }, () => Array.from({ length: n }, () => 0)), Atb = Array.from({ length: n }, () => 0);
  const fns = parts.map(partFn);
  for (const p of pts) {
    const r = [...p.t, ...fns.map((f) => f.value(p.uv[0], p.uv[1]))];
    for (let i = 0; i < n; i++) { Atb[i] += r[i] * p.b; for (let j = i; j < n; j++) AtA[i][j] += r[i] * r[j]; }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) AtA[i][j] = AtA[j][i];
  return solve(AtA, Atb);
}

// Levenberg-Marquardt on all coefficients and the parts' parameters together (Gauss-Newton steps, damped when a
// step makes the error worse); stops after 15 steps or when the error drops by less than 0.5%.
function fitParts(pts: Pt3[], c0: number[], kinds: Part['kind'][]): Part[] {
  // start: one part at a time, each guessed from the residual left by the smooth terms and the parts before it,
  // then all strengths solved by linear least squares (so the first step already moves the parts' shapes)
  let parts: Part[] = [], c = [...c0];
  for (const k of kinds) {
    const fns = parts.map(partFn);
    const res = pts.map((p) => p.b - at(p, c, fns));
    parts = [...parts, guess(pts, res, k)];
    c = linFit(pts, parts) ?? [...c, 0];
  }
  const nl = c.length, n = nl + 3 * parts.length, ns = c0.length;
  const sse = (cc: number[], pp: Part[]) => { const fns = pp.map(partFn); let e = 0; for (const p of pts) e += (p.b - at(p, cc, fns)) ** 2; return e; };
  let err = sse(c, parts), lambda = 1e-2;
  const J = new Float64Array(n), dg = new Float64Array(3);
  for (let iter = 0; iter < 15; iter++) {
    const JtJ = Array.from({ length: n }, () => new Float64Array(n)), Jtr = new Float64Array(n);
    const fns = parts.map(partFn);
    for (const p of pts) {
      let m = 0;
      for (let q = 0; q < ns; q++) { J[q] = p.t[q]; m += p.t[q] * c[q]; }
      for (let q = 0; q < parts.length; q++) {
        const g = fns[q].grad(p.uv[0], p.uv[1], dg), k = c[ns + q], o = nl + 3 * q;
        J[ns + q] = g; J[o] = k * dg[0]; J[o + 1] = k * dg[1]; J[o + 2] = k * dg[2]; m += k * g;
      }
      const r = p.b - m;
      for (let a = 0; a < n; a++) { const ja = J[a]; Jtr[a] += ja * r; const row = JtJ[a]; for (let b = a; b < n; b++) row[b] += ja * J[b]; }
    }
    for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) JtJ[a][b] = JtJ[b][a];
    let improved = false, gain = 0;
    for (let tries = 0; tries < 5 && !improved; tries++) {
      const dl = solve(JtJ.map((row, a) => [...row].map((v, b) => (a === b ? v * (1 + lambda) + 1e-9 : v))), [...Jtr]);
      const nc = c.map((v, q) => v + dl[q]), np = parts.map((pp, q) => setPart(pp, dl.slice(nl + 3 * q, nl + 3 * q + 3)));
      const ne = sse(nc, np);
      if (ne < err) { gain = (err - ne) / err; [c, parts, err] = [nc, np, ne]; lambda = Math.max(1e-6, lambda / 3); improved = true; }
      else lambda *= 4;
    }
    if (!improved || gain < 5e-3) break;
  }
  return parts;
}

// per-pixel smooth terms, computed once (they depend only on the position)
let SMOOTH: Float64Array | null = null;
function smoothTable(): Float64Array {
  if (!SMOOTH) {
    const ns = smooth(0, 0).length;
    SMOOTH = new Float64Array(CW * CH * ns);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) SMOOTH.set(smooth(x, y), (y * CW + x) * ns);
  }
  return SMOOTH;
}

// Brightness of the bare card across a canonical card (see warp), as above, fitted to the paper
// only. Ink is dropped by refitting to the pixels no darker than 0.9x the fit, 4 times; the parts are fitted once
// (after 2 refits, on every 6th pixel) and only their strengths refitted after. Returns per-pixel white
// (luminance) and the paper mask.
export function whiteField(card: Img): { white: Float32Array; paper: Uint8Array } {
  const N = CW * CH, lum = new Float32Array(N), paper = new Uint8Array(N);
  for (let i = 0; i < N; i++) lum[i] = (card.data[i * 4] + card.data[i * 4 + 1] + card.data[i * 4 + 2]) / 3;
  const M = 4; // skip the edge: the rounded corners and the table show there
  for (let y = M; y < CH - M; y++) for (let x = M; x < CW - M; x++) paper[y * CW + x] = 1;
  const T = smoothTable(), ns = T.length / N;
  // the basis at each pixel: smooth terms then the parts' values; rebuilt only when the parts change
  // (the smooth terms T, then the parts' values P: one basis row per pixel, read in that order)
  let parts: Part[] = [], nb = ns, np = 0, P = new Float64Array(0);
  const rebuild = () => {
    np = parts.length;
    nb = ns + np;
    P = new Float64Array(N * np);
    const fns = parts.map(partFn);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      const i = y * CW + x, u = x / CW - 0.5, v = (y / CH - 0.5) * 1.5; // UV(x, y)
      for (let q = 0; q < np; q++) P[i * np + q] = fns[q].value(u, v);
    }
  };
  const value = (i: number) => {
    let m = 0;
    for (let q = 0; q < ns; q++) m += T[i * ns + q] * c[q];
    for (let q = 0; q < np; q++) m += P[i * np + q] * c[ns + q];
    return m;
  };
  const r = new Float64Array(ns + 8); // one pixel's basis row
  let c: number[] = [];
  // linear least squares on the basis over the paper pixels of every 2nd row and column (parts fixed)
  const fit = () => {
    const AtA = Array.from({ length: nb }, () => Array.from({ length: nb }, () => 0)), Atb = Array.from({ length: nb }, () => 0);
    let n = 0;
    for (let y = M; y < CH - M; y += 2) for (let x = M; x < CW - M; x += 2) {
      const i = y * CW + x;
      if (!paper[i]) continue;
      n++;
      const b = lum[i];
      for (let q = 0; q < ns; q++) r[q] = T[i * ns + q];
      for (let q = 0; q < np; q++) r[ns + q] = P[i * np + q];
      for (let p = 0; p < nb; p++) { const rp = r[p]; Atb[p] += rp * b; const row = AtA[p]; for (let q = p; q < nb; q++) row[q] += rp * r[q]; }
    }
    if (n < 20) return null;
    for (let p = 0; p < nb; p++) for (let q = 0; q < p; q++) AtA[p][q] = AtA[q][p];
    return solve(AtA, Atb);
  };
  for (let it = 0; it < 5; it++) {
    if (it === 2 && c.length) {
      const pts: Pt3[] = [];
      for (let y = M; y < CH - M; y += 6) for (let x = M; x < CW - M; x += 6) {
        const i = y * CW + x;
        if (paper[i]) pts.push({ b: lum[i], t: [...T.subarray(i * ns, i * ns + ns)], uv: UV(x, y) });
      }
      if (pts.length >= 20) { parts = fitParts(pts, c, PARTS); rebuild(); }
    }
    const f = fit();
    if (!f) break;
    c = f;
    if (it === 4) break;
    for (let y = M; y < CH - M; y++) for (let x = M; x < CW - M; x++) {
      const i = y * CW + x;
      paper[i] = lum[i] >= 0.9 * value(i) ? 1 : 0;
    }
  }
  const white = new Float32Array(N);
  for (let i = 0; i < N; i++) white[i] = c.length ? Math.max(1, value(i)) : lum[i];
  return { white, paper };
}

// The card with its brightness gradient removed: each pixel divided by the fitted white, scaled back to the
// paper's median white so the colour cast and overall level stay for features().
export function flatten(card: Img): Img {
  const { white, paper } = whiteField(card);
  let nw = 0;
  for (let i = 0; i < white.length; i++) nw += paper[i];
  const w = new Float32Array(nw);
  for (let i = 0, k = 0; i < white.length; i++) if (paper[i]) w[k++] = white[i];
  const ref = w.length ? median(w) : 255, data = new Uint8ClampedArray(card.data);
  for (let i = 0; i < CW * CH; i++) for (let k = 0; k < 3; k++) data[i * 4 + k] = (card.data[i * 4 + k] * ref) / white[i];
  return { width: CW, height: CH, data };
}

export interface Shade { w: number; h: number; v: Float32Array; ink: number }

// Measurements of a canonical card (see warp), or null when there is no readable ink.
// trace (debug, e.g. a steps page): called with each intermediate result; it must not change them
// pale: the retry for a pale card (see the ink cut below)
export function features(card: Img, trace?: (step: string, data: Record<string, unknown>) => void, pale = false): Features | null {
  const at = (x: number, y: number, k: number) => card.data[(y * CW + x) * 4 + k];
  // Card white from a band just inside the edge: cancels lighting and colour cast.
  const band: [number[], number[], number[]] = [[], [], []];
  for (let y = 6; y < CH - 6; y++) {
    for (let x = 6; x < CW - 6; x++) {
      if (x > 12 && x < CW - 13 && y > 12 && y < CH - 13) continue;
      for (let k = 0; k < 3; k++) band[k].push(at(x, y, k));
    }
  }
  const bg = band.map(median);
  const X0 = 10, X1 = CW - 10, Y0 = 12, Y1 = CH - 12;
  // darkest channel relative to the card white: 1 = card white, 0 = black
  const rawA = new Float64Array(CW * CH); // computed once per pixel, read many times
  for (let i = 0; i < CW * CH; i++) rawA[i] = Math.min(card.data[i * 4] / bg[0], card.data[i * 4 + 1] / bg[1], card.data[i * 4 + 2] / bg[2]);
  const raw = (x: number, y: number) => rawA[y * CW + x];
  // Glare lights part of a card and its ink with it. Local white = the 90th percentile per 20 px cell, maxed over the
  // 3x3 neighbouring cells (so a solid symbol never becomes "white"), interpolated; only brighter than the band counts.
  const G = 20, gw = Math.ceil(CW / G), gh = Math.ceil(CH / G);
  const cell = Array.from({ length: gw * gh }, (_, i) => {
    const cx = i % gw, cy = (i - cx) / gw, v: number[] = [];
    for (let y = cy * G; y < Math.min(CH, cy * G + G); y++) for (let x = cx * G; x < Math.min(CW, cx * G + G); x++) v.push(raw(x, y));
    return select(v, Math.floor(v.length * 0.9));
  });
  const lit = cell.map((_, i) => {
    const cx = i % gw, cy = (i - cx) / gw;
    let m = 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x >= 0 && y >= 0 && x < gw && y < gh) m = Math.max(m, cell[y * gw + x]);
    }
    return m;
  });
  const gain = new Float32Array(CW * CH);
  for (let y = 0; y < CH; y++) {
    for (let x = 0; x < CW; x++) {
      const fx = Math.min(gw - 1, Math.max(0, (x - G / 2) / G)), fy = Math.min(gh - 1, Math.max(0, (y - G / 2) / G));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1), u = fx - x0, v = fy - y0;
      gain[y * CW + x] = (lit[y0 * gw + x0] * (1 - u) + lit[y0 * gw + x1] * u) * (1 - v) + (lit[y1 * gw + x0] * (1 - u) + lit[y1 * gw + x1] * u) * v;
    }
  }
  const dark = (x: number, y: number) => raw(x, y) / gain[y * CW + x];
  trace?.('white', { bg, raw: rawA, gain });
  // Ink cut: 0.7. When no symbol layout fits that ink (faint outlines on a pale card), one retry with the cut halfway
  // between the card white and the card's darkest ink (its 0.5th percentile of darkness), at most 0.9. On 202 labelled
  // real cards this reads the 2 cards that read nothing before and changes no other card.
  let cut = 0.7;
  if (pale) {
    const dv: number[] = [];
    for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) dv.push(dark(x, y));
    cut = Math.min(0.9, Math.max(0.7, (1 + select(dv, Math.floor(dv.length * 0.005))) / 2));
  }
  const ink = new Uint8Array(CW * CH);
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      if (dark(x, y) < cut) ink[y * CW + x] = 1;
    }
  }
  trace?.('ink', { ink: ink.slice() });

  // Ink blobs (8-connected) at least 20 px wide or tall; smaller blobs are noise and are dropped from the mask.
  const seen = new Uint8Array(CW * CH);
  for (let s = 0; s < CW * CH; s++) {
    if (!ink[s] || seen[s]) continue;
    const st = [s], px: number[] = [];
    seen[s] = 1;
    let x0 = CW, x1 = 0, y0 = CH, y1 = 0;
    while (st.length) {
      const p = st.pop()!;
      px.push(p);
      const x = p % CW, y = (p - x) / CW;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const q = p + dy * CW + dx;
          if (ink[q] && !seen[q]) { seen[q] = 1; st.push(q); }
        }
      }
    }
    if (Math.max(x1 - x0, y1 - y0) < 20) for (const p of px) ink[p] = 0;
  }
  trace?.('blobs', { ink: ink.slice() });
  // hybrid count step 1: drop ink runs under half a symbol tall (a strip of shadow or table at the card edge)
  ink.set(cleanInk(ink));

  // Profiles along both axes: per row the x extent of its ink, per column the y extent. An entry is a symbol entry
  // when its ink spans >= 15 px, so a smudge joining two symbols only adds narrow entries.
  const left = Array.from({ length: CH }, () => CW), right = Array.from({ length: CH }, () => -1);
  const top = Array.from({ length: CW }, () => CH), bottom = Array.from({ length: CW }, () => -1);
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      if (!ink[y * CW + x]) continue;
      left[y] = Math.min(left[y], x); right[y] = Math.max(right[y], x);
      top[x] = Math.min(top[x], y); bottom[x] = Math.max(bottom[x], y);
    }
  }
  const lo = [left, top], hi = [right, bottom];
  // Hybrid count: fit on the cleaned ink; in a near tie (margin under 3) the extent count picks the layout.
  const spans = lo.map((l, a) => l.map((v, t) => hi[a][t] - v));
  let fit = fitLayout(spans);
  if (!fit) return pale ? null : features(card, trace, true);
  const fitN = fit.n;
  let extent: number | undefined;
  if (fit.margin < 3) {
    const e = countExtent(ink);
    extent = e;
    if (e !== fit.n) fit = fitLayout(spans, e) ?? fit;
  }
  // Each symbol: the symbol entries in its band (plus 3 for a slightly off fit), then the narrow tips (diamond points,
  // squiggle ends) up to a quarter symbol past the band and never past the middle of a gap: a smudge would join it.
  const { lo: A0, hi: A1 } = AXES[fit.axis], [l, h] = [lo[fit.axis], hi[fit.axis]];
  const real: { x0: number; x1: number; y0: number; y1: number }[] = [];
  for (const [b0, b1] of bands(fit)) {
    let s0 = Infinity, s1 = -1, c0 = Infinity, c1 = -1;
    for (let t = Math.max(A0, b0 - 3); t < Math.min(A1, b1 + 3); t++) {
      if (h[t] - l[t] < 15) continue;
      s0 = Math.min(s0, t); s1 = Math.max(s1, t); c0 = Math.min(c0, l[t]); c1 = Math.max(c1, h[t]);
    }
    if (s1 < 0) continue;
    const tip = Math.max(1, Math.min(Math.round(fit.h / 4), fit.n > 1 ? Math.floor(fit.g / 2) : Infinity));
    while (s0 > Math.max(A0, b0 - tip) && h[s0 - 1] >= 0) s0--;
    while (s1 < Math.min(A1 - 1, b1 + tip - 1) && h[s1 + 1] >= 0) s1++;
    if (s1 - s0 < 8) continue;
    real.push(fit.axis === 0 ? { x0: c0, x1: c1, y0: s0, y1: s1 } : { x0: s0, x1: s1, y0: c0, y1: c1 });
  }
  trace?.('layout', { ink: ink.slice(), spans, fitN, extent, fit, bands: bands(fit), boxes: real });
  if (!real.length) return pale ? null : features(card, trace, true);

  const score = [0, 0, 0], masks: Uint8Array[] = [];
  const shades: number[] = [], votes: number[][] = [];
  const inkC: number[] = [];
  for (const b of real) {
    const sv = new Float32Array((b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1)).fill(NaN), inkV: number[] = [];
    // Fill holes: flood the outside of the shape inside its box (padded by 1); whatever is not reached is the shape.
    const bw = b.x1 - b.x0 + 3, bh = b.y1 - b.y0 + 3;
    const inkAt = (i: number, j: number) => i > 0 && j > 0 && i < bw - 1 && j < bh - 1 && ink[(b.y0 + j - 1) * CW + b.x0 + i - 1] === 1;
    // Glare can break an outline, and the flood then leaks inside. Retry with the ink thickened by r (closing gaps
    // up to 2r px), then grow the outside back by r. Accept the first fill that covers 35% of the box (a diamond covers about half).
    const flood = (r: number) => {
      const wall = (i: number, j: number) => {
        for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if (di * di + dj * dj <= r * r && inkAt(i + di, j + dj)) return true;
        return false;
      };
      const o = new Uint8Array(bw * bh);
      const st = [0];
      o[0] = 1;
      const blocked = r ? wall : inkAt; // r = 0: the wall is the ink itself
      const go = (ni: number, nj: number) => {
        const q = nj * bw + ni;
        if (!o[q] && !blocked(ni, nj)) { o[q] = 1; st.push(q); }
      };
      while (st.length) {
        const p = st.pop()!;
        const i = p % bw, j = (p - i) / bw;
        if (i + 1 < bw) go(i + 1, j);
        if (i > 0) go(i - 1, j);
        if (j + 1 < bh) go(i, j + 1);
        if (j > 0) go(i, j - 1);
      }
      if (!r) return o;
      const g = new Uint8Array(bw * bh); // outside grown back by r, but never over real ink
      for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) {
        if (o[j * bw + i]) { g[j * bw + i] = 1; continue; }
        if (inkAt(i, j)) continue;
        search: for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
          const x = i + di, y = j + dj;
          if (di * di + dj * dj <= r * r && x >= 0 && y >= 0 && x < bw && y < bh && o[y * bw + x]) { g[j * bw + i] = 1; break search; }
        }
      }
      return g;
    };
    const filled = (o: Uint8Array) => o.reduce((m, v) => m + (v ? 0 : 1), 0);
    let out = flood(0);
    for (let r = 1; r <= 3 && filled(out) < 0.35 * bw * bh; r++) out = flood(r);
    // Interior test below: no outside pixel on the 9 x 9 square's border around (i, j), all of it in the box.
    // col[k]: an outside pixel in column i, rows j-4..j+4; row[k]: in row j, columns i-4..i+4 (where those fit)
    const col = new Uint8Array(bw * bh), row = new Uint8Array(bw * bh);
    for (let i = 0; i < bw; i++) for (let j = 4; j + 4 < bh; j++) { let a = 0; for (let d = -4; d <= 4; d++) a |= out[(j + d) * bw + i]; col[j * bw + i] = a; }
    for (let j = 0; j < bh; j++) for (let i = 4; i + 4 < bw; i++) { let a = 0; for (let d = -4; d <= 4; d++) a |= out[j * bw + i + d]; row[j * bw + i] = a; }
    for (let j = 1; j < bh - 1; j++) {
      for (let i = 1; i < bw - 1; i++) {
        if (out[j * bw + i]) continue;
        const x = b.x0 + i - 1, y = b.y0 + j - 1;
        if (ink[y * CW + x]) { inkV.push(dark(x, y)); inkC.push(at(x, y, 0) / bg[0], at(x, y, 1) / bg[1], at(x, y, 2) / bg[2], dark(x, y)); }
        // Interior: 4 px from the outside in every direction.
        const deep = j - 4 >= 0 && j + 4 < bh && i - 4 >= 0 && i + 4 < bw &&
          !col[j * bw + i - 4] && !col[j * bw + i + 4] && !row[(j - 4) * bw + i] && !row[(j + 4) * bw + i];
        if (deep) { sv[(j - 1) * (b.x1 - b.x0 + 1) + i - 1] = dark(x, y); }
      }
    }
    // the filled shape, deskewed and resampled to the template grid
    // opened (eroded then dilated, radius 2) so a thin smudge stub sticking out of the shape is cut off
    // 5x5 erosion then 5x5 dilation, each as a row pass then a column pass (exact for a 0/1 mask; outside the box = 0)
    const inside = new Uint8Array(bw * bh);
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) inside[j * bw + i] = out[j * bw + i] ? 0 : 1;
    const pass = (src: Uint8Array, dx: number, dy: number, all: boolean) => {
      const dst = new Uint8Array(bw * bh);
      for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) {
        let v = all;
        for (let d = -2; d <= 2; d++) {
          const x = i + d * dx, y = j + d * dy, s = x >= 0 && y >= 0 && x < bw && y < bh && src[y * bw + x] === 1;
          if (s !== all) { v = !all; break; }
        }
        dst[j * bw + i] = +v;
      }
      return dst;
    };
    const er = pass(pass(inside, 1, 0, true), 0, 1, true), dil = pass(pass(er, 1, 0, false), 0, 1, false);
    const opened = (i: number, j: number) => i > 0 && j > 0 && i < bw - 1 && j < bh - 1 && inside[j * bw + i] === 1 && dil[j * bw + i] === 1;
    const pts: Pt[] = [];
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) if (opened(i, j)) pts.push([i, j]);
    const m = normalise(pts, opened);
    const sh: Shade = { w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1, v: sv, ink: inkV.length ? median(inkV) : 0.5 };
    if (hasInterior(sh)) { const v = shadeVotes(sh); votes.push(v); shades.push(shadeTrio(sh, v)); }
    masks.push(m); score[shapeNearest(m)] += 1 / real.length;
    trace?.('symbol', { box: b, outside: out, bw, bh, shade: sh, mask: m, shape: shapeNearest(m), votes: hasInterior(sh) ? shadeVotes(sh) : null, shading: hasInterior(sh) ? shadeTrio(sh) : null });
  }
  const inks = Float32Array.from(inkC);
  // symbols too thin for an interior (under 20 px) do not vote; none at all: open
  const shading: [number, number, number] = [0, 0, 0];
  for (const v of shades) shading[v] += 1 / shades.length;
  if (!shades.length) shading[2] = 1;
  const won = shading.indexOf(Math.max(...shading)), all = votes.flat();
  const agree = all.length ? all.filter((v) => v === won).length / all.length : 0.5; // no interior: a guess
  return { count: real.length, shape: score as [number, number, number], shading, agree, votes, masks, ink: ink.slice(), checks: [fitN, countBlobs(ink), countLayout(card)], colour: colourE(inks), inks, heights: real.map((b) => (fit.axis === 0 ? b.y1 - b.y0 : b.x1 - b.x0) + 1), margin: fit.margin, cost: fit.cost };
}

// Feature thresholds tuned on the synthetic fixtures (see photo.test.ts); real photos may need retuning.
export function classify(f: Features): Card | null {
  if (f.count < 1 || f.count > 3) return null;
  const shape = f.shape.indexOf(Math.max(...f.shape)) as V;
  const shading = f.shading.indexOf(Math.max(...f.shading)) as V;
  const colour = f.colour.indexOf(Math.max(...f.colour)) as V;
  return [(f.count - 1) as V, shape, shading, colour];
}

// Confidence per attribute (ATTRS order), 0.5..1: a logistic of how far each feature is from the nearest
// classify threshold (0.5 = on a threshold). A heuristic, not a calibrated probability; scales picked so clean
// fixture cards read ~95-100% (see photo.test.ts).
// how many of the three shading readings, taken as a majority over the symbols, differ from the card's shading
function shadeSplit(f: Features): number {
  if (!f.votes?.length) return 0;
  const won = f.shading.indexOf(Math.max(...f.shading));
  return [0, 1, 2].filter((k) => { const n = [0, 0, 0]; for (const v of f.votes!) n[v[k]]++; return n.indexOf(Math.max(...n)) !== won; }).length;
}
const sure = (margin: number, scale: number) => 1 / (1 + Math.exp(-margin / scale));
export function confidence(f: Features): [number, number, number, number] {
  const tall = Math.max(...f.heights);
  const [best, second] = [...f.shape].sort((a, b) => b - a);
  const [sBest, sSecond] = [...f.shading].sort((a, b) => b - a);
  const [cBest, cSecond] = [...f.colour].sort((a, b) => b - a);
  return [
    // number: symbols of equal length, and a clear win of the chosen layout over every layout with another count
    // (a clean one-symbol card wins by ~4.5 entries: sure; a near tie under 3 stays unsure)
    // and the independent checks (count.ts) agree with the count: one disagreeing gives 0.85 (under the 0.9 that marks a
    // card to check, yet a clean fixture card where only the weak layout check slips stays above 0.8), two or more 0.3
    Math.min(sure(Math.min(...f.heights) / tall - 0.8, 0.03), sure(f.margin - 2, 1), sure(12 - f.cost, 2), [1, 0.85, 0.3, 0.3][f.checks?.filter((n) => n !== f.count).length ?? 0]),
    // shape: gap between the best and second-best share of symbols (symbols disagreeing = unsure)
    sure(best - second, 0.03),
    // shading: symbols agree, and the three readings behind each agree (2 of 3 on one symbol is unsure)
    // and each reading's card-level majority (frequency, texture, contrast over symbols) agrees: tiers as for number
    Math.min(sure(sBest - sSecond, 0.03), sure(f.agree - 0.8, 0.04), [1, 0.85, 0.3, 0.3][shadeSplit(f)]),
    // colour: gap between the best and second-best share of ink pixel votes
    sure(cBest - cSecond, 0.03),
  ];
}

export interface Detected {
  quad: Pt[];
  card: Card | null; // null: found a card but could not read it
  conf: [number, number, number, number] | null; // per attribute, with `card`
}

export const readQuad = (img: Img, quad: Pt[]): Detected => {
  const f = features(flatten(warp(img, quad)));
  const card = f && classify(f);
  return { quad, card, conf: card && f ? confidence(f) : null };
};
export function detectCards(img: Img): Detected[] {
  return findCards(img).map((quad) => readQuad(img, quad));
}
// The card under (x, y) (image px) that detection missed, not overlapping `known` outlines; null if none found.
export function detectAt(img: Img, x: number, y: number, known: Pt[][]): Detected | null {
  const [quad] = outlines(img, { p: [x, y], known });
  return quad ? readQuad(img, quad) : null;
}

export const detectedIds = (found: readonly Detected[]) => [...new Set(found.flatMap((d) => (d.card ? [cardId(d.card)] : [])))];
