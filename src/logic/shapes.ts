// Shape outlines from the app's own art (src/assets/shape-*.svg), shared by the photo reader's templates and the
// synthetic fixtures, plus the filled template masks the reader compares each detected symbol against.
import diamondSvg from '../assets/shape-diamond.svg?raw';
import ovalSvg from '../assets/shape-oval.svg?raw';
import squiggleSvg from '../assets/shape-squiggle.svg?raw';
import type { Pt } from './geom.ts';

const nums = (s: string) => (s.match(/-?[\d.]+/g) ?? []).map(Number);

// Outline polygon (in the 60 x 30 viewBox) of a shape file: <polygon points>, <rect rx> or a path of M/C/Z.
function outline(raw: string): Pt[] {
  const pts = raw.match(/points="([^"]+)"/);
  if (pts) {
    const n = nums(pts[1]);
    return n.flatMap((_, i) => (i % 2 ? [] : [[n[i], n[i + 1]] as Pt]));
  }
  const rect = raw.match(/<rect ([^>]+)>/);
  if (rect) {
    const a = (k: string) => Number(rect[1].match(new RegExp(`\\b${k}="([^"]+)"`))?.[1] ?? 0);
    const [x, y, w, h, r] = [a('x'), a('y'), a('width'), a('height'), a('rx')];
    const out: Pt[] = [];
    const centres: Pt[] = [[x + w - r, y + r], [x + w - r, y + h - r], [x + r, y + h - r], [x + r, y + r]];
    centres.forEach(([cx, cy], q) => {
      for (let s = 0; s <= 8; s++) {
        const t = ((q - 1) * Math.PI) / 2 + (s / 8) * (Math.PI / 2);
        out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
      }
    });
    return out;
  }
  const d = raw.match(/ d="([^"]+)"/)![1];
  const tok = d.match(/[MCZ]|-?[\d.]+/g)!;
  const out: Pt[] = [];
  let cur: Pt = [0, 0];
  for (let i = 0; i < tok.length; ) {
    const t = tok[i++];
    if (t === 'M') cur = [Number(tok[i++]), Number(tok[i++])];
    else if (t === 'C' || !Number.isNaN(Number(t))) {
      if (t !== 'C') i--;
      const [x1, y1, x2, y2, x3, y3] = tok.slice(i, i + 6).map(Number);
      i += 6;
      for (let s = 1; s <= 16; s++) {
        const u = s / 16, v = 1 - u;
        out.push([
          v ** 3 * cur[0] + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u ** 3 * x3,
          v ** 3 * cur[1] + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u ** 3 * y3,
        ]);
      }
      cur = [x3, y3];
    }
  }
  return out;
}

// Outline per shape value (diamond, oval, squiggle), in the 60 x 30 viewBox.
export const OUTLINES: Pt[][] = [diamondSvg, ovalSvg, squiggleSvg].map(outline);

export const TW = 48, TH = 24; // template grid; a symbol is resampled to this size

// Resample a filled shape, given as its pixel centres and a membership test, to TW x TH along its own principal
// axes (image moments): undoes leftover rotation from the card warp and scales to the shape's extent.
export function normalise(pts: readonly Pt[], filled: (x: number, y: number) => boolean): Uint8Array {
  const m = new Uint8Array(TW * TH);
  if (!pts.length) return m;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length; my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const t = 0.5 * Math.atan2(2 * sxy, sxx - syy), c = Math.cos(t), s = Math.sin(t);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, y] of pts) {
    const u = (x - mx) * c + (y - my) * s, v = -(x - mx) * s + (y - my) * c;
    u0 = Math.min(u0, u - 0.5); u1 = Math.max(u1, u + 0.5); v0 = Math.min(v0, v - 0.5); v1 = Math.max(v1, v + 0.5);
  }
  for (let j = 0; j < TH; j++) {
    for (let i = 0; i < TW; i++) {
      const u = u0 + ((i + 0.5) / TW) * (u1 - u0), v = v0 + ((j + 0.5) / TH) * (v1 - v0);
      m[j * TW + i] = filled(Math.round(mx + u * c - v * s), Math.round(my + u * s + v * c)) ? 1 : 0;
    }
  }
  return m;
}

// Filled template (outline plus the 1.5-unit half stroke), rasterised at 2 px per unit (about a warped card's
// scale) and normalised like a detected symbol. Each also gets its mirror images: a card can lie either way up
// and the squiggle is not mirror-symmetric.
function template(poly: Pt[]): Uint8Array[] {
  const K = 2, H = 1.5, W = 60 * K, Hh = 30 * K;
  const g = new Uint8Array(W * Hh);
  const pts: Pt[] = [];
  for (let j = 0; j < Hh; j++) {
    for (let i = 0; i < W; i++) {
      const x = (i + 0.5) / K, y = (j + 0.5) / K;
      let inside = false, d2 = Infinity;
      for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
        const [ax, ay] = poly[l], [bx, by] = poly[k];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        d2 = Math.min(d2, (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2);
      }
      if (inside || d2 < H * H) { g[j * W + i] = 1; pts.push([i, j]); }
    }
  }
  const m = normalise(pts, (x, y) => x >= 0 && y >= 0 && x < W && y < Hh && g[y * W + x] === 1);
  const flip = (fx: boolean, fy: boolean) =>
    m.map((_, k) => { const i = k % TW, j = (k - i) / TW; return m[(fy ? TH - 1 - j : j) * TW + (fx ? TW - 1 - i : i)]; });
  return [m, flip(true, false), flip(false, true), flip(true, true)];
}
let cache: Uint8Array[][] | null = null;
export const templates = () => (cache ??= OUTLINES.map(template));

// Score per shape, 0..1: agreement of a TW x TH mask with that shape's template, counted only on the pixels where
// the three templates disagree (most of a symbol's box is inside every shape and says nothing). Each mirror
// image is tried with all three templates flipped alike; the best flip counts.
export function shapeScores(m: Uint8Array): [number, number, number] {
  const ts = templates();
  const best: [number, number, number] = [0, 0, 0];
  for (let f = 0; f < 4; f++) {
    const hit = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < m.length; i++) {
      const a = ts[0][f][i], b = ts[1][f][i], c = ts[2][f][i];
      if (a === b && b === c) continue;
      n++;
      if (a === m[i]) hit[0]++;
      if (b === m[i]) hit[1]++;
      if (c === m[i]) hit[2]++;
    }
    for (let k = 0; k < 3; k++) best[k] = Math.max(best[k], n ? hit[k] / n : 0);
  }
  return best;
}
