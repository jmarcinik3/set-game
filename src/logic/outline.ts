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
// Lab copy of outline.ts: options switch the variants under test
interface Opts { work?: number; mask?: 'local' | 'otsu' | 'both'; erode?: number[]; kmax?: number; sat?: number; grid?: boolean; seam?: number; across?: number; need?: number; weak?: number; dbg?: unknown[]; edgeRegions?: number; edgeLo?: number; edgeFill?: boolean; ep?: number; slide?: number; aspTol?: number; hough?: number; hw?: number; hGate?: boolean; hLate?: boolean; sizeKeep?: number; clone?: number; gridMin?: number; cardArea?: number; ov?: number; prune?: { lo?: number; hi?: number; ink?: number; dk?: number; sat?: number; merge?: boolean } }

interface Cand {
  quad: Pt[];
  score: number;
  fill: number;
  aspect: number;
  white: number;
  edge: number;
  size: number;
}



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
function outlinesWith(img: Img, at?: { p: Pt; known: Pt[][] } | null, o: Opts = {}): Pt[][] {
  const WORK = o.work ?? 640;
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
  const k = Math.floor(N * (o.ep ?? 0.9)), a = select(est, k), lo0 = (a * (1 - EPS)) / (1 + EPS), hi0 = (a * (1 + EPS)) / (1 - EPS);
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
  if (o.mask && o.mask !== 'local') {
    // global threshold on min(R,G,B) by Otsu, low saturation only (card white is grey-white, tables are tinted)
    const hist = new Float64Array(256); for (let i = 0; i < N; i++) hist[Math.min(255, Math.round(lo[i]))]++;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let wB = 0, sB = 0, best = 0, T = 128;
    for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB || wB === N) continue; sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / (N - wB), v = wB * (N - wB) * (mB - mF) ** 2; if (v > best) { best = v; T = i; } }
    const sat = o.sat ?? 0.35;
    for (let i = 0; i < N; i++) { const g = +(lo[i] > T && (hi[i] - lo[i]) / (hi[i] || 1) < sat); local[i] = o.mask === 'both' ? local[i] | g : g; cut[i] = local[i] & (1 - edges[i]); }
  }
  // one step: a pixel stays if it and its 4 neighbours are set (the border row and column go); radius r = r steps,
  // continued from the largest radius already eroded for that mask
  const erode1 = (a: Uint8Array) => {
    const b = new Uint8Array(N);
    for (let y = 1; y < h - 1; y++) for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) b[i] = a[i] && a[i - 1] && a[i + 1] && a[i - w] && a[i + w] ? 1 : 0;
    return b;
  };
  const eroded = new Map<Uint8Array, Uint8Array[]>();
  const erodeM = (m: Uint8Array, r: number) => {
    const steps = eroded.get(m) ?? [m];
    eroded.set(m, steps);
    while (steps.length <= r) steps.push(erode1(steps[steps.length - 1]));
    return steps[r];
  };
  const masks: Uint8Array[] = [local, cut]; // uncut and cut along edges
  const grow: number[] = [0, 0];
  for (const r of o.erode ?? []) { masks.push(erodeM(local, r), erodeM(cut, r)); grow.push(r, r); }
  if (o.edgeRegions !== undefined) {
    // edge regions: every pixel not within d of an edge, bright or not (cards on a white table have no brightness
    // step, only their outline edge); a card is a region closed by its outline
    // edgeLo: a lower edge threshold for this mask only (a card's shadow on a white table is a faint edge)
    const d = o.edgeRegions, near = new Uint8Array(N), eT = et * (o.edgeLo ?? 1);
    const isE = (i: number) => (o.edgeLo ? est[i] > eT : !!edges[i]);
    // dilate by the (2d+1) square: along rows, then along columns
    const rowN = new Uint8Array(N);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (isE(y * w + x)) for (let X = Math.max(0, x - d); X <= Math.min(w - 1, x + d); X++) rowN[y * w + X] = 1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rowN[y * w + x]) for (let Y = Math.max(0, y - d); Y <= Math.min(h - 1, y + d); Y++) near[Y * w + x] = 1;
    const er = new Uint8Array(N); for (let i = 0; i < N; i++) er[i] = near[i] ? 0 : 1;
    if (o.edgeFill) { // fill holes (symbols inside a card): non-region pieces that do not reach the photo border
      const seen = new Uint8Array(N);
      for (let s = 0; s < N; s++) {
        if (er[s] || seen[s]) continue;
        const st = [s], px: number[] = []; seen[s] = 1; let border = false;
        while (st.length) {
          const q = st.pop()!; px.push(q); const x = q % w, y = (q - x) / w;
          if (!x || !y || x === w - 1 || y === h - 1) border = true;
          const go = (n: number) => { if (n >= 0 && !er[n] && !seen[n]) { seen[n] = 1; st.push(n); } };
          go(x < w - 1 ? q + 1 : -1); go(x > 0 ? q - 1 : -1); go(q + w < N ? q + w : -1); go(q - w);
        }
        if (!border && px.length < N / 50) for (const q of px) er[q] = 1;
      }
    }
    masks.push(er); grow.push(d);
  }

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
    // hull vertices are each the leftmost or rightmost edge point of their row: the same hull from far fewer points
    const ext = new Map<number, [number, number]>();
    for (const [x, y] of edge) { const e = ext.get(y); if (!e) ext.set(y, [x, x]); else { if (x < e[0]) e[0] = x; if (x > e[1]) e[1] = x; } }
    const outer: Pt[] = [];
    for (const [y, [x0, x1]] of ext) { outer.push([x0, y]); if (x1 !== x0) outer.push([x1, y]); }
    const hull = convexHull(outer);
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
  const blobs = masks.map((m, mi) => comps(m).map((px) => ({ px, s: shape(px), r: grow[mi] })));
  const sizes = blobs.flatMap((b) => b.filter((c) => !c.r && looksCard(c.s)).map((c) => c.px.length)).sort((a, b) => a - b);
  const cardArea = o.cardArea ? o.cardArea / (f * f) : sizes.length ? sizes[sizes.length >> 1] : 0; // o.cardArea: known card size (photo px), e.g. from the plane
  const asps = blobs.flatMap((b) => b.filter((c) => !c.r && looksCard(c.s)).map((c) => c.s.aspect)).sort((a, b) => a - b);
  const cardAsp = asps.length >= 3 ? asps[asps.length >> 1] : 0; // the photo's card aspect, when 3+ loose cards show it

  const cands: Cand[] = [];
  // Score: aspect inside [a0, a1] (falls off over 0.3 outside), fills its box, mostly white, edges along it, typical size.
  const g = (v: number, wid: number) => Math.exp(-((v / wid) ** 2));
  const scoreOf = (c: Cand, a0: number, a1: number) => {
    const v = g(Math.max(0, a0 - c.aspect, c.aspect - a1), 0.3) * Math.min(1, c.fill / 0.95) ** 4 * Math.min(1, c.white / 0.6) ** 2 *
      (0.5 + 0.5 * c.edge) * (cardArea ? g(Math.log(c.size / cardArea), 0.5) : 1);
    return Number.isFinite(v) ? v : 0; // a zero-area blob (a 1 px line) has fill 0/0: NaN would pass the score bar
  };
  const add = (px: number[], s: ReturnType<typeof shape>, r = 0) => {
    if (r) { // an eroded blob: push each corner back out by r (along the diagonal from the centre)
      const cx = s.quad.reduce((a, p) => a + p[0], 0) / 4, cy = s.quad.reduce((a, p) => a + p[1], 0) / 4;
      s = { ...s, quad: s.quad.map(([x, y]) => { const d = Math.hypot(x - cx, y - cy) || 1; return [x + ((x - cx) / d) * r * 1.41, y + ((y - cy) / d) * r * 1.41] as Pt; }) };
      const per = s.quad.reduce((a, p, k) => a + Math.hypot(p[0] - s.quad[(k + 1) % 4][0], p[1] - s.quad[(k + 1) % 4][1]), 0);
      px = { length: px.length + per * r } as number[];
    }
    const c = { quad: s.quad.map(([x, y]): Pt => [x * f, y * f]), score: 0, fill: s.fill, aspect: s.aspect, white: s.white, edge: support(s.quad), size: px.length };
    c.score = scoreOf(c, 1.3, 1.85);
    return c;
  };
  let partOf: Int32Array | undefined; // k-means split: part per pixel, shared by the blobs
  for (const list of blobs) {
    for (const { px, s, r } of list) {
      const whole = add(px, s, r);
      cands.push(whole);
      if (o.dbg) o.dbg.push({ m: blobs.indexOf(list), size: px.length, card: cardArea, k: cardArea ? +(px.length / cardArea).toFixed(1) : 0, fill: +s.fill.toFixed(2), aspect: +s.aspect.toFixed(2), white: +s.white.toFixed(2), score: +whole.score.toFixed(2), q: whole.quad.map((p) => p.map(Math.round)) });
      if (o.grid && !r && px.length >= 2 * minSize && !(cardArea && px.length < 1.6 * cardArea)) { // a blob under 1.6 cards is not a block
        // Grid split: a block of touching cards, cut into c x r cells of card shape whose inner lines all run along a
        // darker seam (the gap or shadow between cards). Picks the split with the most seam-like lines.
        const q = s.quad, Q = (u: number, v: number): Pt => [
          (1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0]),
          (1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1])];
        const L01 = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]), L03 = Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]);
        const med = select(px.map((p) => lo[p]), px.length >> 1);
        const at = (x: number, y: number) => { const X = Math.round(x), Y = Math.round(y); return X >= 0 && Y >= 0 && X < w && Y < h ? lo[Y * w + X] : 0; };
        // share of samples along the line u = const (dir 0) or v = const (dir 1) with a pixel under seam x median within 3 px across it
        const lineSeam = (dir: number, t0: number) => {
          let hit = 0, n = 0;
          for (let s2 = 0.06; s2 < 0.95; s2 += 0.02) {
            const [x, y] = dir ? Q(s2, t0) : Q(t0, s2);
            const [x2, y2] = dir ? Q(s2, t0 + 0.01) : Q(t0 + 0.01, s2);
            const d = Math.hypot(x2 - x, y2 - y) || 1, nx = (x2 - x) / d, ny = (y2 - y) / d;
            const A = Math.max(3, Math.round((o.across ?? 0) * Math.min(L01, L03))); let m = Infinity; for (let k = -A; k <= A; k++) m = Math.min(m, at(x + nx * k, y + ny * k));
            n++; hit += +(m < (o.seam ?? 0.85) * med);
          }
          return hit / n;
        };
        let best: { c: number; rr: number; sc: number; us: number[]; vs: number[] } | null = null;
        for (let c = 1; c <= 7; c++) for (let rr = 1; rr <= 7; rr++) {
          if (c * rr < 2) continue;
          const asp = Math.max(L01 / c, L03 / rr) / Math.min(L01 / c, L03 / rr);
          if (asp < 1.25 || asp > 1.9) continue;
          if (o.gridMin && cardArea && (L01 * L03) / (c * rr) < o.gridMin * cardArea) continue; // no cells under gridMin x a loose card
          if (o.aspTol && cardAsp && Math.abs(asp - cardAsp) > o.aspTol) continue; // cells must match the loose cards' shape
          if (Math.min(L01 / c, L03 / rr) < 12) continue; // cells too small to be cards
          // each inner line slides up to slide/cells from its even spot to where the seam is strongest (perspective makes near
          // rows bigger; cards are not evenly laid)
          const us = [0], vs = [0], lines: number[] = [];
          const place = (dir: number, i: number, n: number) => {
            let bt = i / n, bs = lineSeam(dir, bt); const sl = (o.slide ?? 0) / n;
            for (let d = -sl; d <= sl; d += 0.004) { const v = lineSeam(dir, i / n + d); if (v > bs) { bs = v; bt = i / n + d; } }
            lines.push(bs); return bt;
          };
          for (let i = 1; i < c; i++) us.push(place(0, i, c));
          for (let j = 1; j < rr; j++) vs.push(place(1, j, rr));
          us.push(1); vs.push(1);
          // with a known card size, a split whose cells are card-sized needs only weak seams (jittered cards break straight lines)
          const sizeOk = o.weak !== undefined && cardArea > 0 && Math.abs(Math.log((L01 * L03) / (c * rr) / cardArea)) < 0.25;
          const sc = Math.min(...lines) - 0.01 * c * rr + (sizeOk ? 1 : 0); // tie: fewer cells; card-sized cells first
          if ((sc >= (o.need ?? 0.6) && !sizeOk) || (sizeOk && sc - 1 >= o.weak!)) if (!best || sc > best.sc) best = { c, rr, sc, us, vs };
        }
        if (best) for (let i = 0; i < best.c; i++) for (let j = 0; j < best.rr; j++) {
          const U = best.us, Vv = best.vs, cq = [Q(U[i], Vv[j]), Q(U[i + 1], Vv[j]), Q(U[i + 1], Vv[j + 1]), Q(U[i], Vv[j + 1])];
          const a2 = Math.abs(area(cq)), sides = [Math.hypot(cq[1][0] - cq[0][0], cq[1][1] - cq[0][1]), Math.hypot(cq[3][0] - cq[0][0], cq[3][1] - cq[0][1])];
          const quad = sides[0] > sides[1] ? [...cq.slice(1), cq[0]] : cq;
          const c2 = { quad: quad.map(([x, y]): Pt => [x * f, y * f]), score: 0, fill: 0.97, aspect: Math.max(...sides) / Math.min(...sides), white: 0.8, edge: support(quad), size: a2 };
          c2.score = scoreOf(c2, 1.3, 1.85);
          cands.push(c2);
        }
      }
      const k = cardArea ? Math.round(px.length / cardArea) : 1;
      if (r || k < 2 || k > (o.kmax ?? 8)) continue;
      // k-means on pixel positions, farthest-point start
      // plain loops over flat arrays (no allocation per pixel); same sums in the same order as a per-pixel map
      const n = px.length, X = new Float64Array(n), Y = new Float64Array(n);
      for (let i = 0; i < n; i++) { X[i] = px[i] % w; Y[i] = Math.floor(px[i] / w); }
      // each pixel's distance to its nearest centre so far, updated with each new centre (the same minimum)
      const cx = [X[0]], cy = [Y[0]], mind = new Float64Array(n).fill(Infinity);
      while (cx.length < k) {
        const j = cx.length - 1;
        let bi = 0, bd = -1;
        for (let i = 0; i < n; i++) {
          const ex = cx[j] - X[i], ey = cy[j] - Y[i], d = (mind[i] = Math.min(mind[i], ex * ex + ey * ey));
          if (d > bd) { bi = i; bd = d; }
        }
        cx.push(X[bi]); cy.push(Y[bi]);
      }
      const own = new Int32Array(n).fill(-1), sx = new Float64Array(k), sy = new Float64Array(k), sn = new Float64Array(k);
      for (let it = 0; it < 12; it++) {
        sx.fill(0); sy.fill(0); sn.fill(0);
        let moved = false;
        for (let i = 0; i < n; i++) {
          let bk = 0, bd = Infinity;
          for (let j = 0; j < k; j++) { const ex = cx[j] - X[i], ey = cy[j] - Y[i], d = ex * ex + ey * ey; if (d < bd) { bk = j; bd = d; } } // x * x: what x ** 2 gives (fdlibm pow), without the call
          if (own[i] !== bk) { own[i] = bk; moved = true; }
          sx[bk] += X[i]; sy[bk] += Y[i]; sn[bk]++;
        }
        if (!moved) break; // same parts as last round: same centres, so every later round repeats it
        for (let j = 0; j < k; j++) if (sn[j]) { cx[j] = sx[j] / sn[j]; cy[j] = sy[j] / sn[j]; }
      }
      // The parts count only when the cut runs along a seam: where two parts meet, the median brightness is under
      // 92% of the blob's (a lit gap between touching cards is still darker than card white). A big single card has
      // no seam: its cut crosses card white and maybe a symbol.
      const of = (partOf ??= new Int32Array(N + 2 * w).fill(-1)), O = w; // part per pixel, offset by a row so p - w is in range; -1 again after use
      px.forEach((p, i) => (of[p + O] = own[i]));
      const meetV: number[] = [];
      for (const p of px) {
        const o = of[p + O], d = (q: number) => q >= -w && q < N + w && of[q + O] >= 0 && of[q + O] !== o;
        if (d(p + 1) || d(p - 1) || d(p + w) || d(p - w)) meetV.push(lo[p]);
      }
      const med = (v: number[]) => select(v, v.length >> 1);
      for (const p of px) of[p + O] = -1;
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

  if (o.hough) {
    // Hough lines: long straight edges (card sides, seams between touching cards). Cells between two lines of one
    // direction and two of another become candidates when card-shaped, white inside and edged on all four sides.
    const S2 = Math.max(1, Math.round(Math.max(w, h) / 500)), hw = Math.floor(w / S2), hh = Math.floor(h / S2);
    const NT = 180, diag = Math.ceil(Math.hypot(hw, hh)), acc = new Float32Array(NT * (2 * diag + 1));
    const cs = Array.from({ length: NT }, (_, i) => Math.cos((i * Math.PI) / NT)), sn = Array.from({ length: NT }, (_, i) => Math.sin((i * Math.PI) / NT));
    for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
      const i = y * S2 * w + x * S2; if (!edges[i]) continue;
      const ang = Math.atan2(gys[i], gxs[i]); // gradient direction = line normal
      let ti = Math.round(((ang < 0 ? ang + Math.PI : ang) / Math.PI) * NT) % NT;
      for (let d = -3; d <= 3; d++) { const tt = (ti + d + NT) % NT; const rho = Math.round(x * cs[tt] + y * sn[tt]) + diag; acc[tt * (2 * diag + 1) + rho] += 1; }
    }
    // peaks: local maxima over 5 theta x 7 rho, at least o.hough of the short side in votes
    const minV = o.hough * Math.min(hw, hh), lines: { t: number; r: number; v: number }[] = [];
    for (let tt = 0; tt < NT; tt++) for (let r = 0; r <= 2 * diag; r++) {
      const v = acc[tt * (2 * diag + 1) + r]; if (v < minV) continue;
      let peak = true;
      for (let dt = -2; dt <= 2 && peak; dt++) for (let dr = -3; dr <= 3 && peak; dr++) { if (!dt && !dr) continue; const t2 = (tt + dt + NT) % NT, r2 = dt && (tt + dt < 0 || tt + dt >= NT) ? 2 * diag - r - dr : r + dr; if (r2 >= 0 && r2 <= 2 * diag && acc[t2 * (2 * diag + 1) + r2] > v) peak = false; }
      if (peak) lines.push({ t: tt, r: r - diag, v });
    }
    lines.sort((a, b) => b.v - a.v); lines.length = Math.min(lines.length, 80);
    const meetL = (a: { t: number; r: number }, b: { t: number; r: number }): Pt | null => {
      const det = cs[a.t] * sn[b.t] - sn[a.t] * cs[b.t]; if (Math.abs(det) < 0.2) return null;
      return [((a.r * sn[b.t] - b.r * sn[a.t]) / det) * S2, ((cs[a.t] * b.r - cs[b.t] * a.r) / det) * S2];
    };
    const angD = (a: number, b: number) => { const d = Math.abs(a - b) % NT; return Math.min(d, NT - d); };
    const white = select(lo, Math.floor(N * 0.97));
    const minSide = 0.04 * Math.min(w, h), maxSide = 0.7 * Math.max(w, h);
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
      const A = lines[i], B2 = lines[j];
      if (angD(A.t, B2.t) > 12) continue; // a parallel-ish pair
      const gap = Math.abs(A.r - B2.r) * S2; if (gap < minSide || gap > maxSide) continue;
      for (let k = 0; k < lines.length; k++) for (let l = k + 1; l < lines.length; l++) {
        const C = lines[k], D = lines[l];
        if (angD(C.t, D.t) > 12 || angD(A.t, C.t) < 60) continue;
        const gap2 = Math.abs(C.r - D.r) * S2; if (gap2 < minSide || gap2 > maxSide) continue;
        const asp0 = Math.max(gap, gap2) / Math.min(gap, gap2); if (asp0 < 1.25 || asp0 > 1.95) continue;
        const pts = [meetL(A, C), meetL(C, B2), meetL(B2, D), meetL(D, A)];
        if (pts.some((p) => !p || p[0] < -2 || p[1] < -2 || p[0] > w + 2 || p[1] > h + 2)) continue;
        let quad = pts as Pt[];
        if (area(quad) < 0) quad = [quad[0], quad[3], quad[2], quad[1]];
        // inside: share of samples at least 0.75 x the photo's white
        let in1 = 0, n1 = 0;
        for (let u = 0.15; u < 0.9; u += 0.1) for (let v = 0.15; v < 0.9; v += 0.1) {
          const x = (1 - v) * ((1 - u) * quad[0][0] + u * quad[1][0]) + v * ((1 - u) * quad[3][0] + u * quad[2][0]);
          const y = (1 - v) * ((1 - u) * quad[0][1] + u * quad[1][1]) + v * ((1 - u) * quad[3][1] + u * quad[2][1]);
          n1++; in1 += +(lo[Math.round(y) * w + Math.round(x)] >= 0.75 * white);
        }
        if (in1 / n1 < 0.7) continue;
        const sides = [Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]), Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1])];
        const q2 = sides[0] > sides[1] ? [...quad.slice(1), quad[0]] : quad;
        const e = support(q2); if (e < 0.6) continue;
        if (o.hGate) { // hybrid: a line cell must sit on the card mask and be card-sized
          let inM = 0, nM = 0;
          for (let u = 0.1; u < 1; u += 0.2) for (let v = 0.1; v < 1; v += 0.2) {
            const x = Math.round((1 - v) * ((1 - u) * q2[0][0] + u * q2[1][0]) + v * ((1 - u) * q2[3][0] + u * q2[2][0]));
            const y = Math.round((1 - v) * ((1 - u) * q2[0][1] + u * q2[1][1]) + v * ((1 - u) * q2[3][1] + u * q2[2][1]));
            nM++; inM += +(masks.some((m) => m[y * w + x]));
          }
          if (inM / nM < 0.8) continue;
          if (cardArea && Math.abs(Math.log(Math.abs(area(q2)) / cardArea)) > 0.45) continue;
        }
        const c2 = { quad: q2.map(([x, y]): Pt => [x * f, y * f]), score: 0, fill: 0.97, aspect: asp0, white: in1 / n1, edge: e, size: Math.abs(area(q2)), wt: o.hw ?? 0.95 };
        c2.score = scoreOf(c2, 1.3, 1.85) * (o.hw ?? 0.95); // under a blob of the same quality: lines fill gaps the blobs leave
        cands.push(c2);
      }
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
    const W = (c: Cand) => !!(c as Cand & { wt?: number }).wt; // hLate: line cells only fill gaps the blobs leave
    for (const c of o.hLate ? [...cands.filter((c) => !W(c)), ...cands.filter(W)] : cands) {
      if (c.score < minScore) continue;
      const ov = o.ov ?? 0.3; // share of one outline inside another that counts as the same card
      if (taken.some((t) => overlap(c.quad, t.quad) > ov || overlap(t.quad, c.quad) > ov)) continue;
      taken.push(c);
    }
  };
  pick();
  // Pass 2: the cards in one photo share an aspect (same cards, same camera tilt). Rescore around the median aspect
  // of the first pick (within 0.08), so a card merged with a lit patch loses to a tighter blob.
  if (taken.length >= 3) {
    const bl = taken.filter((c) => !(c as Cand & { wt?: number }).wt), src = bl.length ? bl : taken; // blob-based picks set the aspect
    const a = src.map((c) => c.aspect).sort((x, y) => x - y)[src.length >> 1];
    for (const c of cands) c.score = scoreOf(c, a - 0.08, a + 0.08) * ((c as Cand & { wt?: number }).wt ?? 1);
    cands.sort((x, y) => y.score - x.score);
    pick();
  }
  if (o.clone && taken.length >= 3) {
    // Lattice clone: a card in a grid has neighbours one step away along its sides. Shift each taken card by the step
    // to its nearest neighbour (or side x clone) and keep copies that are white inside, edged and free.
    const white = select(lo, Math.floor(N * 0.97));
    const cen = (q: Pt[]): Pt => [q.reduce((a, p) => a + p[0], 0) / 4, q.reduce((a, p) => a + p[1], 0) / 4];
    const whiteIn = (q: Pt[]) => {
      let n = 0, hit = 0;
      for (let u = 0.15; u < 0.9; u += 0.1) for (let v = 0.15; v < 0.9; v += 0.1) {
        const x = Math.round(((1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0])) / f);
        const y = Math.round(((1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1])) / f);
        n++; if (x >= 0 && y >= 0 && x < w && y < h) hit += +(lo[y * w + x] >= 0.75 * white);
      }
      return hit / n;
    };
    const areas = taken.map((c) => Math.abs(area(c.quad))).sort((a, b) => a - b), medA = areas[areas.length >> 1];
    for (let round = 0; round < 4; round++) {
      const add2: Cand[] = [];
      for (const c of taken.filter((c) => !(c as Cand & { wt?: number }).wt)) { // seeds: blob cards only, line cells drift
        const q = c.quad, [cx, cy] = cen(q);
        for (const [i, j] of [[0, 1], [1, 2]]) {
          const sx = q[j][0] - q[i][0], sy = q[j][1] - q[i][1], L = Math.hypot(sx, sy), ux = sx / L, uy = sy / L;
          for (const sg of [1, -1]) {
            // nearest neighbour roughly along this direction sets the step
            let step = L * o.clone;
            for (const t2 of taken) {
              if (t2 === c) continue;
              const [tx, ty] = cen(t2.quad), dx = tx - cx, dy = ty - cy, along = (dx * ux + dy * uy) * sg, across = Math.abs(dx * uy - dy * ux);
              if (along > 0.8 * L && along < 1.4 * L && across < 0.3 * L) step = Math.min(step, along);
            }
            const sh = q.map(([x, y]): Pt => [x + ux * step * sg, y + uy * step * sg]);
            if (sh.some(([x, y]) => x < 0 || y < 0 || x >= img.width || y >= img.height)) continue;
            if ([...taken, ...add2].some((t2) => overlap(sh, t2.quad) > 0.3 || overlap(t2.quad, sh) > 0.3)) continue;
            if (whiteIn(sh) < 0.75) continue;
            const e = support(sh.map(([x, y]): Pt => [x / f, y / f])); if (e < 0.5) continue;
            add2.push({ ...c, quad: sh, edge: e });
          }
        }
      }
      if (!add2.length) break;
      taken.push(...add2);
    }
    void medA;
  }
  if (o.prune && taken.length >= 4) {
    // Prune: (1) size against the 75th percentile area (tiny slivers and half cards fall below, merged pairs above);
    // (2) ink: a SET card always has symbols, so its middle needs some dark or coloured pixels (blank table patches have none).
    const P = o.prune, ar = taken.map((c) => Math.abs(area(c.quad))), ref = [...ar].sort((a, b) => a - b)[Math.floor(ar.length * 0.75)];
    const ink = (q: Pt[]) => {
      const s: number[] = [], cols: number[] = [];
      for (let u = 0.2; u < 0.81; u += 0.03) for (let v = 0.2; v < 0.81; v += 0.03) {
        const x = Math.round((1 - v) * ((1 - u) * q[0][0] + u * q[1][0]) + v * ((1 - u) * q[3][0] + u * q[2][0]));
        const y = Math.round((1 - v) * ((1 - u) * q[0][1] + u * q[1][1]) + v * ((1 - u) * q[3][1] + u * q[2][1]));
        if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
        const i = (y * IW + x) * 4, mn = Math.min(data[i], data[i + 1], data[i + 2]), mx = Math.max(data[i], data[i + 1], data[i + 2]);
        s.push(mn); cols.push(mx - mn);
      }
      const wq = [...s].sort((a, b) => a - b)[Math.floor(s.length * 0.9)];
      return s.filter((m, k) => m < wq - (P.dk ?? 40) || cols[k] > (P.sat ?? 40)).length / Math.max(1, s.length);
    };
    if (P.merge) {
      // Two half-size picks side by side that make one card-shaped rectangle are one card cut in two. Halves of
      // neighbouring cards also pair up, so pairs merge best edge support first (the true card has edges all round).
      const pairs: { i: number; j: number; q: Pt[]; a: number; e: number }[] = [];
      for (let i = 0; i < taken.length; i++) for (let j = i + 1; j < taken.length; j++) {
        if (ar[i] > 0.75 * ref || ar[j] > 0.75 * ref) continue;
        const r = minAreaRect(convexHull([...taken[i].quad, ...taken[j].quad]));
        const A = (ar[i] + ar[j]) / r.area, q = r.corners, s1 = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]), s2 = Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1]);
        const asp = Math.max(s1, s2) / Math.min(s1, s2);
        if (A < 0.85 || asp < 1.3 || asp > 1.9 || r.area > 1.4 * ref || r.area < 0.7 * ref) continue;
        const q2 = s1 > s2 ? [...q.slice(1), q[0]] : q;
        pairs.push({ i, j, q: q2, a: r.area, e: support(q2.map(([x, y]): Pt => [x / f, y / f])) });
      }
      pairs.sort((x, y) => y.e - x.e);
      for (const p of pairs) {
        if (!ar[p.i] || !ar[p.j] || ar[p.i] > 0.75 * ref || ar[p.j] > 0.75 * ref) continue;
        taken[p.i] = { ...taken[p.i], quad: p.q }; ar[p.i] = p.a; ar[p.j] = 0;
      }
    }
    return taken.filter((c, i) => ar[i] >= (P.lo ?? 0.6) * ref && ar[i] <= (P.hi ?? 1.8) * ref && (!P.ink || ink(c.quad) >= P.ink)).map((c) => c.quad);
  }
  if (o.sizeKeep && taken.length >= 4) { // drop picks far from the median card size (box art, table patches, half cards)
    const ar = taken.map((c) => Math.abs(area(c.quad))), med = [...ar].sort((a, b) => a - b)[ar.length >> 1];
    return taken.filter((_, i) => Math.abs(Math.log(ar[i] / med)) < o.sizeKeep!).map((c) => c.quad);
  }
  return taken.map((c) => c.quad);
}

// R4C+ER (tuned on real phone photos): full resolution, shrunk masks, grid split along dark seams, lattice clone,
// edge regions. (The colour lab's rotKeep, which drops outlines turned against the main card direction, is left
// out: it drops the turned cards of the synthetic test scenes.)
const OPTS: Opts = { work: 1600, erode: [2, 4], grid: true, across: 0.03, need: 0.5, weak: 0.2, clone: 1.08, edgeRegions: 2, edgeFill: true };
export function outlines(img: Img, at?: { p: Pt; known: Pt[][] }, seen?: { cardArea: number }): Pt[][] {
  return outlinesWith(img, at ?? null, seen ? { ...OPTS, ...seen } : OPTS); // seen: what the photo's found cards teach
}

