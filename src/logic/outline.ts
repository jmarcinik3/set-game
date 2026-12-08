// Card outlines in a photo. Pure: ImageData-shaped pixels in, quads (image pixels, short side first) out.
//
// Mask (which pixels are card): min(R,G,B) above the local mean of a large window + 10, so it survives a light
// gradient across the table; used as is and cut along strong edges (Sobel): a lit gap between two touching cards
// still has an edge on each side.
// Splitting: a blob about k times the typical card is cut into k parts by k-means on its pixel positions, kept only
// when the cut runs along a darker seam.
// Quads: min-area rectangle with corners snapped to the hull, refined by fitting a line to each side.
// Score per candidate: aspect near 3:2, fills its box, mostly white, edge support along its outline, typical size.
// Consensus: best score first, skipping candidates that overlap one already taken.
import { area, convexHull, minAreaRect, type Pt } from './geom.ts';
import type { Img } from './photo.ts';
import { select } from './select.ts';

interface Cand {
  quad: Pt[];
  score: number;
  fill: number;
  aspect: number;
  white: number;
  edge: number;
  size: number;
}

const WORK = 640;

const inPoly = (poly: readonly Pt[], x: number, y: number) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

// Line through points (total least squares): point on line and unit direction.
function fitLine(pts: Pt[]): { p: Pt; d: Pt } | null {
  if (pts.length < 4) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length; my /= pts.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: [mx, my], d: [Math.cos(a), Math.sin(a)] };
}
const meet = (a: { p: Pt; d: Pt }, b: { p: Pt; d: Pt }): Pt | null => {
  const det = a.d[0] * -b.d[1] + b.d[0] * a.d[1];
  if (Math.abs(det) < 1e-6) return null;
  const dx = b.p[0] - a.p[0], dy = b.p[1] - a.p[1];
  const t = (dx * -b.d[1] + b.d[0] * dy) / det;
  return [a.p[0] + t * a.d[0], a.p[1] + t * a.d[1]];
};
const distSeg = (p: Pt, a: Pt, b: Pt) => {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / (vx * vx + vy * vy)));
  return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy);
};

// Refine a rectangle by fitting a line to the boundary points of each side (middle 70% only: corners are rounded).
function lineQuad(rect: Pt[], edge: Pt[]): Pt[] | null {
  // each point's distance to the 4 sides, and its nearest side (computed once, not once per side)
  const dist = new Float64Array(edge.length * 4), nearest = new Uint8Array(edge.length);
  edge.forEach((p, i) => {
    let m = 0;
    for (let j = 0; j < 4; j++) { dist[i * 4 + j] = distSeg(p, rect[j], rect[(j + 1) % 4]); if (dist[i * 4 + j] < dist[i * 4 + m]) m = j; }
    nearest[i] = m;
  });
  const lines = rect.map((a, k) => {
    const b = rect[(k + 1) % 4];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let pts = edge.filter((p, i) => {
      // only the outer boundary: symbol outlines inside the card are boundary pixels too
      if (dist[i * 4 + k] > 3 || nearest[i] !== k) return false;
      const t = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (len * len);
      return t > 0.15 && t < 0.85;
    });
    let l = fitLine(pts);
    for (let it = 0; it < 2 && l; it++) {
      const L = l;
      pts = pts.filter(([x, y]) => Math.abs((x - L.p[0]) * -L.d[1] + (y - L.p[1]) * L.d[0]) < 1.5);
      l = fitLine(pts) ?? l;
    }
    return l;
  });
  if (lines.some((l) => !l)) return null;
  const q = rect.map((_, k) => meet(lines[(k + 3) % 4]!, lines[k]!));
  if (q.some((p) => !p)) return null;
  const side = Math.min(...rect.map((a, k) => Math.hypot(rect[(k + 1) % 4][0] - a[0], rect[(k + 1) % 4][1] - a[1])));
  // a corner that moved far means a side fit went wrong: keep the rectangle
  if (q.some((p, k) => Math.hypot(p![0] - rect[k][0], p![1] - rect[k][1]) > 0.15 * side)) return null;
  return q as Pt[];
}

// `at`: only the card under that point (image px), for a click on a missed card: the best candidate containing it
// that is not already one of `known`, with a low score bar; else the bright region grown from the point. [] if none.
export function outlines(img: Img, at?: { p: Pt; known: Pt[][] }): Pt[][] {
  const minScore = 0.3;
  const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / WORK));
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f), N = w * h;
  const lo = new Float32Array(N), hi = new Float32Array(N), data = img.data, IW = img.width;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < f; dy++) {
        for (let dx = 0; dx < f; dx++) {
          const i = ((y * f + dy) * IW + x * f + dx) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2];
        }
      }
      const k = f * f;
      lo[y * w + x] = Math.min(r, g, b) / k;
      hi[y * w + x] = Math.max(r, g, b) / k;
    }
  }

  // local mask: min(R,G,B) above the mean of a large window + 10
  const local = (() => {
    // box mean via an integral image, window about a third of the short side
    const R = Math.max(8, Math.round(Math.min(w, h) / 6));
    const S = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) { row += lo[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; }
    }
    const m = new Uint8Array(N);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
        const s = S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0];
        m[y * w + x] = +(lo[y * w + x] > s / ((x1 - x0) * (y1 - y0)) + 10);
      }
    }
    return m;
  })();

  // edges: Sobel magnitude on min(R,G,B), above max(30, its 90th percentile). The magnitude that decides is
  // mag = fround(hypot(gx, gy) / 4) (0 on the border); Math.hypot is slow, so a sqrt estimate (within a relative EPS
  // of mag, which is 16x its worst error) settles every pixel not near the percentile or the threshold, and mag is
  // computed only for those near it: the same edges as computing mag everywhere.
  const gxs = new Float64Array(N), gys = new Float64Array(N), est = new Float64Array(N), EPS = 1e-6;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const u = (y - 1) * w + x, c = y * w + x, d = (y + 1) * w + x;
      const gx = lo[u + 1] + 2 * lo[c + 1] + lo[d + 1] - lo[u - 1] - 2 * lo[c - 1] - lo[d - 1];
      const gy = lo[d - 1] + 2 * lo[d] + lo[d + 1] - lo[u - 1] - 2 * lo[u] - lo[u + 1];
      gxs[c] = gx; gys[c] = gy; est[c] = Math.sqrt(gx * gx + gy * gy) / 4;
    }
  }
  const mag = (i: number) => Math.fround(Math.hypot(gxs[i], gys[i]) / 4);
  // the 90th percentile of mag: it lies within EPS of the estimate's; below the candidates' range all mag are smaller
  const k = Math.floor(N * 0.9), a = select(est, k), lo0 = (a * (1 - EPS)) / (1 + EPS), hi0 = (a * (1 + EPS)) / (1 - EPS);
  const near: number[] = [];
  let below = 0;
  for (let i = 0; i < N; i++) {
    if (est[i] < lo0) below++;
    else if (est[i] <= hi0) near.push(mag(i));
  }
  let p90: number;
  if (k - below >= 0 && k - below < near.length) p90 = select(near, k - below);
  else { const all = new Float32Array(N); for (let i = 0; i < N; i++) all[i] = mag(i); p90 = select(all, k); } // cannot happen; kept exact anyway
  const et = Math.max(30, p90);
  const edges = new Uint8Array(N), cut = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const e = est[i];
    edges[i] = e * (1 - EPS) > et ? 1 : e * (1 + EPS) <= et ? 0 : +(mag(i) > et);
    cut[i] = local[i] & (1 - edges[i]);
  }
  const masks = [local, cut]; // uncut and cut along edges

  const minSize = Math.max(150, 0.001 * N);
  // components of a mask: pixel lists
  const comps = (m: Uint8Array) => {
    const seen = new Uint8Array(N), out: number[][] = [];
    for (let s = 0; s < N; s++) {
      if (!m[s] || seen[s]) continue;
      const px: number[] = [], st = [s];
      seen[s] = 1;
      while (st.length) {
        const p = st.pop()!;
        px.push(p);
        const x = p % w;
        // right, left, down, up (this order sets the pixel order, and so the sums downstream)
        if (x < w - 1 && m[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; st.push(p + 1); }
        if (x > 0 && m[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; st.push(p - 1); }
        if (p + w < N && m[p + w] && !seen[p + w]) { seen[p + w] = 1; st.push(p + w); }
        if (p - w >= 0 && m[p - w] && !seen[p - w]) { seen[p - w] = 1; st.push(p - w); }
      }
      if (px.length >= minSize) out.push(px);
    }
    return out;
  };
  const support = (quad: Pt[]) => {
    // fraction of outline samples with an edge within 2 work px
    let hit = 0, n = 0;
    quad.forEach((a, k) => {
      const b = quad[(k + 1) % 4];
      for (let s = 0.1; s < 0.9; s += 0.04) {
        n++;
        const x = Math.round(a[0] + s * (b[0] - a[0])), y = Math.round(a[1] + s * (b[1] - a[1]));
        let ok = false;
        for (let dy = -2; dy <= 2 && !ok; dy++) for (let dx = -2; dx <= 2 && !ok; dx++) {
          const X = x + dx, Y = y + dy;
          if (X >= 0 && Y >= 0 && X < w && Y < h && edges[Y * w + X]) ok = true;
        }
        hit += +ok;
      }
    });
    return hit / n;
  };
  // geometry of a pixel set (work px): quad, fill, aspect, white share
  const mark = new Uint8Array(N); // the pixel set of `shape`, cleared after each use (out of range reads as not set)
  const shape = (px: number[]) => {
    const edge: Pt[] = [];
    for (const p of px) mark[p] = 1;
    for (const p of px) {
      const x = p % w, y = (p - x) / w;
      if (!mark[p + 1] || !mark[p - 1] || !mark[p + w] || !mark[p - w]) edge.push([x + 0.5, y + 0.5]);
    }
    for (const p of px) mark[p] = 0;
    const hull = convexHull(edge);
    const rect = minAreaRect(hull);
    let quad = rect.corners.map((rc) => hull.reduce((m, p) => (Math.hypot(p[0] - rc[0], p[1] - rc[1]) < Math.hypot(m[0] - rc[0], m[1] - rc[1]) ? p : m)));
    quad = lineQuad(rect.corners, edge) ?? quad;
    const [a, b, c] = rect.corners;
    const sides = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
    if (sides[0] > sides[1]) quad = [...quad.slice(1), quad[0]];
    const hullArea = area(hull);
    return { quad, fill: hullArea / rect.area, aspect: Math.max(...sides) / Math.min(...sides), white: px.length / hullArea };
  };
  const looksCard = (s: ReturnType<typeof shape>) => s.fill >= 0.85 && s.aspect >= 1.2 && s.aspect <= 2 && s.white >= 0.55;

  // typical card area: median of the blobs that look like one card, over all masks
  const blobs = masks.map((m) => comps(m).map((px) => ({ px, s: shape(px) })));
  const sizes = blobs.flatMap((b) => b.filter((c) => looksCard(c.s)).map((c) => c.px.length)).sort((a, b) => a - b);
  const cardArea = sizes.length ? sizes[sizes.length >> 1] : 0;

  const cands: Cand[] = [];
  // Score: aspect inside [a0, a1] (falls off over 0.3 outside), fills its box, mostly white, edges along it, typical size.
  const g = (v: number, wid: number) => Math.exp(-((v / wid) ** 2));
  const scoreOf = (c: Cand, a0: number, a1: number) =>
    g(Math.max(0, a0 - c.aspect, c.aspect - a1), 0.3) * Math.min(1, c.fill / 0.95) ** 4 * Math.min(1, c.white / 0.6) ** 2 *
    (0.5 + 0.5 * c.edge) * (cardArea ? g(Math.log(c.size / cardArea), 0.5) : 1);
  const add = (px: number[], s: ReturnType<typeof shape>) => {
    const c = { quad: s.quad.map(([x, y]): Pt => [x * f, y * f]), score: 0, fill: s.fill, aspect: s.aspect, white: s.white, edge: support(s.quad), size: px.length };
    c.score = scoreOf(c, 1.3, 1.85);
    return c;
  };
  for (const list of blobs) {
    for (const { px, s } of list) {
      const whole = add(px, s);
      cands.push(whole);
      const k = cardArea ? Math.round(px.length / cardArea) : 1;
      if (k < 2 || k > 8) continue;
      // k-means on pixel positions, farthest-point start
      const xy = px.map((p): Pt => [p % w, Math.floor(p / w)]);
      const cs: Pt[] = [xy[0]];
      while (cs.length < k) {
        let best = xy[0], bd = -1;
        for (const p of xy) {
          const d = Math.min(...cs.map((c) => (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2));
          if (d > bd) [best, bd] = [p, d];
        }
        cs.push(best);
      }
      const own = new Int32Array(xy.length);
      for (let it = 0; it < 12; it++) {
        const acc = cs.map(() => [0, 0, 0]);
        xy.forEach((p, i) => {
          let bk = 0, bd = Infinity;
          cs.forEach((c, j) => { const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2; if (d < bd) [bk, bd] = [j, d]; });
          own[i] = bk;
          acc[bk][0] += p[0]; acc[bk][1] += p[1]; acc[bk][2]++;
        });
        acc.forEach((a, j) => { if (a[2]) cs[j] = [a[0] / a[2], a[1] / a[2]]; });
      }
      // The parts count only when the cut runs along a seam: where two parts meet, the median brightness is under
      // 92% of the blob's (a lit gap between touching cards is still darker than card white). A big single card has
      // no seam: its cut crosses card white and maybe a symbol.
      const of = new Int32Array(N + 2 * w).fill(-1), O = w; // part per pixel, offset by a row so p - w is in range
      px.forEach((p, i) => (of[p + O] = own[i]));
      const meetV: number[] = [];
      for (const p of px) {
        const o = of[p + O], d = (q: number) => q >= -w && q < N + w && of[q + O] >= 0 && of[q + O] !== o;
        if (d(p + 1) || d(p - 1) || d(p + w) || d(p - w)) meetV.push(lo[p]);
      }
      const med = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
      const seam = meetV.length ? med(meetV) / med(px.map((p) => lo[p])) : 1;
      if (seam >= 0.92) continue;
      const parts = [];
      for (let j = 0; j < k; j++) {
        const part = px.filter((_, i) => own[i] === j);
        if (part.length >= minSize) parts.push(add(part, shape(part)));
      }
      if (parts.length === k) cands.push(...parts);
    }
  }

  // consensus: best first; skip a candidate whose area is 30%+ inside one already taken (or that contains one)
  cands.sort((a, b) => b.score - a.score);
  const taken: Cand[] = [];
  const overlap = (a: Pt[], b: Pt[]) => {
    let n = 0, hit = 0;
    for (let u = 0.1; u < 1; u += 0.2) for (let v = 0.1; v < 1; v += 0.2) {
      const x = (1 - v) * ((1 - u) * a[0][0] + u * a[1][0]) + v * ((1 - u) * a[3][0] + u * a[2][0]);
      const y = (1 - v) * ((1 - u) * a[0][1] + u * a[1][1]) + v * ((1 - u) * a[3][1] + u * a[2][1]);
      n++;
      hit += +inPoly(b, x, y);
    }
    return hit / n;
  };
  if (at) {
    const [px0, py0] = at.p, clash = (q: Pt[]) => at.known.some((k) => overlap(q, k) > 0.3 || overlap(k, q) > 0.3);
    const hit = cands.find((c) => c.score >= 0.05 && inPoly(c.quad, px0, py0) && !clash(c.quad));
    if (hit) return [hit.quad];
    // fallback: grow from the click over pixels at least 0.75x the brightest min(R,G,B) near it (card white, so a
    // click on a symbol still starts on paper), capped at 3 typical cards
    const cx = Math.min(w - 1, Math.max(0, Math.floor(px0 / f))), cy = Math.min(h - 1, Math.max(0, Math.floor(py0 / f)));
    let seed = cy * w + cx;
    const r = Math.max(3, Math.round(Math.min(w, h) / 60));
    for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) if (lo[y * w + x] > lo[seed]) seed = y * w + x;
    const t = 0.75 * lo[seed], cap = cardArea ? 3 * cardArea : N / 4, seen = new Uint8Array(N), px: number[] = [], st = [seed];
    seen[seed] = 1;
    while (st.length && px.length <= cap) {
      const q = st.pop()!;
      px.push(q);
      const x = q % w;
      for (const n of [x < w - 1 ? q + 1 : -1, x > 0 ? q - 1 : -1, q + w < N ? q + w : -1, q - w]) if (n >= 0 && !seen[n] && lo[n] >= t) { seen[n] = 1; st.push(n); }
    }
    if (px.length > cap || px.length < minSize / 2) return [];
    const c = add(px, shape(px));
    return c.aspect <= 2.2 && !clash(c.quad) ? [c.quad] : [];
  }
  const pick = () => {
    taken.length = 0;
    for (const c of cands) {
      if (c.score < minScore) continue;
      if (taken.some((t) => overlap(c.quad, t.quad) > 0.3 || overlap(t.quad, c.quad) > 0.3)) continue;
      taken.push(c);
    }
  };
  pick();
  // Pass 2: the cards in one photo share an aspect (same cards, same camera tilt). Rescore around the median aspect
  // of the first pick (within 0.08), so a card merged with a lit patch loses to a tighter blob.
  if (taken.length >= 3) {
    const a = taken.map((c) => c.aspect).sort((x, y) => x - y)[taken.length >> 1];
    for (const c of cands) c.score = scoreOf(c, a - 0.08, a + 0.08);
    cands.sort((x, y) => y.score - x.score);
    pick();
  }
  return taken.map((c) => c.quad);
}
