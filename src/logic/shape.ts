// Shape of one symbol: which of the app's own drawings, seen through a blur, explains its darkness best. A symbol is
// drawn as paper + its outline + the outline's blur + its inside, each in any strength, so open, striped, solid, faint
// and blurred symbols all fit without knowing which it is, and gaps in the outline hardly matter.
// Values: 0 diamond, 1 oval, 2 squiggle (set.ts order).
import type { Pt } from './geom.ts';
import type { Params } from './params.ts';
import { OUTLINES, toPoly } from './shapes.ts';

type Par = Params['shape']; // `grid` over the symbol's box and a margin round it (`room`)

// For each drawing (the squiggle also mirrored): the four parts on the grid, made orthonormal (Gram-Schmidt), so that a
// fit is four dot products.
const parts = new Map<Par, Float32Array[][]>();
const drawing = (shape: number, flip: number, par: Par): Float32Array[] => {
  const [W, H] = par.grid;
  const xs = OUTLINES[shape].map((p) => p[0]), ys = OUTLINES[shape].map((p) => p[1]);
  const on = (v: number, a: number[], n: number) => ((v - Math.min(...a)) / (Math.max(...a) - Math.min(...a)) - 0.5) * (n / par.room);
  const poly = OUTLINES[shape].map(([x, y]): Pt => [W / 2 + flip * on(x, xs, W), H / 2 + on(y, ys, H)]);
  const out = [0, 1, 2, 3].map(() => new Float32Array(W * H));
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const { inside, d2 } = toPoly(poly, i + 0.5, j + 0.5), q = j * W + i;
    [1, Math.exp(-d2 / par.outline), Math.exp(-d2 / par.blur), 1 / (1 + Math.exp((inside ? -par.inside : par.inside) * Math.sqrt(d2)))].forEach((v, k) => { out[k][q] = v; });
  }
  out.forEach((a, k) => {
    for (const e of out.slice(0, k)) { const t = dot(a, e); for (let i = 0; i < a.length; i++) a[i] -= t * e[i]; }
    const n = Math.sqrt(dot(a, a));
    for (let i = 0; i < a.length; i++) a[i] /= n;
  });
  return out;
};
const dot = (a: Float32Array, b: Float32Array) => { let t = 0; for (let i = 0; i < a.length; i++) t += a[i] * b[i]; return t; };

// Per shape: the share of the symbol's variance its drawing leaves unexplained (0 = a perfect fit). `at`: smoothed
// darkness of the card, `b`: the symbol's box.
export function misfit(at: (x: number, y: number) => number, b: { x0: number; x1: number; y0: number; y1: number }, par: Par): [number, number, number] {
  const [W, H] = par.grid, w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1, v = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const s = ((i + 0.5) / W - 0.5) * par.room, t = ((j + 0.5) / H - 0.5) * par.room; // along and across the symbol
    const [x, y] = h > w ? [-t, s] : [s, t];
    v[j * W + i] = at(Math.round((b.x0 + b.x1) / 2 + x * w), Math.round((b.y0 + b.y1) / 2 + y * h));
  }
  const all = dot(v, v), mean = v.reduce((t, a) => t + a, 0) / v.length, total = Math.max(1e-9, all - mean * mean * v.length);
  let own = parts.get(par);
  if (!own) parts.set(par, (own = [drawing(0, 1, par), drawing(1, 1, par), drawing(2, 1, par), drawing(2, -1, par)]));
  const e = own.map((p) => Math.max(1e-6, (all - p.reduce((t, a) => t + dot(a, v) ** 2, 0)) / total));
  return [e[0], e[1], Math.min(e[2], e[3])];
}
