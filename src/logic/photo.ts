// Find SET cards in a photo and read each one. Pure: works on ImageData-shaped pixels, no DOM.
import { cardId, type Card, type V } from './set.ts';
import { apply, area, convexHull, homography, minAreaRect, type Pt } from './geom.ts';
import { normalise, shapeScores } from './shapes.ts';

export interface Img {
  width: number;
  height: number;
  data: Uint8ClampedArray; // RGBA
}

export const CW = 100; // canonical card size, same units as the SetCard viewBox
export const CH = 150;
const WORK = 640; // segmentation runs at most this many pixels on the long side

// Otsu threshold of a 0..255 histogram.
function otsu(hist: number[], total: number): number {
  let sum = 0;
  hist.forEach((h, i) => (sum += h * i));
  let wB = 0, sB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB || wB === total) continue;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / (total - wB);
    const v = wB * (total - wB) * (mB - mF) ** 2;
    if (v > best) [best, t] = [v, i];
  }
  return t;
}

// Card outlines as quads (corners in image pixels, short side first so the card reads portrait).
export function findCards(img: Img): Pt[][] {
  const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / WORK));
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f);
  const white = new Uint8Array(w * h); // min(R, G, B): high on white card, low on table and coloured ink
  const hist: number[] = Array.from({ length: 256 }, () => 0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < f; dy++) {
        for (let dx = 0; dx < f; dx++) {
          const i = ((y * f + dy) * img.width + x * f + dx) * 4;
          r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2];
        }
      }
      const m = Math.min(r, g, b) / (f * f);
      white[y * w + x] = m;
      hist[Math.round(m)]++;
    }
  }
  const t = otsu(hist, w * h);
  const mask = white.map((m) => (m > t ? 1 : 0));

  const label = new Int32Array(w * h);
  const quads: Pt[][] = [];
  const stack: number[] = [];
  let next = 0;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || label[start]) continue;
    next++;
    label[start] = next;
    stack.push(start);
    let size = 0;
    const edge: Pt[] = [];
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const x = p % w, y = (p - x) / w;
      let border = false;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) { border = true; continue; }
        const q = ny * w + nx;
        if (!mask[q]) border = true;
        else if (!label[q]) { label[q] = next; stack.push(q); }
      }
      if (border) edge.push([x + 0.5, y + 0.5]);
    }
    if (size < Math.max(150, 0.001 * w * h)) continue;
    const hull = convexHull(edge);
    const hullArea = area(hull);
    const rect = minAreaRect(hull);
    const [a, b, c] = rect.corners;
    const sides = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
    const aspect = Math.max(...sides) / Math.min(...sides);
    // A card is a near-rectangle (hull fills its box), 2:3 ish, and mostly white (ink is under ~30%).
    if (hullArea / rect.area < 0.85 || aspect < 1.2 || aspect > 2 || size / hullArea < 0.55) continue;
    // Snap each box corner to the nearest hull point so a mildly skewed (perspective) card still fits.
    let quad = rect.corners.map((rc) => hull.reduce((m, p) => (Math.hypot(p[0] - rc[0], p[1] - rc[1]) < Math.hypot(m[0] - rc[0], m[1] - rc[1]) ? p : m)));
    if (sides[0] > sides[1]) quad = [...quad.slice(1), quad[0]];
    quads.push(quad.map(([x, y]): Pt => [x * f, y * f]));
  }
  return quads;
}

// The card inside `quad`, warped to CW x CH (bilinear).
export function warp(img: Img, quad: readonly Pt[]): Img {
  const H = homography([[0, 0], [CW, 0], [CW, CH], [0, CH]], quad);
  const data = new Uint8ClampedArray(CW * CH * 4);
  for (let y = 0; y < CH; y++) {
    for (let x = 0; x < CW; x++) {
      const [sx, sy] = apply(H, x + 0.5, y + 0.5);
      const x0 = Math.max(0, Math.min(img.width - 2, Math.floor(sx - 0.5)));
      const y0 = Math.max(0, Math.min(img.height - 2, Math.floor(sy - 0.5)));
      const fx = Math.max(0, Math.min(1, sx - 0.5 - x0)), fy = Math.max(0, Math.min(1, sy - 0.5 - y0));
      const o = (y * CW + x) * 4;
      for (let k = 0; k < 3; k++) {
        const at = (xx: number, yy: number) => img.data[(yy * img.width + xx) * 4 + k];
        data[o + k] = (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
      }
      data[o + 3] = 255;
    }
  }
  return { width: CW, height: CH, data };
}

export interface Features {
  count: number; // shapes found (vertical bands of ink)
  shape: [number, number, number]; // mean template agreement per shape (0..1): diamond, oval, squiggle (see shapes.ts)
  interior: number; // ink fraction inside the shape away from its outline: solid ~1, striped ~0.4, open ~0
  hue: number; // degrees, of the mean ink colour relative to the card's white
  heights: number[];
  cost: number; // how badly the layout fit explains the ink, in entries (0 = perfectly)
  margin: number; // symbol entries the best layout with another count gets wrong beyond the chosen fit (0 = a tie) // px height of each shape (a card is 150 px tall): equal on a clean read, tall when shapes merged
}

const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];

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
export function fitLayout(span: number[][]): Fit | null {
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
  return { ...best, margin: Math.min(99, other - best.cost) };
}

// Measurements of a canonical card (see warp), or null when there is no readable ink.
export function features(card: Img): Features | null {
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
  const ink = new Uint8Array(CW * CH);
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      if (Math.min(at(x, y, 0) / bg[0], at(x, y, 1) / bg[1], at(x, y, 2) / bg[2]) < 0.7) ink[y * CW + x] = 1;
    }
  }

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
  const fit = fitLayout(lo.map((l, a) => l.map((v, t) => hi[a][t] - v)));
  if (!fit) return null;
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
  if (!real.length) return null;

  const score = [0, 0, 0];
  let inner = 0, innerInk = 0;
  const sum = [0, 0, 0];
  let n = 0;
  for (const b of real) {
    // Fill holes: flood the outside of the shape inside its box (padded by 1); whatever is not reached is the shape.
    const bw = b.x1 - b.x0 + 3, bh = b.y1 - b.y0 + 3;
    const out = new Uint8Array(bw * bh);
    const inkAt = (i: number, j: number) => i > 0 && j > 0 && i < bw - 1 && j < bh - 1 && ink[(b.y0 + j - 1) * CW + b.x0 + i - 1] === 1;
    const st = [0];
    out[0] = 1;
    while (st.length) {
      const p = st.pop()!;
      const i = p % bw, j = (p - i) / bw;
      for (const [ni, nj] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) {
        if (ni < 0 || nj < 0 || ni >= bw || nj >= bh) continue;
        const q = nj * bw + ni;
        if (!out[q] && !inkAt(ni, nj)) { out[q] = 1; st.push(q); }
      }
    }
    for (let j = 1; j < bh - 1; j++) {
      for (let i = 1; i < bw - 1; i++) {
        if (out[j * bw + i]) continue;
        const x = b.x0 + i - 1, y = b.y0 + j - 1;
        if (ink[y * CW + x]) { n++; for (let k = 0; k < 3; k++) sum[k] += at(x, y, k) / bg[k]; }
        // Interior: 4 px from the outside in every direction.
        let deep = true;
        for (let d = -4; d <= 4 && deep; d++) {
          if (out[(j + d) * bw + i - 4] || out[(j + d) * bw + i + 4] || out[(j - 4) * bw + i + d] || out[(j + 4) * bw + i + d]) deep = false;
          if (j - 4 < 0 || j + 4 >= bh || i - 4 < 0 || i + 4 >= bw) deep = false;
        }
        if (deep) { inner++; innerInk += ink[y * CW + x]; }
      }
    }
    // the filled shape, deskewed and resampled to the template grid
    // opened (eroded then dilated, radius 2) so a thin smudge stub sticking out of the shape is cut off
    const isIn = (i: number, j: number) => i > 0 && j > 0 && i < bw - 1 && j < bh - 1 && !out[j * bw + i];
    const near = (f: (i: number, j: number) => boolean, i: number, j: number, all: boolean) => {
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) if (f(i + di, j + dj) !== all) return !all;
      return all;
    };
    const er = new Uint8Array(bw * bh);
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) er[j * bw + i] = +near(isIn, i, j, true);
    const inEr = (i: number, j: number) => i >= 0 && j >= 0 && i < bw && j < bh && er[j * bw + i] === 1;
    const opened = (i: number, j: number) => isIn(i, j) && near(inEr, i, j, false);
    const pts: Pt[] = [];
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) if (opened(i, j)) pts.push([i, j]);
    const m = normalise(pts, opened);
    shapeScores(m).forEach((v, k) => (score[k] += v / real.length));
  }
  const [r, g, bl] = sum.map((v) => v / n);
  const max = Math.max(r, g, bl), min = Math.min(r, g, bl), d = max - min || 1e-6;
  const hue = (max === r ? ((g - bl) / d + 6) % 6 : max === g ? (bl - r) / d + 2 : (r - g) / d + 4) * 60;
  return { count: real.length, shape: score as [number, number, number], interior: inner ? innerInk / inner : 0, hue, heights: real.map((b) => (fit.axis === 0 ? b.y1 - b.y0 : b.x1 - b.x0) + 1), margin: fit.margin, cost: fit.cost };
}

// Feature thresholds tuned on the synthetic fixtures (see photo.test.ts); real photos may need retuning.
export function classify(f: Features): Card | null {
  if (f.count < 1 || f.count > 3) return null;
  const shape = f.shape.indexOf(Math.max(...f.shape)) as V;
  const shading: V = f.interior > 0.7 ? 0 : f.interior > 0.1 ? 1 : 2;
  // midway between the ink hues (red ~352, green ~155, purple ~259 on the fixtures)
  const colour: V = f.hue >= 73 && f.hue < 206 ? 1 : f.hue >= 206 && f.hue < 306 ? 2 : 0;
  return [(f.count - 1) as V, shape, shading, colour];
}

// Confidence per attribute (ATTRS order), 0.5..1: a logistic of how far each feature is from the nearest
// classify threshold (0.5 = on a threshold). A heuristic, not a calibrated probability; scales picked so clean
// fixture cards read ~95-100% (see photo.test.ts).
const sure = (margin: number, scale: number) => 1 / (1 + Math.exp(-margin / scale));
export function confidence(f: Features): [number, number, number, number] {
  const hues = [73, 206, 306].map((t) => { const d = Math.abs(f.hue - t) % 360; return Math.min(d, 360 - d); });
  const tall = Math.max(...f.heights);
  const [best, second] = [...f.shape].sort((a, b) => b - a);
  return [
    // number: symbols of equal length, and a clear win of the chosen layout over every layout with another count
    Math.min(sure(Math.min(...f.heights) / tall - 0.8, 0.03), sure(f.margin - 3, 1.5), sure(12 - f.cost, 2)),
    // shape: gap between the best and second-best template overlap
    sure(best - second, 0.03),
    sure(Math.min(Math.abs(f.interior - 0.1), Math.abs(f.interior - 0.7)), 0.025),
    sure(Math.min(...hues), 5),
  ];
}

export interface Detected {
  quad: Pt[];
  card: Card | null; // null: found a card but could not read it
  conf: [number, number, number, number] | null; // per attribute, with `card`
}

export function detectCards(img: Img): Detected[] {
  return findCards(img).map((quad) => {
    const f = features(warp(img, quad));
    const card = f && classify(f);
    return { quad, card, conf: card && f ? confidence(f) : null };
  });
}

export const detectedIds = (found: readonly Detected[]) => [...new Set(found.flatMap((d) => (d.card ? [cardId(d.card)] : [])))];
