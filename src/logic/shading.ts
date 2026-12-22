// Shading of one symbol from its inside (`Shade` from features: darkness of the pixels 4 px inside the outline, 1 = card
// white). Values: 0 solid, 1 striped, 2 open (set.ts order). Only the mean tone counts, so stripes too fine or too
// blurred to see still read as striped: they tint the inside.
import type { Shade } from './photo.ts';
import { select } from './select.ts';

const median = (a: ArrayLike<number>) => select(a, a.length >> 1);
export const hasInterior = (s: Shade) => s.v.reduce((n, v) => n + (Number.isNaN(v) ? 0 : 1), 0) >= 20;

// tint: how much darker the inside is than the paper round the symbol (0 = the same). level: the inside on a scale from
// card white (0) to the outline ink (1), so ink strength and light cancel. Both use the median over columns of the
// column means: a smudge covers a few columns only.
export function tone(s: Shade): { tint: number; level: number } {
  const cols: number[] = [];
  for (let x = 0; x < s.w; x++) {
    let t = 0, n = 0;
    for (let y = 0; y < s.h; y++) { const v = s.v[y * s.w + x]; if (!Number.isNaN(v)) { t += v; n++; } }
    if (n) cols.push(t / n);
  }
  const m = median(cols);
  return { tint: s.paper - m, level: (1 - m) / Math.max(0.05, 1 - s.ink) };
}

// Cuts set on 1620 labelled single-card pictures and 228 cards of our own photos, checked on 1377 + 361 others
export const OPEN = 0.055, SOLID = 0.8;
export const shadeOf = ({ tint, level }: { tint: number; level: number }) => (level > SOLID ? 0 : tint > OPEN ? 1 : 2);
