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
import { apply, area, box, centre, dist, homography, inQuad, mapAll, share, solve, type Mat3, type Pt } from './geom.ts';
import { outlines } from './outline.ts';
import { median, select } from './select.ts';
import { inkDepth, symbolCards } from './symbols.ts';
import type { Params } from './params.ts';
import type { Img } from './photo.ts';

type Q = Pt[];
type Card = { q: Q; score: number };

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
// downscale: box filter with fractional pixel weights: whole-pixel boxes alternate 1 and 2 px at ratios like 1.8 and cost cards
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
// Canny: Sobel, thin to the ridge, keep ridges above the `edgeQuantile` of ridge strength and those joined to them above `weakEdge` of it
function canny(grey: Float32Array, w: number, h: number, par: Params['find']): Uint8Array {
  const v = blur(grey, w, h, par.blur), mag = new Float32Array(w * h), gx = new Float32Array(w * h), gy = new Float32Array(w * h), nms = new Float32Array(w * h);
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
  const ridge = nms.filter((x) => x > 0), hi = ridge.length ? select(ridge, Math.floor(ridge.length * par.edgeQuantile)) : 1, lo = hi * par.weakEdge, out = new Uint8Array(w * h), st: number[] = [];
  nms.forEach((m, i) => { if (m >= hi) { out[i] = 1; st.push(i); } });
  const nb8 = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  while (st.length) { const i = st.pop()!; for (const d of nb8) { const j = i + d; if (j > 0 && j < w * h && !out[j] && nms[j] >= lo) { out[j] = 1; st.push(j); } } }
  return out;
}

// ---------- geometry
const side = (q: Q, k: number) => dist(q[k], q[(k + 1) % 4]);
// a quad's short and long side, each the mean of its two opposite sides
const sizeOf = (q: Q): [number, number] => { const a = (side(q, 0) + side(q, 2)) / 2, b = (side(q, 1) + side(q, 3)) / 2; return [Math.min(a, b), Math.max(a, b)]; };
// corners clockwise on screen, starting so that the first side is a short side
function order(q: Q): Q {
  const c = centre(q), s = [...q].sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
  return side(s, 0) <= side(s, 1) ? s : [s[1], s[2], s[3], s[0]];
}
// weighted least-squares homography from n >= 4 point pairs (h33 = 1), normal equations; null: no such plane
function fitH(src: Q, dst: Q, w?: number[]): Mat3 | null {
  const A = Array.from({ length: 8 }, () => Array.from({ length: 9 }, () => 0));
  src.forEach(([x, y], i) => {
    const [u, v] = dst[i], wi = w ? w[i] : 1;
    for (const [r, b] of [[[x, y, 1, 0, 0, 0, -u * x, -u * y], u], [[0, 0, 0, x, y, 1, -v * x, -v * y], v]] as [number[], number][])
      for (let a = 0; a < 8; a++) { for (let c = 0; c < 8; c++) A[a][c] += wi * r[a] * r[c]; A[a][8] += wi * r[a] * b; }
  });
  const h = solve(A, 1e-12);
  return h.includes(null) ? null : [...(h as number[]), 1];
}
// the whole photo warped onto the plane (long side 400-1600 px), a card about `flatScale` times its `cardPx` wide in the photo;
// `back` maps flat px to photo px; null: a degenerate perspective
function planeWarp(img: Img, H: Mat3, cardPx: number, { card, find }: Params): (Img & { back: Mat3 }) | null {
  const photo = box(img.width, img.height), P = mapAll(H, photo);
  const x0 = Math.min(...P.map((p) => p[0])), x1 = Math.max(...P.map((p) => p[0])), y0 = Math.min(...P.map((p) => p[1])), y1 = Math.max(...P.map((p) => p[1]));
  const ext = Math.max(x1 - x0, y1 - y0);
  if (!(x1 > x0 && y1 > y0 && isFinite(ext))) return null;
  const s = Math.min(find.flatSize[1], Math.max(find.flatSize[0], (find.flatScale * ext * cardPx) / card.plane[0])) / ext, W = Math.max(1, Math.round((x1 - x0) * s)), Hh = Math.max(1, Math.round((y1 - y0) * s));
  const back = homography(P.map(([u, v]): Pt => [(u - x0) * s, (v - y0) * s]), photo);
  const d = new Uint8ClampedArray(W * Hh * 4), src = img.data, IW = img.width, IH = img.height;
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const [u, v] = apply(back, x + 0.5, y + 0.5), X = Math.round(u), Y = Math.round(v), k = (y * W + x) * 4;
    d[k + 3] = 255;
    if (!(X >= 0 && Y >= 0 && X < IW && Y < IH)) continue;
    const i = (Y * IW + X) * 4; d[k] = src[i]; d[k + 1] = src[i + 1]; d[k + 2] = src[i + 2];
  }
  return { width: W, height: Hh, data: d, back };
}

export function findCards(full: Img, par: Params, trace?: (s: Step) => void): Q[] {
  const F = par.find, [CW, CH] = par.card.plane; // a card on the plane (short side first)
  const PLANE: Q = box(CW, CH);
  // a card on the plane centred at (cx, cy)
  const rect = ([cx, cy]: Pt): Q => PLANE.map(([x, y]): Pt => [cx + x - CW / 2, cy + y - CH / 2]);
  // ---------- 1. the 800 px photo and its edges
  const k = Math.min(1, F.workSize / Math.max(full.width, full.height));
  const img = k < 1 ? shrink(full, Math.round(full.width * k), Math.round(full.height * k)) : full;
  const W = img.width, Hh = img.height, grey = greyOf(img), medLum = median(grey);
  trace?.({ kind: 'work', img, k });
  const edges = canny(grey, W, Hh, F);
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
      const sa = Math.round(F.sideEnds * L), sb = (1 - F.sideEnds) * L, X = (s: number) => Math.round(x0 + ((x1 - x0) * s) / L), Y = (s: number) => Math.round(y0 + ((y1 - y0) * s) / L);
      if (Math.min(X(sa), X(sb)) >= 0 && Math.min(Y(sa), Y(sb)) >= 0 && Math.max(X(sa), X(sb)) < W && Math.max(Y(sa), Y(sb)) < Hh) { for (let s = sa; s <= sb; s++) { n++; on += near[Y(s) * W + X(s)]; } } // monotone in s: all inside
      else for (let s = sa; s <= sb; s++) { const x = X(s), y = Y(s); n++; if (x >= 0 && y >= 0 && x < W && y < Hh && near[y * W + x]) on++; }
      const c = n ? on / n : 0; sum += c; ss.push(c);
    }
    return { mean: sum / 4, s: ss };
  };
  // each side: the line (offset within R px, turn within 3 degrees) with the most edge pixels; corners = crossings.
  // Edge pixels on every line of each side within R: n[da + T][o + R], turns -T..T degrees, offsets -R..R
  const T = F.snapTurn;
  const sideCounts = (q: Q, R: number) => [0, 1, 2, 3].map((k) => {
    const p = q[k], r = q[(k + 1) % 4], L = side(q, k), m: Pt = [(p[0] + r[0]) / 2, (p[1] + r[1]) / 2], a0 = Math.atan2(r[1] - p[1], r[0] - p[0]);
    const n = new Int32Array((2 * T + 1) * (2 * R + 1));
    for (let da = -T; da <= T; da++) {
      const a = a0 + (da * Math.PI) / 180, d0 = Math.cos(a), d1 = Math.sin(a), n0 = -d1, n1 = d0, s0 = -F.snapHalf * L, s1 = F.snapHalf * L;
      for (let o = -R; o <= R; o++) {
        let c = 0; const m0 = m[0] + n0 * o, m1 = m[1] + n1 * o;
        // x and y are monotone in s: with both ends in the photo, every sample is
        const xa = Math.round(m0 + d0 * s0), ya = Math.round(m1 + d1 * s0), xb = Math.round(m0 + d0 * s1), yb = Math.round(m1 + d1 * s1);
        if (Math.min(xa, xb) >= 0 && Math.min(ya, yb) >= 0 && Math.max(xa, xb) < W && Math.max(ya, yb) < Hh) { for (let s = s0; s <= s1; s++) c += near[Math.round(m1 + d1 * s) * W + Math.round(m0 + d0 * s)]; }
        else for (let s = s0; s <= s1; s++) { const x = Math.round(m0 + d0 * s), y = Math.round(m1 + d1 * s); if (x >= 0 && y >= 0 && x < W && y < Hh && near[y * W + x]) c++; }
        n[(da + T) * (2 * R + 1) + o + R] = c;
      }
    }
    return { m, a0, n, R };
  });
  // the corners from the best line per side within r <= the counted R (the first best in turn, then offset order); null: parallel sides
  const snapStep = (sides: ReturnType<typeof sideCounts>, r: number): Q | null => {
    const lines = sides.map(({ m, a0, n, R }) => {
      let bn = -1, bm = m, ba = a0;
      for (let da = -T; da <= T; da++) {
        const a = a0 + (da * Math.PI) / 180, d1 = Math.sin(a), n0 = -d1, n1 = Math.cos(a);
        for (let o = -r; o <= r; o++) { const c = n[(da + T) * (2 * R + 1) + o + R]; if (c > bn) { bn = c; bm = [m[0] + n0 * o, m[1] + n1 * o]; ba = a; } }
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
  // the median of the readings on the photo; -1 when none is
  const seen = (v: number[]) => { const ok = v.filter((x) => x >= 0); return ok.length ? median(ok) : -1; };
  // a card, not a dark gap or table: the median of 16 points on a ring 10% inside the border is above the photo median
  const ring = (q: Q) => {
    const v: number[] = [];
    for (const t of F.ringAt) v.push(at(q, t, F.ringInset), at(q, t, 1 - F.ringInset), at(q, F.ringInset, t), at(q, 1 - F.ringInset, t));
    return seen(v);
  };
  const bright = (q: Q) => ring(q) > medLum;
  // a card on the table, not a symbol on a card: on 2+ sides, just outside (the brighter of 6% and 15% out, so a
  // symbol's own dark stroke is not table) is 0.08 darker than 10% inside (median of 4 points); off the photo counts
  const framed = (q: Q) => {
    const sides: ((d: number, t: number) => [number, number])[] = [(d, t) => [t, d], (d, t) => [1 - d, t], (d, t) => [t, 1 - d], (d, t) => [d, t]];
    let n = 0;
    for (const f of sides) {
      const ins = seen(F.ringAt.map((t) => at(q, ...f(F.ringInset, t)))), out = seen(F.ringAt.map((t) => { const [a, b] = F.frameOut.map((o) => at(q, ...f(-o, t))); return a < 0 || b < 0 ? -1 : Math.max(a, b); }));
      if (out < 0 || ins - out >= F.frameStep) n++;
    }
    return n >= F.frameSides;
  };
  // photo aspect of a seed candidate: a steep shot squashes a card up to ~2.5:1
  const seedLike = (q: Q) => { const a = (side(q, 1) + side(q, 3)) / (side(q, 0) + side(q, 2)); return a > F.seedRatio[0] && a < F.seedRatio[1]; };

  // ---------- 2. seed: each candidate snapped at every distance in `snaps`, its best result that is card-shaped and framed.
  // The seed is also bright; a card in deep shadow can be darker than the photo's median, and joins in the loose pass
  const seedCands: Card[] = [];
  for (const q0 of outlines(img, par.outline).map(order).filter(seedLike)) {
    const best = snapAll(q0, F.snaps).map(order).filter((q) => seedLike(q) && framed(q)).map((q) => ({ q, score: coverage(q).mean })).sort((a, b) => b.score - a.score)[0];
    if (best) seedCands.push(best);
  }
  trace?.({ kind: 'seeds', cands: seedCands });
  const seed = seedCands.filter((c) => bright(c.q)).sort((a, b) => b.score - a.score)[0];
  trace?.({ kind: 'seed', q: seed?.q ?? null });
  const finish = (grown: Card[]) => {
    const quads = merge(grown).map((c) => c.q.map(([x, y]): Pt => [x / k, y / k]));
    trace?.({ kind: 'done', quads });
    return quads;
  };
  if (!seed) return finish([]);
  // ---------- 5. cards from the symbols (symbols.ts), checked against the grown ones: each side learns from the other
  function merge(grown: Card[]): Card[] {
    const depth = inkDepth(img, par.symbols), sy = symbolCards(img, depth, par);
    if (!sy.H || sy.rows < F.minRows) return grown;
    // `same`: the share of each in the other, the smaller
    const same = (a: Q, b: Q) => Math.min(share(a, b, 8), share(b, a, 8)), touch = (a: Q, b: Q) => share(a, b, 8) > F.touch || share(b, a, 8) > F.touch;
    // the grown cards teach the card's size in symbol lengths (it differs between editions)
    let sc = sy.cards;
    const twin = grown.filter((c) => sc.some((q) => same(q, c.q) > F.sameCard));
    if (twin.length >= F.sizeCards) {
      const d = twin.map((c) => sizeOf(mapAll(sy.H!, c.q)));
      sc = sy.size(median(d.map((x) => x[0])), median(d.map((x) => x[1])));
    }
    // and what paper looks like: brightness of the ring inside the border; and a ring 15% in crosses few symbols
    const rs = (twin.length ? twin.map((c) => c.q) : sc).map(ring), rm = median(rs);
    const inkOn = (q: Q) => {
      let n = 0, on = 0; const c = centre(q);
      for (let k = 0; k < 4; k++) for (let u = 0.02; u < 1; u += 0.04) {
        const [x, y] = [0, 1].map((i) => Math.round(c[i] + (q[k][i] + (q[(k + 1) % 4][i] - q[k][i]) * u - c[i]) * F.inkRing));
        if (x >= 0 && y >= 0 && x < W && y < Hh) { n++; on += +(depth[y * W + x] > par.symbols.ink); }
      }
      return n ? on / n : 1;
    };
    const paper = (q: Q) => ring(q) > rm - F.paperDrop && inkOn(q) < F.inkShare;
    // a grown card goes only when a symbol card on paper lies there and none agrees with it
    const out = grown.filter((c) => { const near = sc.filter((q) => touch(q, c.q)); return !near.some(paper) || near.some((q) => same(q, c.q) > F.agree); });
    for (const q0 of sc) {
      if (!paper(q0) || out.some((c) => touch(q0, c.q))) continue;
      // onto the border where it shows
      const best = snapAll(q0, F.symbolSnaps).map((q) => ({ q, score: coverage(q).mean })).filter(({ q, score }) => score > F.symbolEdges && same(q, q0) > F.symbolKeep).sort((a, b) => b.score - a.score)[0];
      out.push(best ?? { q: q0, score: 0 });
    }
    return out;
  }
  const H0 = fitH(seed.q, PLANE);
  if (!H0) { trace?.({ kind: 'done', quads: [] }); return []; } // a seed with coincident corners has no plane
  const cards: Card[] = [seed];
  let H: Mat3 = H0;

  // ---------- 3. grow
  const clash = (q: Q, ks: Card[]) => ks.some((c) => inQuad(c.q, ...centre(q)) || inQuad(q, ...centre(c.q)));
  const overlaps = (q: Q, ks = cards) => ks.reduce((n, c) => n + share(q, c.q, 6), 0) > F.overlap; // summed: an outline half over two cards
  let ref = { a: CW, b: CH };
  // ---------- what this photo's cards teach (learn): how bright a card is, and the edge share of its weakest counted side, which
  // starts at `third`, a prior that counts as `thirdPrior` cards
  const M = { ring: -1, third: F.third };
  const learn = () => {
    const cut = median(cards.map((c) => c.score)) * F.sureScore, sure = cards.filter((c) => c.score >= cut), n = sure.length;
    M.ring = median(cards.map((c) => ring(c.q))) - F.ringDrop;
    // about halfway between what a card shows and what a chance outline shows (the share of the photo within a pixel of an edge)
    const c0 = near.reduce((a, x) => a + x, 0) / near.length, third = median(sure.map((c) => coverage(c.q).s.sort((x, y) => y - x)[2]));
    M.third = Math.min(F.thirdRange[1], Math.max(F.thirdRange[0], (F.thirdPrior * F.third + n * (c0 + F.thirdBetween * (third - c0))) / (F.thirdPrior + n)));
  };
  // shape difference from ref (the found cards' median short and long side on the plane): the largest of the side errors
  // and the corner error (4 degrees = 0.08)
  const shapeDev = (q: Q) => {
    const p = mapAll(H, q), [a, b] = sizeOf(p);
    let ang = 0;
    for (let k = 0; k < 4; k++) { const o = p[k], u = p[(k + 3) % 4], v = p[(k + 1) % 4], x = [u[0] - o[0], u[1] - o[1]], y = [v[0] - o[0], v[1] - o[1]]; ang = Math.max(ang, Math.abs((Math.acos((x[0] * y[0] + x[1] * y[1]) / (Math.hypot(x[0], x[1]) * Math.hypot(y[0], y[1]))) * 180) / Math.PI - 90)); }
    return Math.max(Math.abs(a / ref.a - 1), Math.abs(b / ref.b - 1), ang / F.cornerScale);
  };
  // a snapped outline off the shape prior: snapped 3 px once more, kept if that is card-shaped
  const fitQ = (snapped: Q) => {
    const q = order(snapped);
    if (shapeDev(q) <= F.sizeTolerance) return q;
    const s = order(snap(q, F.resnap));
    return shapeDev(s) <= F.sizeTolerance ? s : q;
  };
  // enough outline on edges: the best 3 sides average `sidesMean` and none of them is under M.third (the 4th can be the unseen edge to
  // a touching card; the shape prior holds it)
  const onEdges = (s: number[]) => { const s3 = [...s].sort((x, y) => y - x); return (s3[0] + s3[1] + s3[2]) / 3 >= F.sidesMean && s3[2] >= M.third; };
  // grown cards: about as bright as the found cards (a table that fills most of the
  // photo sits at the photo median, so speckled granite passes `bright` alone)
  const brightAsCards = (q: Q) => ring(q) > M.ring;
  // photo area and side ratio against the nearest found card's: early on the plane comes from the seed alone, so a half-card shape far off
  // (a card split in two, a strip of packaging, a deck's edge) can still map to card size on it
  const areaOk = (q: Q) => {
    const c = centre(q), far = (k: Card) => dist(centre(k.q), c), n = cards.reduce((m, k) => (far(k) < far(m) ? k : m)).q;
    const asp = (x: Q) => { const [a, b] = sizeOf(x); return a / b; };
    const r = area(q) / area(n);
    return r > F.areaRatio[0] && r < F.areaRatio[1] && Math.abs(asp(q) / asp(n) - 1) < F.ratioTolerance;
  };
  const why = (q: Q, cv: { s: number[] }) => (shapeDev(q) > F.sizeTolerance ? 'size' : !areaOk(q) ? 'area' : !brightAsCards(q) ? 'dark' : !onEdges(cv.s) ? 'edges' : overlaps(q) ? 'overlap' : '');
  // the flat photo's candidates that pass, best first
  const passing = (cands: Q[]) => {
    const ok: Card[] = [], rejected: { q: Q; why: string }[] = [];
    for (const q0 of cands) {
      if (clash(q0, cards)) continue; // already a card
      let top: Card | null = null, last = 'none';
      for (const s of snapAll(q0, F.snaps)) {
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
    cards.forEach((c, i) => { const t = i === 0 ? PLANE : rect(centre(mapAll(H, c.q))); c.q.forEach((p, k) => { src.push(p); dst.push(t[k]); w.push(c.score ** 2); }); });
    H = fitH(src, dst, w) ?? H;
  };
  // a found card's median area on the flat photo (px)
  const cardPx2 = (f: { back: Mat3 }) => { const u = box(100, 100), B = fitH(mapAll(f.back, u), u); return B ? median(cards.map((c) => area(mapAll(B, c.q)))) : 0; };
  for (let it = 0; it < 40; it++) {
    const d = cards.map((c) => sizeOf(mapAll(H, c.q)));
    ref = { a: median(d.map((x) => x[0])), b: median(d.map((x) => x[1])) };
    learn();
    const cardPx = median(cards.map((c) => Math.min(side(c.q, 0), side(c.q, 1))));
    const flat = planeWarp(img, H, cardPx, par);
    if (!flat) break;
    const flatCands = outlines(flat, par.outline, undefined, { cardArea: cardPx2(flat) }), cands = flatCands.map((q) => order(mapAll(flat.back, q)));
    trace?.({ kind: 'shift', flat, cands, flatCands });
    const { ok, rejected } = passing(cands);
    const add: Card[] = [];
    for (const c of ok) if (!overlaps(c.q, add)) add.push(c); // one batch: two outlines half over the same card
    trace?.({ kind: 'check', added: add.map((c) => c.q), rejected });
    if (!add.length) break;
    cards.push(...add);
    refit();
  }
  // cards off the grid (turned on their own, scattered): the seed candidates over no found card. The grid does not vouch for
  // them, so 3 sides must lie clearly on edges (floor tiles reach 0.78, cards 0.87)
  const loose: Q[] = [];
  for (const c of seedCands) {
    if (coverage(c.q).s.sort((x, y) => y - x)[2] < F.thirdLoose || clash(c.q, cards) || !areaOk(c.q)) continue; // areaOk: a strip of packaging, half a card
    cards.push(c); loose.push(c.q);
  }
  trace?.({ kind: 'loose', added: loose });
  return finish(cards);
}
