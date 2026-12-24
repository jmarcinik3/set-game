// How likely each attribute of a read card is right, 0..1. Per attribute a logistic regression on: how clearly the
// reading won, how good the picture is, and the rest of the photo (an equal card, the shading tones of its other cards).
// Weights fitted on 31,025 readings of labelled cards, clean and spoiled (blur, noise, fading, moved outlines).
import type { Params } from './params.ts';
import type { Detected, Features } from './photo.ts';
import { cardTone } from './shading.ts';

const score = (w: number[], x: number[]) => 1 / (1 + Math.exp(-x.reduce((s, v, i) => s + v * w[i + 1], w[0])));
const gap = (v: number[]) => { const [a, b] = [...v].sort((p, q) => q - p); return a - b; };
const sum = (v: number[]) => v.reduce((s, t) => s + t, 0);
const spot = (f: Features, par: Params['confidence']) => { const { tint, level } = cardTone(f.tones); return [Math.sqrt(Math.max(tint + par.tintShift, 0)), Math.min(level, par.maxLevel)]; };

// Chance of each shading for a tone: heavy-tailed bells (Student t, 4 degrees), so an odd card does not count as certain.
const chances = ([x, y]: number[], tones: number[][]) => {
  const p = tones.map(([mx, my, a, b, c]) => {
    const det = a * c - b * b, u = x - mx, v = y - my;
    return det ** -0.5 * (1 + (c * u * u - 2 * b * u * v + a * v * v) / det / 4) ** -3;
  });
  return p.map((v) => v / sum(p));
};
// The usual tones moved towards those of this photo's cards: a dim or faded photo shifts all of them alike.
function adapt(spots: number[][], { tones: TONES, prior: PRIOR }: Params['confidence']) {
  let tones = TONES;
  for (let round = 0; round < 4; round++) {
    const r = spots.map((s) => chances(s, tones));
    tones = TONES.map(([mx, my, a, b, c], k) => {
      const n = PRIOR + sum(r.map((q) => q[k])), mean = (m: number, f: (s: number[]) => number) => (PRIOR * m + sum(spots.map((s, i) => r[i][k] * f(s)))) / n;
      const x = mean(mx, (s) => s[0]), y = mean(my, (s) => s[1]);
      return [x, y, mean(a, (s) => (s[0] - x) ** 2), mean(b, (s) => (s[0] - x) * (s[1] - y)), mean(c, (s) => (s[1] - y) ** 2)];
    });
  }
  return tones;
}

// The cards of one photo with their confidence. Unread and corrected cards (`conf` null) stay without one.
export function rate<T extends Detected>(found: T[], { confidence: par, shading: { open: OPEN, solid: SOLID } }: Params): T[] {
  const { weights: WEIGHTS, maxMargin: most, tie } = par;
  const tones = adapt(found.flatMap((d) => (d.read ? [spot(d.read, par)] : [])), par);
  return found.map((d) => {
    const { read: f, card } = d;
    if (!f || !card || !d.conf) return d;
    const { tint, level } = cardTone(f.tones), k = f.misfits.length, tints = f.tones.map((t) => t.tint);
    const costs = f.costs.map((c) => Math.min(c, par.maxCost)), fits = [0, 1, 2].map((s) => Math.log(sum(f.misfits.map((m) => m[s]))));
    const off = f.checks.filter((n) => n !== f.checks[0]).length;
    const twin = +(found.filter((e) => String(e.card) === String(card)).length > 1); // a deck has every card once
    const quality = [Math.log(f.strength), Math.log(sum(f.misfits.map((m) => Math.min(...m))) / k), Math.log1p(Math.min(...costs)), Math.max(...tints) - Math.min(...tints)];
    const rest = [...quality, off, twin];
    // `margin`: the best against the second best (shading: the tint against its limit). Two that are as good as equal give 0.5 at most, whatever the rest says.
    const won = (w: number[], margin: number, steep: number, more: number[]) => Math.min(score(w, [margin, ...more]), score([0, steep], [margin]));
    return { ...d, conf: [
      won(WEIGHTS.number, Math.min(gap(costs.map((c) => -c)), most.number), tie.number, [+(off === 1), +(off > 1), ...quality, twin]),
      won(WEIGHTS.shape, Math.min(gap(fits.map((v) => -v)) * Math.sqrt(k), most.shape), tie.shape, rest),
      won(WEIGHTS.shading, Math.min(Math.abs(Math.log(Math.max(tint, par.minTint) / OPEN)), most.shading), tie.shading, [Math.min(Math.abs(level - SOLID), par.maxLevelMargin), ...rest, Math.log(Math.max(chances(spot(f, par), tones)[card[2]], par.minChance))]),
      won(WEIGHTS.colour, Math.min(gap(f.colour), most.colour), tie.colour, rest),
    ] };
  });
}
