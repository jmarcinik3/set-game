// Card outlines by growing from one sure card. Pure: ImageData-shaped pixels in, quads (image px, short side first) out.
//
// 1. Work at 800 px. Canny edges (blur 1, the top 10% of edge strength), also thickened 1 px (`near`, for snapping and scoring).
// 2. Seed: the candidates of the region detector `outlines`, each snapped to the edges; the best outline that is
//    card-shaped, bright inside and framed (darker outside on 2+ sides) is the first card. It gives the table's
//    perspective H: photo -> plane, a card = 100 x 155 on the plane.
// 3. Grow, one step: warp the photo flat with H, run `outlines` on it, map its candidates back and snap them; every one
//    that passes is added, best first, no overlaps. Then refit H (least squares over every card, each a 100 x 155
//    rectangle on the plane, weighted by its outline score squared). It ends when none passes.
// Pass: enough of the outline on edges, bright inside, no overlap, and the shape prior (within 8% of the found cards'
// median size, 4 degrees at a corner).
// 4. Learn (`learn`, every grow step): how bright a card is, and how much of its weakest counted side lies on edges, from
//    this photo's found cards.
// 5. Symbols (`merge`): `symbolCards` reads the cards from their symbols alone. The grown cards teach it card size and paper
//    brightness; it adds the cards whose borders do not show and replaces grown ones that disagree with their symbols.
// Every step with its branches: docs/ALGORITHM.md (keep it current).
import { apply, area, homography, type Mat3, type Pt } from './geom.ts';
import { outlines } from './outline.ts';
import { select } from './select.ts';
import { INK, inkDepth, symbolCards } from './symbols.ts';
import type { Img } from './photo.ts';

type Q = Pt[];
type Card = { q: Q; score: number };
const CW = 100, CH = 155; // a card on the plane (short side first)
const PLANE: Q = [[0, 0], [CW, 0], [CW, CH], [0, CH]];
const WORK = 800, CANNY_Q = 0.9, SIGMA = 1, ACC = 0.55, ACC3 = 0.4, TOL = 0.08, SNAPS = [2, 4, 6, 9, 12], SHIFT_SCALE = 0.5;

// a step of the run, for illustration (the demo page draws them)
export type Step =
  | { kind: 'work'; img: Img; k: number }
  | { kind: 'edges'; edges: Uint8Array }
  | { kind: 'seeds'; cands: Card[] }
  | { kind: 'seed'; q: Q | null }
  | { kind: 'shift'; flat: Img; cands: Q[]; flatCands: Q[] }
  | { kind: 'check'; added: Q[]; rejected: { q: Q; why: string }[] }
  | { kind: 'loose'; added: Q[] }
  | { kind: 'done'; quads: Q[] };

// ---------- pixels
// downscale by a whole-pixel box average (each output pixel the mean of the source pixels under it)
// box filter with fractional pixel weights: whole-pixel boxes alternate 1 and 2 px at ratios like 1.8 and cost cards
function shrink(img: Img, w: number, h: number): Img {
  const W0 = img.width, H0 = img.height, s = img.data, out = new Uint8ClampedArray(w * h * 4), fx = W0 / w, fy = H0 / h;
  for (let y = 0; y < h; y++) {
    const a0 = y * fy, a1 = a0 + fy;
    for (let x = 0; x < w; x++) {
      const b0 = x * fx, b1 = b0 + fx;
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = Math.floor(a0); yy < Math.min(H0, Math.ceil(a1)); yy++) {
        const wy = Math.min(a1, yy + 1) - Math.max(a0, yy);
        for (let xx = Math.floor(b0); xx < Math.min(W0, Math.ceil(b1)); xx++) {
          const wt = wy * (Math.min(b1, xx + 1) - Math.max(b0, xx)), i = (yy * W0 + xx) * 4;
          r += wt * s[i]; g += wt * s[i + 1]; b += wt * s[i + 2]; n += wt;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}
const greyOf = (img: Img) => { const d = img.data, g = new Float32Array(img.width * img.height); for (let i = 0; i < g.length; i++) g[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255; return g; };
function blur(v: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.ceil(sigma * 3), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma))), S = k.reduce((a, b) => a + b, 0);
  const a = new Float32Array(w * h), b = new Float32Array(w * h);
  // the clamp only where the kernel crosses the border; inside, the same terms in the same order
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    if (x >= r && x < w - r) for (let i = -r, o = y * w + x; i <= r; i++) s += k[i + r] * v[o + i];
    else for (let i = -r; i <= r; i++) s += k[i + r] * v[y * w + Math.min(w - 1, Math.max(0, x + i))];
    a[y * w + x] = s / S;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    if (y >= r && y < h - r) for (let i = -r, o = y * w + x; i <= r; i++) s += k[i + r] * a[o + i * w];
    else for (let i = -r; i <= r; i++) s += k[i + r] * a[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    b[y * w + x] = s / S;
  }
  return b;
}
// Canny: Sobel, thin to the ridge, keep ridges above the q-quantile of ridge strength and those joined to them above half
export function canny(grey: Float32Array, w: number, h: number, q = CANNY_Q, sigma = SIGMA): Uint8Array {
  const v = blur(grey, w, h, sigma), mag = new Float32Array(w * h), gx = new Float32Array(w * h), gy = new Float32Array(w * h), nms = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, nw = v[i - w - 1], n = v[i - w], ne = v[i - w + 1], we = v[i - 1], e = v[i + 1], sw = v[i + w - 1], so = v[i + w], se = v[i + w + 1];
    gx[i] = ne + 2 * e + se - nw - 2 * we - sw;
    gy[i] = sw + 2 * so + se - nw - 2 * n - ne;
    mag[i] = Math.hypot(gx[i], gy[i]);
  }
  // direction sector from |gy| / |gx| vs tan 22.5 / 67.5 degrees; atan2 only near a sector border (same result, faster)
  const T1 = Math.tan(Math.PI / 8), T2 = Math.tan((3 * Math.PI) / 8);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!mag[i]) continue; // nms stays 0
    const r = Math.abs(gy[i]) / Math.abs(gx[i]);
    let d: number;
    if (Math.abs(r - T1) < 1e-6 || Math.abs(r - T2) < 1e-5) { const a = ((Math.atan2(gy[i], gx[i]) * 180) / Math.PI + 180) % 180; d = a < 22.5 || a >= 157.5 ? 1 : a < 67.5 ? w + 1 : a < 112.5 ? w : w - 1; }
    else d = r < T1 ? 1 : r > T2 ? w : gx[i] * gy[i] > 0 ? w + 1 : w - 1; // neighbour offset across the edge
    if (mag[i] >= mag[i + d] && mag[i] >= mag[i - d]) nms[i] = mag[i];
  }
  const ridge = nms.filter((x) => x > 0), hi = ridge.length ? select(ridge, Math.floor(ridge.length * q)) : 1, lo = hi / 2, out = new Uint8Array(w * h), st: number[] = [];
  nms.forEach((m, i) => { if (m >= hi) { out[i] = 1; st.push(i); } });
  const nb8 = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  while (st.length) { const i = st.pop()!; for (const d of nb8) { const j = i + d; if (j > 0 && j < w * h && !out[j] && nms[j] >= lo) { out[j] = 1; st.push(j); } } }
  return out;
}

// ---------- geometry
const mid = (v: number[]) => [...v].sort((x, y) => x - y)[v.length >> 1];
const ctr = (q: Q): Pt => [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4];
const inside = (q: Q, [x, y]: Pt) => { const z = q.map((p, k) => { const r = q[(k + 1) % 4]; return Math.sign((r[0] - p[0]) * (y - p[1]) - (r[1] - p[1]) * (x - p[0])); }); return z.every((v) => v >= 0) || z.every((v) => v <= 0); };
const side = (q: Q, k: number) => Math.hypot(q[(k + 1) % 4][0] - q[k][0], q[(k + 1) % 4][1] - q[k][1]);
// corners clockwise on screen, starting so that the first side is a short side
function order(q: Q): Q {
  const c = ctr(q), s = [...q].sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
  return side(s, 0) <= side(s, 1) ? s : [s[1], s[2], s[3], s[0]];
}
// weighted least-squares homography from n >= 4 point pairs (h33 = 1), normal equations + Gauss
function fitH(src: Q, dst: Q, w?: number[]): Mat3 | null {
  const A = Array.from({ length: 8 }, () => Array.from({ length: 9 }, () => 0));
  src.forEach(([x, y], i) => {
    const [u, v] = dst[i], wi = w ? w[i] : 1;
    for (const [r, b] of [[[x, y, 1, 0, 0, 0, -u * x, -u * y], u], [[0, 0, 0, x, y, 1, -v * x, -v * y], v]] as [number[], number][])
      for (let a = 0; a < 8; a++) { for (let c = 0; c < 8; c++) A[a][c] += wi * r[a] * r[c]; A[a][8] += wi * r[a] * b; }
  });
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k]; }
  }
  return [...A.map((r, i) => r[8] / A[i][i]), 1];
}
const map = (H: Mat3, q: Q): Q => q.map(([x, y]) => apply(H, x, y));
// a card on the plane centred at (cx, cy)
const rect = ([cx, cy]: Pt): Q => PLANE.map(([x, y]): Pt => [cx + x - CW / 2, cy + y - CH / 2]);
// the whole photo warped onto the plane, `max` px on its long side; `back` maps flat px to photo px
function planeWarp(img: Img, H: Mat3, max: number): (Img & { back: Mat3 }) | null {
  const box: Q = [[0, 0], [img.width, 0], [img.width, img.height], [0, img.height]], P = map(H, box);
  const x0 = Math.min(...P.map((p) => p[0])), x1 = Math.max(...P.map((p) => p[0])), y0 = Math.min(...P.map((p) => p[1])), y1 = Math.max(...P.map((p) => p[1]));
  if (!(x1 > x0 && y1 > y0)) return null;
  const s = max / Math.max(x1 - x0, y1 - y0), W = Math.max(1, Math.round((x1 - x0) * s)), Hh = Math.max(1, Math.round((y1 - y0) * s));
  const back = homography(P.map(([u, v]): Pt => [(u - x0) * s, (v - y0) * s]), box);
  const d = new Uint8ClampedArray(W * Hh * 4), src = img.data, IW = img.width, IH = img.height;
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const [u, v] = apply(back, x + 0.5, y + 0.5), X = Math.round(u), Y = Math.round(v), k = (y * W + x) * 4;
    d[k + 3] = 255;
    if (!(X >= 0 && Y >= 0 && X < IW && Y < IH)) continue;
    const i = (Y * IW + X) * 4; d[k] = src[i]; d[k + 1] = src[i + 1]; d[k + 2] = src[i + 2];
  }
  return { width: W, height: Hh, data: d, back };
}

export function findCards(full: Img, trace?: (s: Step) => void): Q[] {
  // ---------- 1. the 800 px photo and its edges
  const k = Math.min(1, WORK / Math.max(full.width, full.height));
  const img = k < 1 ? shrink(full, Math.round(full.width * k), Math.round(full.height * k)) : full;
  const W = img.width, Hh = img.height, grey = greyOf(img), medLum = select(grey, grey.length >> 1);
  trace?.({ kind: 'work', img, k });
  const edges = canny(grey, W, Hh);
  trace?.({ kind: 'edges', edges });
  // `near`: edges +-1 px
  const near = new Uint8Array(W * Hh);
  edges.forEach((on, i) => { if (on) for (const d of [0, -1, 1, -W, W]) if (i + d >= 0 && i + d < W * Hh) near[i + d] = 1; });

  // share of each side (its middle 80%) on `near`
  const coverage = (q: Q) => {
    let sum = 0; const ss: number[] = [];
    for (let k = 0; k < 4; k++) {
      const [x0, y0] = q[k], [x1, y1] = q[(k + 1) % 4], L = Math.max(4, Math.round(side(q, k)));
      let on = 0, n = 0;
      const sa = Math.round(0.1 * L), sb = 0.9 * L, X = (s: number) => Math.round(x0 + ((x1 - x0) * s) / L), Y = (s: number) => Math.round(y0 + ((y1 - y0) * s) / L);
      if (Math.min(X(sa), X(sb)) >= 0 && Math.min(Y(sa), Y(sb)) >= 0 && Math.max(X(sa), X(sb)) < W && Math.max(Y(sa), Y(sb)) < Hh) { for (let s = sa; s <= sb; s++) { n++; on += near[Y(s) * W + X(s)]; } } // monotone in s: all inside
      else for (let s = sa; s <= sb; s++) { const x = X(s), y = Y(s); n++; if (x >= 0 && y >= 0 && x < W && y < Hh && near[y * W + x]) on++; }
      const c = n ? on / n : 0; sum += c; ss.push(c);
    }
    return { mean: sum / 4, s: ss };
  };
  // each side: the line (offset within R px, turn within 3 degrees) with the most edge pixels; corners = crossings.
  // Edge pixels on every line of each side within R: n[da + 3][o + R], turns -3..3 degrees, offsets -R..R
  const sideCounts = (q: Q, R: number) => [0, 1, 2, 3].map((k) => {
    const p = q[k], r = q[(k + 1) % 4], L = side(q, k), m: Pt = [(p[0] + r[0]) / 2, (p[1] + r[1]) / 2], a0 = Math.atan2(r[1] - p[1], r[0] - p[0]);
    const n = new Int32Array(7 * (2 * R + 1));
    for (let da = -3; da <= 3; da++) {
      const a = a0 + (da * Math.PI) / 180, d0 = Math.cos(a), d1 = Math.sin(a), n0 = -d1, n1 = d0, s0 = -0.4 * L, s1 = 0.4 * L;
      for (let o = -R; o <= R; o++) {
        let c = 0; const m0 = m[0] + n0 * o, m1 = m[1] + n1 * o;
        // x and y are monotone in s: with both ends in the photo, every sample is
        const xa = Math.round(m0 + d0 * s0), ya = Math.round(m1 + d1 * s0), xb = Math.round(m0 + d0 * s1), yb = Math.round(m1 + d1 * s1);
        if (Math.min(xa, xb) >= 0 && Math.min(ya, yb) >= 0 && Math.max(xa, xb) < W && Math.max(ya, yb) < Hh) { for (let s = s0; s <= s1; s++) c += near[Math.round(m1 + d1 * s) * W + Math.round(m0 + d0 * s)]; }
        else for (let s = s0; s <= s1; s++) { const x = Math.round(m0 + d0 * s), y = Math.round(m1 + d1 * s); if (x >= 0 && y >= 0 && x < W && y < Hh && near[y * W + x]) c++; }
        n[(da + 3) * (2 * R + 1) + o + R] = c;
      }
    }
    return { m, a0, n, R };
  });
  // the corners from the best line per side within r <= the counted R (the first best in turn, then offset order); null: parallel sides
  const snapStep = (sides: ReturnType<typeof sideCounts>, r: number): Q | null => {
    const lines = sides.map(({ m, a0, n, R }) => {
      let bn = -1, bm = m, ba = a0;
      for (let da = -3; da <= 3; da++) {
        const a = a0 + (da * Math.PI) / 180, d1 = Math.sin(a), n0 = -d1, n1 = Math.cos(a);
        for (let o = -r; o <= r; o++) { const c = n[(da + 3) * (2 * R + 1) + o + R]; if (c > bn) { bn = c; bm = [m[0] + n0 * o, m[1] + n1 * o]; ba = a; } }
      }
      const d = [Math.cos(ba), Math.sin(ba)];
      return [-d[1], d[0], -d[1] * bm[0] + d[0] * bm[1]]; // a x + b y = c
    });
    const nq: Pt[] = [];
    for (let k = 0; k < 4; k++) {
      const A = lines[(k + 3) % 4], B = lines[k], det = A[0] * B[1] - A[1] * B[0];
      if (Math.abs(det) < 1e-9) return null;
      nq.push([(A[2] * B[1] - A[1] * B[2]) / det, (A[0] * B[2] - A[2] * B[0]) / det]);
    }
    return nq;
  };
  // q snapped at each radius in Rs (lines counted once, at the largest)
  const snapAll = (q: Q, Rs: number[]): Q[] => { const n = sideCounts(q, Math.max(...Rs)); return Rs.map((R) => snapStep(n, R) ?? q); };
  const snap = (q: Q, R: number): Q => snapAll(q, [R])[0];
  // a point at (a, b) of the quad (0..1 along side 0, 0..1 along side 3; outside 0..1 is beyond the border); -1 off the photo
  const at = (q: Q, a: number, b: number) => { const x = Math.round(q[0][0] + (q[1][0] - q[0][0]) * a + (q[3][0] - q[0][0]) * b), y = Math.round(q[0][1] + (q[1][1] - q[0][1]) * a + (q[3][1] - q[0][1]) * b); return x >= 0 && y >= 0 && x < W && y < Hh ? grey[y * W + x] : -1; };
  // a card, not a dark gap or table: the median of 16 points on a ring 10% inside the border is above the photo median
  const ring = (q: Q) => {
    const v: number[] = [];
    for (const t of [0.2, 0.4, 0.6, 0.8]) v.push(at(q, t, 0.1), at(q, t, 0.9), at(q, 0.1, t), at(q, 0.9, t));
    const ok = v.filter((x) => x >= 0).sort((x, y) => x - y);
    return ok.length ? ok[ok.length >> 1] : -1;
  };
  const bright = (q: Q) => ring(q) > medLum;
  // a card on the table, not a symbol on a card: on 2+ sides, just outside (the brighter of 6% and 15% out, so a
  // symbol's own dark stroke is not table) is 0.08 darker than 10% inside (median of 4 points); off the photo counts
  const framed = (q: Q) => {
    const med = (v: number[]) => { const o = v.filter((x) => x >= 0).sort((x, y) => x - y); return o.length ? o[o.length >> 1] : -1; };
    const sides: ((d: number, t: number) => [number, number])[] = [(d, t) => [t, d], (d, t) => [1 - d, t], (d, t) => [t, 1 - d], (d, t) => [d, t]];
    let n = 0;
    for (const f of sides) {
      const ins = med([0.2, 0.4, 0.6, 0.8].map((t) => at(q, ...f(0.1, t)))), out = med([0.2, 0.4, 0.6, 0.8].map((t) => { const a = at(q, ...f(-0.06, t)), b = at(q, ...f(-0.15, t)); return a < 0 || b < 0 ? -1 : Math.max(a, b); }));
      if (out < 0 || ins - out >= 0.08) n++;
    }
    return n >= 2;
  };
  // photo aspect of a seed candidate: a steep shot squashes a card up to ~2.5:1
  const seedLike = (q: Q) => { const a = (side(q, 1) + side(q, 3)) / (side(q, 0) + side(q, 2)); return a > 1.2 && a < 2.8; };

  // ---------- 2. seed: each candidate snapped at every distance in SNAPS, its best result that is card-shaped, bright and framed
  const seedCands: Card[] = [];
  for (const q0 of outlines(img).map((q) => order([...q])).filter(seedLike)) {
    const best = snapAll(q0, SNAPS).map(order).filter((q) => seedLike(q) && bright(q) && framed(q)).map((q) => ({ q, score: coverage(q).mean })).sort((a, b) => b.score - a.score)[0];
    if (best) seedCands.push(best);
  }
  trace?.({ kind: 'seeds', cands: seedCands });
  const seed = [...seedCands].sort((a, b) => b.score - a.score)[0];
  trace?.({ kind: 'seed', q: seed?.q ?? null });
  if (!seed) { const q = merge([]).map((c) => c.q); trace?.({ kind: 'done', quads: q }); return q.map((c) => c.map(([x, y]): Pt => [x / k, y / k])); }
  // ---------- 5. cards from the symbols (symbols.ts), checked against the grown ones: each side learns from the other
  function merge(grown: Card[]): Card[] {
    const depth = inkDepth(img), sy = symbolCards(img, depth);
    if (!sy.H || sy.rows < 2) return grown;
    // share of q inside c, on an 8x8 grid of points across q; `same`: of each in the other, the smaller
    const share = (q: Q, c: Q) => { let n = 0; for (let i = 0.5; i < 8; i++) for (let j = 0.5; j < 8; j++) { const u = i / 8, v = j / 8; if (inside(c, [(1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0]), (1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1])])) n++; } return n / 64; };
    const same = (a: Q, b: Q) => Math.min(share(a, b), share(b, a)), touch = (a: Q, b: Q) => share(a, b) > 0.2 || share(b, a) > 0.2;
    // the grown cards teach the card's size in symbol lengths (it differs between editions)
    let sc = sy.cards;
    const twin = grown.filter((c) => sc.some((q) => same(q, c.q) > 0.6));
    if (twin.length >= 3) {
      const d = twin.map((c) => { const p = map(sy.H!, c.q), a = (side(p, 0) + side(p, 2)) / 2, b = (side(p, 1) + side(p, 3)) / 2; return [Math.min(a, b), Math.max(a, b)]; });
      sc = sy.size(mid(d.map((x) => x[0])), mid(d.map((x) => x[1])));
    }
    // and what paper looks like: brightness of the ring inside the border; and a ring 15% in crosses few symbols
    const rs = (twin.length ? twin.map((c) => c.q) : sc).map(ring), rm = mid(rs);
    const inkOn = (q: Q) => {
      let n = 0, on = 0; const c = ctr(q);
      for (let k = 0; k < 4; k++) for (let u = 0.02; u < 1; u += 0.04) {
        const [x, y] = [0, 1].map((i) => Math.round(c[i] + (q[k][i] + (q[(k + 1) % 4][i] - q[k][i]) * u - c[i]) * 0.85));
        if (x >= 0 && y >= 0 && x < W && y < Hh) { n++; on += +(depth[y * W + x] > INK); }
      }
      return n ? on / n : 1;
    };
    const paper = (q: Q) => ring(q) > rm - 0.15 && inkOn(q) < 0.12;
    // a grown card goes only when a symbol card on paper lies there and none agrees with it
    const out = grown.filter((c) => { const near = sc.filter((q) => touch(q, c.q)); return !near.some(paper) || near.some((q) => same(q, c.q) > 0.75); });
    for (const q0 of sc) {
      if (!paper(q0) || out.some((c) => touch(q0, c.q))) continue;
      // onto the border where it shows
      const best = snapAll(q0, [2, 4, 6]).map((q) => ({ q, score: coverage(q).mean })).filter(({ q, score }) => score > 0.6 && same(q, q0) > 0.85).sort((a, b) => b.score - a.score)[0];
      out.push(best ?? { q: q0, score: 0 });
    }
    return out;
  }
  const H0 = fitH(seed.q, PLANE);
  if (!H0) { trace?.({ kind: 'done', quads: [] }); return []; } // a seed with coincident corners has no plane
  const cards: Card[] = [{ q: seed.q, score: seed.score }];
  let H: Mat3 = H0;

  // ---------- 3. grow
  const clash = (q: Q, ks: Card[]) => ks.some((c) => inside(c.q, ctr(q)) || inside(q, ctr(c.q)));
  // share of q inside c, on a 6x6 grid of points across q
  const cover = (q: Q, c: Q) => { let n = 0; for (let i = 0.5; i < 6; i++) for (let j = 0.5; j < 6; j++) { const u = i / 6, v = j / 6, x = (1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0]), y = (1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1]); if (inside(c, [x, y])) n++; } return n / 36; };
  const overlaps = (q: Q, ks = cards) => ks.reduce((n, c) => n + cover(q, c.q), 0) > 0.2; // summed: an outline half over two cards
  let ref = { a: CW, b: CH };
  // ---------- what this photo's cards teach (learn): how bright a card is, and the edge share of its weakest counted side, which
  // starts at ACC3, a prior that counts as 2 cards
  const M = { ring: -1, acc3: ACC3 };
  const learn = () => {
    const cut = mid(cards.map((c) => c.score)) * 0.9, sure = cards.filter((c) => c.score >= cut), n = sure.length;
    M.ring = mid(cards.map((c) => ring(c.q))) - 0.1;
    // about halfway between what a card shows and what a chance outline shows (the share of the photo within a pixel of an edge)
    const c0 = near.reduce((a, x) => a + x, 0) / near.length, third = mid(sure.map((c) => coverage(c.q).s.sort((x, y) => y - x)[2]));
    M.acc3 = Math.min(0.6, Math.max(0.3, (2 * ACC3 + n * (c0 + 0.45 * (third - c0))) / (2 + n)));
  };
  // shape difference from ref (the found cards' median short and long side on the plane): the largest of the side errors
  // and the corner error (4 degrees = 0.08)
  const shapeDev = (q: Q) => {
    const p = map(H, q), s = [0, 1, 2, 3].map((k) => side(p, k));
    const u0 = (s[0] + s[2]) / 2, v0 = (s[1] + s[3]) / 2, a = Math.min(u0, v0), b = Math.max(u0, v0);
    let ang = 0;
    for (let k = 0; k < 4; k++) { const o = p[k], u = p[(k + 3) % 4], v = p[(k + 1) % 4], x = [u[0] - o[0], u[1] - o[1]], y = [v[0] - o[0], v[1] - o[1]]; ang = Math.max(ang, Math.abs((Math.acos((x[0] * y[0] + x[1] * y[1]) / (Math.hypot(x[0], x[1]) * Math.hypot(y[0], y[1]))) * 180) / Math.PI - 90)); }
    return Math.max(Math.abs(a / ref.a - 1), Math.abs(b / ref.b - 1), ang / 50);
  };
  // a snapped outline off the shape prior: snapped 3 px once more, kept if that is card-shaped
  const fitQ = (snapped: Q) => {
    const q = order(snapped);
    if (shapeDev(q) <= TOL) return q;
    const s = order(snap(q, 3));
    return shapeDev(s) <= TOL ? s : q;
  };
  // enough outline on edges: the best 3 sides average ACC and none of them is under M.acc3 (the 4th can be the unseen edge to
  // a touching card; the shape prior holds it)
  const onEdges = (s: number[]) => { const s3 = [...s].sort((x, y) => y - x); return (s3[0] + s3[1] + s3[2]) / 3 >= ACC && s3[2] >= M.acc3; };
  // grown cards: about as bright as the found cards (a table that fills most of the
  // photo sits at the photo median, so speckled granite passes `bright` alone)
  const brightAsCards = (q: Q) => ring(q) > M.ring;
  // photo area and side ratio against the nearest found card's: early on the plane comes from the seed alone, so a half-card shape far off
  // (a card split in two, a strip of packaging, a deck's edge) can still map to card size on it
  const areaOk = (q: Q) => {
    const c = ctr(q), far = (k: Card) => Math.hypot(ctr(k.q)[0] - c[0], ctr(k.q)[1] - c[1]), n = cards.reduce((m, k) => (far(k) < far(m) ? k : m)).q;
    const asp = (x: Q) => { const u = (side(x, 0) + side(x, 2)) / 2, v = (side(x, 1) + side(x, 3)) / 2; return Math.min(u, v) / Math.max(u, v); };
    const r = Math.abs(area(q)) / Math.abs(area(n));
    return r > 0.65 && r < 1.6 && Math.abs(asp(q) / asp(n) - 1) < 0.25;
  };
  const why = (q: Q, cv: { s: number[] }) => (shapeDev(q) > TOL ? 'size' : !areaOk(q) ? 'area' : !brightAsCards(q) ? 'dark' : !onEdges(cv.s) ? 'edges' : overlaps(q) ? 'overlap' : '');
  // the flat photo's candidates that pass, best first
  const passing = (cands: Q[]) => {
    const ok: Card[] = [], rejected: { q: Q; why: string }[] = [];
    for (const q0 of cands) {
      if (clash(q0, cards)) continue; // already a card
      let top: Card | null = null, last = 'none';
      for (const s of snapAll(q0, SNAPS)) {
        const q = fitQ(s), cv = coverage(q), w = why(q, cv);
        if (w) { last = w; continue; }
        if (!top || cv.mean > top.score) top = { q, score: cv.mean };
      }
      if (top) ok.push(top); else rejected.push({ q: q0, why: last });
    }
    return { ok: ok.sort((a, b) => b.score - a.score), rejected };
  };
  // every card a CW x CH rectangle on the plane at its current centre (the seed's corners fix the frame), its corners
  // weighted by its outline score squared, so a doubtful outline pulls the perspective less
  const refit = () => {
    const src: Pt[] = [], dst: Pt[] = [], w: number[] = [];
    cards.forEach((c, i) => { const t = i === 0 ? PLANE : rect(ctr(map(H, c.q))); c.q.forEach((p, k) => { src.push(p); dst.push(t[k]); w.push(c.score ** 2); }); });
    H = fitH(src, dst, w) ?? H;
  };
  // a found card's median area on the flat photo (px)
  const cardPx2 = (f: { back: Mat3 }) => { const u = [[0, 0], [100, 0], [100, 100], [0, 100]] as Q, B = fitH(map(f.back, u), u); return B ? mid(cards.map((c) => Math.abs(area(map(B, c.q))))) : 0; };
  for (let it = 0; it < 40; it++) {
    const med = (v: number[]) => [...v].sort((x, y) => x - y)[v.length >> 1];
    const d = cards.map((c) => { const p = map(H, c.q), a = (side(p, 0) + side(p, 2)) / 2, b = (side(p, 1) + side(p, 3)) / 2; return [Math.min(a, b), Math.max(a, b)]; });
    ref = { a: med(d.map((x) => x[0])), b: med(d.map((x) => x[1])) };
    learn();
    // the flat photo: a card about SHIFT_SCALE times as wide as in the photo (400-1600 px); a degenerate perspective gives none
    const P = map(H, [[0, 0], [W, 0], [W, Hh], [0, Hh]]);
    const ext = Math.max(Math.max(...P.map((p) => p[0])) - Math.min(...P.map((p) => p[0])), Math.max(...P.map((p) => p[1])) - Math.min(...P.map((p) => p[1])));
    const cardPx = med(cards.map((c) => Math.min(side(c.q, 0), side(c.q, 1))));
    let flat: ReturnType<typeof planeWarp> = null;
    try { if (isFinite(ext)) flat = planeWarp(img, H, Math.min(1600, Math.max(400, (SHIFT_SCALE * ext * cardPx) / CW))); } catch { flat = null; }
    if (!flat) break;
    const flatCands = outlines(flat, undefined, { cardArea: cardPx2(flat) }).map((q) => [...q]), cands = flatCands.map((q) => order(map(flat!.back, q)));
    trace?.({ kind: 'shift', flat, cands, flatCands });
    const { ok, rejected } = passing(cands);
    const add: Card[] = [];
    for (const c of ok) if (!overlaps(c.q, add)) add.push(c); // one batch: two outlines half over the same card
    trace?.({ kind: 'check', added: add.map((c) => c.q), rejected });
    if (!add.length) break;
    cards.push(...add);
    refit();
  }
  // cards off the grid (turned on their own, scattered): the seed candidates that lie on edges, over no found card
  const loose: Q[] = [];
  for (const c of seedCands) {
    if (!onEdges(coverage(c.q).s) || clash(c.q, cards) || !areaOk(c.q)) continue; // areaOk: a strip of packaging, half a card
    cards.push(c); loose.push(c.q);
  }
  trace?.({ kind: 'loose', added: loose });
  const quads = merge(cards).map((c) => c.q.map(([x, y]): Pt => [x / k, y / k]));
  trace?.({ kind: 'done', quads });
  return quads;
}
