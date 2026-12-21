// Card outlines by growing from one sure card. Pure: ImageData-shaped pixels in, quads (image px, short side first) out.
//
// 1. Work at 800 px. Canny edges (blur 1, the top 10% of edge strength), also thickened 1 px (`near`, for snapping and
//    scoring) and 6 px (`wide`, for ranking rough guesses).
// 2. Seed: candidates of three finders (the region detector `outlines`, white blobs, cards built around rows of symbols),
//    each snapped to the edges; the best outline that is card-shaped, bright inside and framed (darker outside on 2+
//    sides) is the first card. It gives the table's perspective H: photo -> plane, a card = 100 x 155 on the plane.
// 3. Grow, one step: warp the photo flat with H, run `outlines` on it, map its candidates back and snap them; every one
//    that passes is added, best first, no overlaps. When none passes, guess one grid step past each pair of found cards
//    (the 8 neighbours while there is only one card), rank 75 poses per guess on `wide`, snap the best 6. Then refit H
//    (least squares over every card, each a 100 x 155 rectangle on the plane, weighted by its outline score squared).
// Pass: the best 3 sides average 0.55 on edges and none is under 0.4; bright inside; no overlap; the shape prior (within
// 8% of the found cards' median size, 4 degrees at a corner; else a found-card-sized rectangle fitted to the edges).
import { apply, area, convexHull, homography, minAreaRect, type Mat3, type Pt } from './geom.ts';
import { outlines } from './outline.ts';
import { select } from './select.ts';
import type { Img } from './photo.ts';

type Q = Pt[];
type Card = { q: Q; score: number };
type Hit = Card & { R: number; k: number };
const CW = 100, CH = 155; // a card on the plane (short side first)
const PLANE: Q = [[0, 0], [CW, 0], [CW, CH], [0, CH]];
const WORK = 800, CANNY_Q = 0.9, CANNY_LO = 0.75, LO_MIN = 0.75, SIGMA = 1, ACC = 0.55, SNAPS = [2, 4, 6, 9, 12], WIDE = 6, GAP_TOP = 6, SHIFT_SCALE = 0.5;

// a step of the run, for illustration (the demo page draws them)
export type Step =
  | { kind: 'work'; img: Img; k: number }
  | { kind: 'edges'; edges: Uint8Array }
  | { kind: 'seeds'; cands: { q: Q; by: string; score: number }[] }
  | { kind: 'seed'; q: Q | null }
  | { kind: 'shift'; flat: Img; cands: Q[]; flatCands: Q[] }
  | { kind: 'check'; added: Q[]; rejected: { q: Q; why: string }[] }
  | { kind: 'gap'; guesses: Q[]; added: Q | null }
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
// a card on the plane centred at c, turned by ang radians
const rect = ([cx, cy]: Pt, ang = 0): Q => { const c = Math.cos(ang), s = Math.sin(ang); return PLANE.map(([x, y]) => { const u = x - CW / 2, v = y - CH / 2; return [cx + u * c - v * s, cy + u * s + v * c] as Pt; }); };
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

// Fallback for photos the grow finder cannot seed (cards the same white as the table, so no outline of its own): the cells
// that edges at lower cuts enclose. A card's inside minus its symbols is one such cell: card-shaped, mostly rectangle, about
// the median cell's size. The best cut (most cells) wins; cells over a found card are dropped.
const CELL_Q = [0.7, 0.5, 0.3], CELL_N = 6, CELL_R = [1, 2, 3];
function cellCards(full: Img): Q[] {
  const k = Math.min(1, WORK / Math.max(full.width, full.height)), img = k < 1 ? shrink(full, Math.round(full.width * k), Math.round(full.height * k)) : full;
  const W = img.width, Hh = img.height, grey = greyOf(img);
  let best: Q[] = [];
  for (const [cq, rad] of CELL_Q.flatMap((c) => CELL_R.map((r) => [c, r] as const))) {
    const edges = canny(grey, W, Hh, cq), wall = new Uint8Array(W * Hh), lab = new Uint8Array(W * Hh), cells: { q: Q; a: number }[] = [];
    edges.forEach((on, i) => { if (on) for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) { const j = i + dy * W + dx; if (Math.abs(dx) + Math.abs(dy) <= rad && j >= 0 && j < W * Hh) wall[j] = 1; } });
    for (let s0 = 0; s0 < W * Hh; s0++) {
      if (wall[s0] || lab[s0]) continue;
      const st = [s0], px: Pt[] = []; lab[s0] = 1;
      while (st.length) {
        const p = st.pop()!, x = p % W, y = (p - x) / W; px.push([x, y]);
        for (const q of [p + 1, p - 1, p + W, p - W]) if (q >= 0 && q < W * Hh && !wall[q] && !lab[q] && Math.abs((q % W) - x) <= 1) { lab[q] = 1; st.push(q); }
      }
      if (px.length < 0.015 * W * Hh || px.length > 0.2 * W * Hh) continue;
      const r = order(minAreaRect(convexHull(px)).corners), a = Math.abs(area(r)), asp = Math.min(side(r, 0), side(r, 1)) / Math.max(side(r, 0), side(r, 1));
      if (px.length / a > 0.6 && asp > 0.5 && asp < 0.85) cells.push({ q: r, a });
    }
    const med = cells.map((c) => c.a).sort((x, y) => x - y)[cells.length >> 1], got: Q[] = [];
    for (const c of cells) if (c.a > 0.6 * med && c.a < 1.6 * med && !got.some((g) => inside(g, ctr(c.q)) || inside(c.q, ctr(g)))) got.push(c.q);
    if (got.length > best.length) best = got;
  }
  return best.map((q) => q.map(([x, y]): Pt => [x / k, y / k]));
}

export function findCards(full: Img, trace?: (s: Step) => void): Q[] {
  const out = find(full, trace);
  if (out.length >= CELL_N) return out;
  const extra = cellCards(full).filter((c) => !out.some((g) => inside(g, ctr(c)) || inside(c, ctr(g))));
  return [...out, ...extra];
}
function find(full: Img, trace?: (s: Step) => void): Q[] {
  // ---------- 1. the 800 px photo and its edges
  const k = Math.min(1, WORK / Math.max(full.width, full.height));
  const img = k < 1 ? shrink(full, Math.round(full.width * k), Math.round(full.height * k)) : full;
  const W = img.width, Hh = img.height, grey = greyOf(img), medLum = select(grey, grey.length >> 1);
  trace?.({ kind: 'work', img, k });
  const edges = canny(grey, W, Hh);
  trace?.({ kind: 'edges', edges });
  // the edge masks: `near` (edges +-1 px) and `wide` (edges +-WIDE px, both axes)
  const masks = (e: Uint8Array): { near: Uint8Array<ArrayBuffer>; wide: Uint8Array<ArrayBuffer> } => {
    const n = new Uint8Array(W * Hh), row = new Uint8Array(W * Hh), w = new Uint8Array(W * Hh);
    e.forEach((on, i) => { if (on) for (const d of [0, -1, 1, -W, W]) if (i + d >= 0 && i + d < W * Hh) n[i + d] = 1; });
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) if (e[y * W + x]) for (let d = Math.max(0, x - WIDE); d <= Math.min(W - 1, x + WIDE); d++) row[y * W + d] = 1;
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) if (row[y * W + x]) for (let d = Math.max(0, y - WIDE); d <= Math.min(Hh - 1, y + WIDE); d++) w[d * W + x] = 1;
    return { near: n, wide: w };
  };
  let { near, wide } = masks(edges);
  const hiMasks = { near, wide };
  let loMasks: ReturnType<typeof masks> | null = null; // built on the first stall: weak card borders on a pale table

  // share of each side (its middle 80%) on the edge mask m
  const coverage = (q: Q, m = near) => {
    let sum = 0, min = 1; const ss: number[] = [];
    for (let k = 0; k < 4; k++) {
      const [x0, y0] = q[k], [x1, y1] = q[(k + 1) % 4], L = Math.max(4, Math.round(side(q, k)));
      let on = 0, n = 0;
      const sa = Math.round(0.1 * L), sb = 0.9 * L, X = (s: number) => Math.round(x0 + ((x1 - x0) * s) / L), Y = (s: number) => Math.round(y0 + ((y1 - y0) * s) / L);
      if (Math.min(X(sa), X(sb)) >= 0 && Math.min(Y(sa), Y(sb)) >= 0 && Math.max(X(sa), X(sb)) < W && Math.max(Y(sa), Y(sb)) < Hh) { for (let s = sa; s <= sb; s++) { n++; on += m[Y(s) * W + X(s)]; } } // monotone in s: all inside
      else for (let s = sa; s <= sb; s++) { const x = X(s), y = Y(s); n++; if (x >= 0 && y >= 0 && x < W && y < Hh && m[y * W + x]) on++; }
      const c = n ? on / n : 0; sum += c; min = Math.min(min, c); ss.push(c);
    }
    return { mean: sum / 4, min, s: ss };
  };
  // each side: the line (offset within R px, turn within 3 degrees) with the most edge pixels; corners = crossings; twice.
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
  // q snapped at each radius in Rs. Lines are counted once per start quad, at the largest radius starting from it (the
  // first step for all; the second for radii whose first step gave the same quad): the same lines as one radius at a time
  const snapAll = (q: Q, Rs: number[]): Q[] => {
    const first = sideCounts(q, Math.max(...Rs)), q1s = Rs.map((R) => snapStep(first, R));
    const key = (x: Q | null) => (x ? x.map((p) => p.join()).join(';') : ''), top = new Map<string, number>(), counts = new Map<string, ReturnType<typeof sideCounts>>();
    Rs.forEach((R, i) => { const k = key(q1s[i]); top.set(k, Math.max(top.get(k) ?? 0, R)); });
    return Rs.map((R, i) => {
      const q1 = q1s[i];
      if (!q1) return q;
      const k = key(q1);
      if (!counts.has(k)) counts.set(k, sideCounts(q1, top.get(k)!));
      return snapStep(counts.get(k)!, R) ?? q1;
    });
  };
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

  // ---------- 2. seed finders
  const NX = [1, -1, 0, 0], NY = [0, 0, 1, -1]; // right, left, down, up
  const regions = (mask: Uint8Array, minA: number, maxA: number): Pt[][] => {
    const lab = new Uint8Array(W * Hh), out: Pt[][] = [];
    for (let s0 = 0; s0 < W * Hh; s0++) {
      if (!mask[s0] || lab[s0]) continue;
      const st = [s0], px: Pt[] = []; lab[s0] = 1;
      while (st.length) { const p = st.pop()!, x = p % W, y = (p - x) / W; px.push([x, y]); for (let k = 0; k < 4; k++) { const X = x + NX[k], Y = y + NY[k], q = Y * W + X; if (X >= 0 && Y >= 0 && X < W && Y < Hh && mask[q] && !lab[q]) { lab[q] = 1; st.push(q); } } }
      if (px.length >= minA && px.length <= maxA) out.push(px);
    }
    return out;
  };
  const SEEDS: [string, () => Q[]][] = [
    // the region detector (outline.ts); also the finder on the flat photo. First, so it wins ties
    ['outlines', () => outlines(img).map((q) => order([...q]))],
    // bright, grey regions (card white) of card size; each one's smallest rectangle
    ['white blobs', () => {
      const d = img.data, N = W * Hh, L = new Float32Array(N), m = new Uint8Array(N);
      for (let i = 0; i < N; i++) L[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
      const top = select(L, Math.floor(N * 0.95));
      for (let i = 0; i < N; i++) { const mx = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]), mn = Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); m[i] = L[i] > 0.8 * top && (mx - mn) / (mx || 1) < 0.25 ? 1 : 0; }
      return regions(m, 0.004 * W * Hh, 0.2 * W * Hh).map((px) => order(minAreaRect(convexHull(px)).corners));
    }],
    // cards around their symbols, for touching cards whose own outline is not closed: areas enclosed by edges of symbol
    // size, in rows of 1-3 alike symbols side by side; a card around each row (short side along the symbol, width =
    // symbol length / 0.64, at 0.85 / 1 / 1.15 times that, long side 1.4-2.1 times the width)
    ['symbol rows', () => symRows(Uint8Array.from(wallOf(), (v) => 1 - v))],
  ];
  function wallOf() {
    const wall = new Uint8Array(W * Hh);
    edges.forEach((on, i) => { if (on) for (const d of [0, -1, 1, -W, W]) if (i + d >= 0 && i + d < W * Hh) wall[i + d] = 1; });
    return wall;
  }
  function inkMask() {
    const d = img.data, N = W * Hh, m = new Uint8Array(N), o = new Uint8Array(N);
    for (let i = 0; i < N; i++) { const mx = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]), mn = Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); m[i] = (mx - mn) / 255 > 0.25 || grey[i] < 0.5 * medLum ? 1 : 0; }
    for (let t = 0; t < 2; t++) {
      for (let y = 1; y < Hh - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; o[i] = m[i - 1] || m[i + 1] || m[i - W] || m[i + W] || m[i] ? 1 : 0; }
      m.set(o);
    }
    return o;
  }
  function symRows(mask: Uint8Array, one = false): Q[] {
      // direction from the pixels' principal axis (a diamond's smallest rectangle can sit at 45 degrees), size from the extent along and across it
      const syms = regions(mask, 0.0008 * W * Hh, 0.05 * W * Hh).map((px) => {
        let mx = 0, my = 0; for (const [x, y] of px) { mx += x; my += y; } mx /= px.length; my /= px.length;
        let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of px) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
        const t = 0.5 * Math.atan2(2 * sxy, sxx - syy), u = [Math.cos(t), Math.sin(t)];
        let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (const [x, y] of px) { const a = (x - mx) * u[0] + (y - my) * u[1], b = -(x - mx) * u[1] + (y - my) * u[0]; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
        const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
        return { c: [mx + ca * u[0] - cb * u[1], my + ca * u[1] + cb * u[0]] as Pt, u, l: a1 - a0 + 1, w: b1 - b0 + 1 };
      }).filter((m) => m.l / m.w > 1.4 && m.l / m.w < 2.8);
      // neighbours: alike size and turn, beside each other across the long axis (1.2-2.0 widths), not offset along it
      const nb = syms.map((m) => syms.filter((o) => {
        if (o === m || Math.abs(o.l / m.l - 1) > 0.2 || Math.abs(m.u[0] * o.u[1] - m.u[1] * o.u[0]) > 0.2) return false;
        const dx = o.c[0] - m.c[0], dy = o.c[1] - m.c[1], along = Math.abs(dx * m.u[0] + dy * m.u[1]), across = Math.abs(-dx * m.u[1] + dy * m.u[0]);
        return along < 0.25 * m.l && across > 1.2 * m.w && across < 2.0 * m.w;
      }));
      const out: Q[] = [], centres: Pt[] = [];
      syms.forEach((m, i) => {
        // the row's centre: the middle symbol of 3, the middle of 2 (only from the left one of the pair), or a lone symbol
        let c: Pt | null = null;
        if (nb[i].length >= 2) c = m.c;
        else if (nb[i].length === 1) { const o = nb[i][0]; if (nb[syms.indexOf(o)].length === 1 && (o.c[0] > m.c[0] || (o.c[0] === m.c[0] && o.c[1] > m.c[1]))) c = [(m.c[0] + o.c[0]) / 2, (m.c[1] + o.c[1]) / 2]; }
        else c = m.c;
        if (!c || centres.some((p) => Math.hypot(p[0] - c![0], p[1] - c![1]) < 0.5 * m.w)) return;
        centres.push(c);
        const n = [-m.u[1], m.u[0]];
        for (const kk of one ? [1] : [0.85, 1, 1.15]) for (const r of one ? [1.55] : [1.4, 1.6, 1.85, 2.1]) {
          const S = (kk * m.l) / 0.64, L = r * S;
          out.push(order([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [c![0] + (a * S * m.u[0]) / 2 + (b * L * n[0]) / 2, c![1] + (a * S * m.u[1]) / 2 + (b * L * n[1]) / 2] as Pt)));
        }
      });
      return out;
  }
  // Last resort when fewer than CELL_N cards are found (pale cards on a pale table: no seed passes the brightness and frame
  // checks): one card per row of ink symbols, at the symbol-to-card ratio of a SET card, not over a found card
  // card paper is grey-white: most of 25 points inside have little colour (wood, felt and fabric do)
  const grey_ = (q: Q) => {
    let n = 0;
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
      const x = Math.round(q[0][0] + (q[1][0] - q[0][0]) * (0.1 + 0.2 * i) + (q[3][0] - q[0][0]) * (0.1 + 0.2 * j)), y = Math.round(q[0][1] + (q[1][1] - q[0][1]) * (0.1 + 0.2 * i) + (q[3][1] - q[0][1]) * (0.1 + 0.2 * j));
      if (x < 0 || y < 0 || x >= W || y >= Hh) continue;
      const o = (y * W + x) * 4, mx = Math.max(img.data[o], img.data[o + 1], img.data[o + 2]), mn = Math.min(img.data[o], img.data[o + 1], img.data[o + 2]);
      if ((mx - mn) / (mx || 1) < 0.2) n++;
    }
    return n >= 11;
  };
  const inkCards = (have: Q[], over?: (q: Q, ks: Card[]) => boolean): Q[] => {
    const got: Card[] = [], ink = inkMask();
    // a card's border crosses no symbol
    const clean = (q: Q) => { let n = 0, on = 0; for (let k = 0; k < 4; k++) for (let t = 0; t < 1; t += 0.02) { const x = Math.round(q[k][0] + (q[(k + 1) % 4][0] - q[k][0]) * t), y = Math.round(q[k][1] + (q[(k + 1) % 4][1] - q[k][1]) * t); if (x >= 0 && y >= 0 && x < W && y < Hh) { n++; on += ink[y * W + x]; } } return on < 0.03 * n; };
    for (const q of symRows(ink, true).map(order)) {
      const ks = [...have.map((h) => ({ q: h, score: 1 })), ...got];
      if (bright(q) && grey_(q) && clean(q) && !(over ? over(q, ks) : ks.some((c) => inside(c.q, ctr(q)) || inside(q, ctr(c.q))))) got.push({ q, score: 0 });
    }
    return got.map((c) => c.q);
  };
  // each candidate snapped at every distance in SNAPS: its best result that is card-shaped, bright and framed (symbol rows
  // skips framed: its cards touch, or lie on a light table)
  const seedCands: { q: Q; by: string; score: number }[] = [];
  for (const [by, find] of SEEDS) {
    let raw = find().filter(seedLike);
    // symbol rows makes 12 guesses per row: only the 12 best on the widened edges are snapped
    if (by === 'symbol rows') raw = raw.map((q) => ({ q, s: coverage(q, wide).mean })).sort((a, b) => b.s - a.s).slice(0, 12).map((x) => x.q);
    for (const q0 of raw) {
      const best = snapAll(q0, SNAPS).map(order).filter((q) => seedLike(q) && bright(q) && (by === 'symbol rows' || framed(q))).map((q) => ({ q, score: coverage(q).mean })).sort((a, b) => b.score - a.score)[0];
      if (best) seedCands.push({ ...best, by });
    }
  }
  trace?.({ kind: 'seeds', cands: seedCands });
  const seed = [...seedCands].sort((a, b) => b.score - a.score)[0];
  trace?.({ kind: 'seed', q: seed?.q ?? null });
  if (!seed) { const q = inkCards([]); trace?.({ kind: 'done', quads: q }); return q.map((c) => c.map(([x, y]): Pt => [x / k, y / k])); }
  const H0 = fitH(seed.q, PLANE), Hi0 = fitH(PLANE, seed.q);
  if (!H0 || !Hi0) { trace?.({ kind: 'done', quads: [] }); return []; } // a seed with coincident corners has no plane
  const cards: Card[] = [{ q: seed.q, score: seed.score }];
  let H: Mat3 = H0, Hinv: Mat3 = Hi0;

  // ---------- 3. grow
  const clash = (q: Q, ks: Card[]) => ks.some((c) => inside(c.q, ctr(q)) || inside(q, ctr(c.q)));
  // share of q inside c, on a 6x6 grid of points across q: a guess half over two cards has neither centre inside either
  const cover = (q: Q, c: Q) => { let n = 0; for (let i = 0.5; i < 6; i++) for (let j = 0.5; j < 6; j++) { const u = i / 6, v = j / 6, x = (1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0]), y = (1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1]); if (inside(c, [x, y])) n++; } return n / 36; };
  const overlaps = (q: Q, ks = cards) => clash(q, ks) || ks.reduce((n, c) => n + cover(q, c.q), 0) > 0.2 || ks.some((c) => cover(c.q, q) > 0.2); // q's share summed: a guess between two cards
  let ref = { a: CW, b: CH };
  // shape difference from ref (the found cards' median short and long side on the plane): the largest of side errors,
  // opposite-side mismatch and corner error (4 degrees = 0.08)
  const shapeDev = (q: Q) => {
    const p = map(H, q), s = [0, 1, 2, 3].map((k) => side(p, k));
    let a = (s[0] + s[2]) / 2, b = (s[1] + s[3]) / 2, sk = [Math.abs(s[0] - s[2]), Math.abs(s[1] - s[3])];
    if (a > b) { [a, b] = [b, a]; sk = [sk[1], sk[0]]; }
    let ang = 0;
    for (let k = 0; k < 4; k++) { const o = p[k], u = p[(k + 3) % 4], v = p[(k + 1) % 4], x = [u[0] - o[0], u[1] - o[1]], y = [v[0] - o[0], v[1] - o[1]]; ang = Math.max(ang, Math.abs((Math.acos((x[0] * y[0] + x[1] * y[1]) / (Math.hypot(x[0], x[1]) * Math.hypot(y[0], y[1]))) * 180) / Math.PI - 90)); }
    return Math.max(Math.abs(a / ref.a - 1), Math.abs(b / ref.b - 1), sk[0] / ref.a, sk[1] / ref.b, ang / 50);
  };
  // a ref-sized rectangle on the plane at the outline's centre and turn, moved and turned (pattern search) to the most
  // outline on edges: first on `wide` (a slope to climb from a few px off), then on `near`
  const rigid = (q: Q): Q => {
    const p = map(H, q), c = ctr(p), k = side(p, 0) < side(p, 1) ? 0 : 1, rr = (x: number, y: number, t: number) => { const cs = Math.cos(t), sn = Math.sin(t); return order(map(Hinv, [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const U = (u * ref.a) / 2, V = (v * ref.b) / 2; return [x + U * cs - V * sn, y + U * sn + V * cs] as Pt; }))); };
    let x = c[0], y = c[1], t = Math.atan2(p[k + 1][1] - p[k][1], p[k + 1][0] - p[k][0]);
    for (const m of [wide, near]) {
      let best = coverage(rr(x, y, t), m).mean, st = 4, an = (1.5 * Math.PI) / 180;
      while (st >= 0.5) {
        let moved = false;
        for (const [dx, dy, da] of [[st, 0, 0], [-st, 0, 0], [0, st, 0], [0, -st, 0], [0, 0, an], [0, 0, -an]]) { const v = coverage(rr(x + dx, y + dy, t + da), m).mean; if (v > best) { best = v; x += dx; y += dy; t += da; moved = true; } }
        if (!moved) { st /= 2; an /= 2; }
      }
    }
    return rr(x, y, t);
  };
  // snapped at R; off the shape prior: the rigid rectangle, then a 3 px snap, kept if still card-shaped
  // memo: radii often snap to the same quad; cleared when H or ref changes (each grow step)
  const fitMemo = new Map<string, Q>();
  const fitQ = (snapped: Q) => {
    const key = snapped.join(), m = fitMemo.get(key);
    if (m) return m;
    const q = order(snapped);
    if (shapeDev(q) <= 0.08) { fitMemo.set(key, q); return q; }
    const r = rigid(q), s2 = order(snap(r, 3)), out = shapeDev(s2) <= 0.08 ? s2 : r;
    fitMemo.set(key, out);
    return out;
  };
  // enough outline on edges: the best 3 sides average ACC and none of them is under 0.4 (the 4th can be the unseen edge to
  // a touching card; the shape prior holds it)
  const onEdges = (s: number[]) => { const s3 = [...s].sort((x, y) => y - x); return (s3[0] + s3[1] + s3[2]) / 3 >= ACC && s3[2] >= 0.4; };
  // grown cards: also above halfway from the photo median to the found cards' median ring (a table that fills most of the
  // photo sits at the photo median, so speckled granite passes `bright` alone)
  const brightAsCards = (q: Q) => { const r = cards.map((c) => ring(c.q)).sort((x, y) => x - y); return ring(q) > (medLum + r[r.length >> 1]) / 2; };
  // photo area and side ratio against the nearest found card's: early on the plane comes from the seed alone, so a half-card shape far off
  // (a card split in two, a strip of packaging, a deck's edge) can still map to card size on it
  const areaOk = (q: Q, lo = 0.65) => { const c = ctr(q); let n = cards[0]; for (const k of cards) if (Math.hypot(ctr(k.q)[0] - c[0], ctr(k.q)[1] - c[1]) < Math.hypot(ctr(n.q)[0] - c[0], ctr(n.q)[1] - c[1])) n = k; const r = Math.abs(area(q)) / Math.abs(area(n.q)), asp = (x: Q) => { const u = (side(x, 0) + side(x, 2)) / 2, v = (side(x, 1) + side(x, 3)) / 2; return Math.min(u, v) / Math.max(u, v); }; const as = cards.map((k) => asp(k.q)).sort((x, y) => x - y), md = as[as.length >> 1]; return r > lo && r < 1.6 && (Math.abs(asp(q) / asp(n.q) - 1) < 0.25 || Math.abs(asp(q) / md - 1) < 0.15); }; // the nearest card can itself be a skewed fit: the median aspect is the second witness
  const why = (q: Q, cv: { s: number[] }, tol = 0.08) => (shapeDev(q) > tol ? 'size' : !areaOk(q) ? 'area' : !brightAsCards(q) ? 'dark' : !onEdges(cv.s) ? 'edges' : overlaps(q) ? 'overlap' : '');
  // the flat photo's candidates that pass, best first
  const passing = (cands: Q[]) => {
    const ok: Hit[] = [], rejected: { q: Q; why: string }[] = [];
    for (const q0 of cands) {
      if (clash(q0, cards)) continue; // already a card
      let top: Hit | null = null, last = 'none';
      const sn = snapAll(q0, SNAPS);
      for (const [i, R] of SNAPS.entries()) {
        const q = fitQ(sn[i]), cv = coverage(q), w = why(q, cv);
        if (w) { last = w; continue; }
        if (!top || cv.mean > top.k) top = { q, score: cv.mean, R, k: cv.mean };
      }
      if (top) ok.push(top); else rejected.push({ q: q0, why: last });
    }
    return { ok: ok.sort((a, b) => b.k - a.k), rejected };
  };
  // guesses for the next card's centre on the plane: one step past each pair of found cards one step apart (0.9-1.8
  // cards); while only one card is found, its 8 neighbours at 1.12 cards. Not outside the photo, on a card, or repeated
  const guesses = () => {
    const cs = cards.map((c) => ctr(map(H, c.q))), out: Pt[] = [], keep: Pt[] = [];
    for (let i = 0; i < cs.length; i++) for (let j = 0; j < cs.length; j++) {
      if (i === j) continue;
      const v = [cs[j][0] - cs[i][0], cs[j][1] - cs[i][1]], d = Math.hypot(v[0] / CW, v[1] / CH);
      if (d >= 0.9 && d <= 1.8) out.push([cs[j][0] + v[0], cs[j][1] + v[1]]);
    }
    if (cs.length === 1) for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) out.push([cs[0][0] + i * 1.12 * CW, cs[0][1] + j * 1.12 * CH]);
    for (const g of out) {
      const [x, y] = apply(Hinv, g[0], g[1]);
      if (!(x > 0 && y > 0 && x < W && y < Hh)) continue;
      if (cs.some((c) => Math.abs(c[0] - g[0]) < 0.6 * CW && Math.abs(c[1] - g[1]) < 0.6 * CH)) continue;
      if (keep.some((h) => Math.hypot(h[0] - g[0], h[1] - g[1]) < 0.3 * CW)) continue;
      keep.push(g);
    }
    return keep;
  };
  // each guess: 75 poses (+-20 / +-30 plane units, turn -10 / 0 / 10 degrees) ranked on `wide`, the best GAP_TOP snapped
  const fillGap = (gs: Pt[]): Hit | null => {
    let best: Hit | null = null;
    for (const g of gs) {
      const poses: { q: Q; s: number }[] = [];
      for (let dx = -20; dx <= 20; dx += 10) for (let dy = -30; dy <= 30; dy += 15) for (const a of [-10, 0, 10]) {
        const q = order(map(Hinv, rect([g[0] + dx, g[1] + dy], (a * Math.PI) / 180)));
        if (!q.some(([x, y]) => x < -5 || y < -5 || x > W + 5 || y > Hh + 5)) poses.push({ q, s: coverage(q, wide).mean });
      }
      for (const { q: q0 } of poses.sort((p, r) => r.s - p.s).slice(0, GAP_TOP)) {
        const sn = snapAll(q0, SNAPS);
        for (const [j, R] of SNAPS.entries()) {
          const q = fitQ(sn[j]), cv = coverage(q);
          if (why(q, cv) || !areaOk(q, 0.75) || (best && cv.mean <= best.k)) continue;
          best = { q, score: cv.mean, R, k: cv.mean };
        }
      }
    }
    return best;
  };
  // every card a CW x CH rectangle on the plane at its current centre (the seed's corners fix the frame), its corners
  // weighted by its outline score squared, so a doubtful outline pulls the perspective less
  const refit = () => {
    const src: Pt[] = [], dst: Pt[] = [], w: number[] = [];
    cards.forEach((c, i) => { const t = i === 0 ? PLANE : rect(ctr(map(H, c.q))); c.q.forEach((p, k) => { src.push(p); dst.push(t[k]); w.push(c.score ** 2); }); });
    const F = fitH(src, dst, w), B = fitH(dst, src, w);
    if (F && B) { H = F; Hinv = B; }
  };
  for (let it = 0; it < 40; it++) {
    const med = (v: number[]) => [...v].sort((x, y) => x - y)[v.length >> 1];
    const d = cards.map((c) => { const p = map(H, c.q), a = (side(p, 0) + side(p, 2)) / 2, b = (side(p, 1) + side(p, 3)) / 2; return [Math.min(a, b), Math.max(a, b)]; });
    ref = { a: med(d.map((x) => x[0])), b: med(d.map((x) => x[1])) };
    fitMemo.clear();
    // the flat photo: a card about SHIFT_SCALE times as wide as in the photo (400-1600 px); a degenerate perspective gives none
    const P = map(H, [[0, 0], [W, 0], [W, Hh], [0, Hh]]);
    const ext = Math.max(Math.max(...P.map((p) => p[0])) - Math.min(...P.map((p) => p[0])), Math.max(...P.map((p) => p[1])) - Math.min(...P.map((p) => p[1])));
    const cardPx = med(cards.map((c) => Math.min(side(c.q, 0), side(c.q, 1))));
    let flat: ReturnType<typeof planeWarp> = null;
    try { if (isFinite(ext)) flat = planeWarp(img, H, Math.min(1600, Math.max(400, (SHIFT_SCALE * ext * cardPx) / CW))); } catch { flat = null; }
    if (!flat) break;
    const flatCands = outlines(flat).map((q) => [...q]), cands = flatCands.map((q) => order(map(flat!.back, q)));
    trace?.({ kind: 'shift', flat, cands, flatCands });
    const { ok, rejected } = passing(cands);
    const add: Hit[] = [];
    for (const c of ok) if (!overlaps(c.q, add)) add.push(c); // one batch: two outlines half over the same card
    trace?.({ kind: 'check', added: add.map((c) => c.q), rejected });
    if (!add.length) {
      const gs = guesses();
      let c = fillGap(gs);
      if (!c) { // weak borders: the same search on a lower-threshold edge map (CANNY_LO), masks swapped for this call only
        loMasks ??= masks(canny(grey, W, Hh, CANNY_LO));
        ({ near, wide } = loMasks); fitMemo.clear();
        try { c = fillGap(gs); if (c && coverage(c.q).mean < LO_MIN) c = null; } finally { ({ near, wide } = hiMasks); fitMemo.clear(); }
        if (c) c = { ...c, score: coverage(c.q).mean }; // later steps score on the normal map
      }
      // the region detector's outline at the guess's centre (what a tap finds), when it passes and lies more on edges: a
      // guess snapped from a pose can keep a fraction of a card of table
      const [t] = c ? outlines(img, { p: ctr(c.q), known: cards.map((o) => o.q) }) : [], tq = t && order(t as Q), tv = tq && coverage(tq);
      if (c && tq && tv && !why(tq, tv, 0.15) && tv.mean > c.k) Object.assign(c, { q: tq, score: tv.mean, k: tv.mean });
      trace?.({ kind: 'gap', guesses: gs.map((g) => order(map(Hinv, rect(g)))), added: c?.q ?? null });
      if (!c) break;
      add.push(c);
    }
    for (const c of add) cards.push({ q: c.q, score: c.score });
    refit();
  }
  // cards off the grid (turned on their own, scattered): the region detector's seed candidates that lie on edges. One
  // overlapping cards is kept only if it is about the seed's size and each card it overlaps is under 0.7 of it (part of a
  // card, grown with a perspective that holds near the seed only); those are dropped
  const loose: Q[] = [], qa = (q: Q) => Math.abs(area(q)), A0 = qa(seed.q);
  for (const c of seedCands) {
    if (c.by !== 'outlines' || !onEdges(coverage(c.q).s)) continue;
    const a = qa(c.q), hit = cards.filter((k) => clash(c.q, [k]));
    if (!hit.length && !areaOk(c.q)) continue; // a strip of packaging, half a card
    if (hit.length && (a < 0.7 * A0 || a > 1.4 * A0 || hit.some((k) => qa(k.q) >= 0.7 * a))) continue;
    for (const k of hit) cards.splice(cards.indexOf(k), 1);
    cards.push({ q: c.q, score: c.score }); loose.push(c.q);
  }
  // seeds the grow never reached (small or low-res photos): the best first, if about the seed's size and clear of the cards
  for (const c of [...seedCands].sort((x, y) => y.score - x.score)) {
    const a = qa(c.q);
    if (c.by === 'outlines' || a < 0.7 * A0 || a > 1.4 * A0 || c.score < 0.5 || overlaps(c.q) || !framed(c.q)) continue;
    cards.push({ q: c.q, score: c.score }); loose.push(c.q);
  }
  if (cards.length < CELL_N) for (const q of inkCards(cards.map((c) => c.q), overlaps)) { cards.push({ q, score: 0 }); loose.push(q); }
  trace?.({ kind: 'loose', added: loose });
  const quads = cards.map((c) => c.q.map(([x, y]): Pt => [x / k, y / k]));
  trace?.({ kind: 'done', quads });
  return quads;
}
