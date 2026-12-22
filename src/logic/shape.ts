// Shape of each symbol's filled mask (TW x TH, normalised along its own axes by `normalise`, so the symbol fills
// the grid end to end). Values: 0 diamond, 1 oval, 2 squiggle (set.ts order).
import { templates, TH, TW } from './shapes.ts';

// Nearest art: three numbers per mask, each over a fixed spread, compared with the same numbers on the app art; nearest
// wins. fill = share of the box filled (diamonds ~half); ends = mean height of the outer 20% of columns over the
// tallest (diamond tips thin); bend = mean distance of the centreline from its straight-line trend (squiggles bend).
const SC = [0.1, 0.15, 0.02];
export const shapeNumbers = (m: Uint8Array): number[] => {
  const w: number[] = [], c: number[] = []; // per column: ink height and its centre
  for (let i = 0; i < TW; i++) { let n = 0, s = 0; for (let j = 0; j < TH; j++) if (m[j * TW + i]) { n++; s += j; } w.push(n); c.push(n ? s / n : TH / 2); }
  const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length, k = Math.round(TW * 0.2), top = Math.max(...w) || 1;
  const mx = (TW - 1) / 2, my = mean(c), b = mean(c.map((v, i) => (i - mx) * (v - my))) / mean(c.map((_, i) => (i - mx) ** 2));
  return [mean(w) / TH, mean([...w.slice(0, k), ...w.slice(-k)]) / top, mean(c.map((v, i) => Math.abs(v - my - b * (i - mx)))) / TH].map((v, i) => v / SC[i]);
};
let art: number[][] | null = null;
export function shapeNearest(m: Uint8Array): number {
  const x = shapeNumbers(m), d = (art ??= templates().map((v) => shapeNumbers(v[0]))).map((c) => c.reduce((s, v, i) => s + (v - x[i]) ** 2, 0));
  return d.indexOf(Math.min(...d));
}
