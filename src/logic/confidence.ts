// How likely each attribute of a read card is right, 0..1. Per attribute a logistic regression on: how clearly the
// reading won, how good the picture is, and the rest of the photo (an equal card, the shading tones of its other cards).
// Weights fitted on 31,025 readings of labelled cards, clean and spoiled (blur, noise, fading, moved outlines).
import type { Detected, Features } from './photo.ts';
import { cardTone, OPEN, SOLID } from './shading.ts';

export const SURE = 0.98; // below this the card is marked to check

// bias, the attribute's own margins, then `quality`, checks that disagree, equal card in the photo
const WEIGHTS = {
  number: [5.41, 0.0185, -3.01, -5.53, 1.24, -1.84, -0.748, -20.8, -0.512], // checks count among its margins
  shape: [0.123, 5.54, 1.35, -3.75, -0.0822, 1.93, -0.278, -0.487],
  shading: [1.99, 1.27, 1.51, 1.81, -1.03, -0.147, -12.9, -0.361, -1.55, 2.14], // last: log chance in this photo
  colour: [1.21, 1.62, 1.6, -0.916, -0.121, 2.8, -0.197, 1.38],
};
// Usual tones per shading (solid, striped, open): mean of x and y (`spot`), then var x, covariance, var y
const TONES = [[0.877, 0.979, 0.0152, 0.00404, 0.00235], [0.391, 0.348, 0.00299, -0.000986, 0.0144], [0.176, 0.0904, 0.00103, 0.00157, 0.0137]];
const PRIOR = 6; // the usual tones count as much as this many cards of the photo

const score = (w: number[], x: number[]) => 1 / (1 + Math.exp(-x.reduce((s, v, i) => s + v * w[i + 1], w[0])));
const gap = (v: number[]) => { const [a, b] = [...v].sort((p, q) => q - p); return a - b; };
const sum = (v: number[]) => v.reduce((s, t) => s + t, 0);
const spot = (f: Features) => { const { tint, level } = cardTone(f.tones); return [Math.sqrt(Math.max(tint + 0.03, 0)), Math.min(level, 1.3)]; };

// Chance of each shading for a tone: heavy-tailed bells (Student t, 4 degrees), so an odd card does not count as certain.
const chances = ([x, y]: number[], tones: number[][]) => {
  const p = tones.map(([mx, my, a, b, c]) => {
    const det = a * c - b * b, u = x - mx, v = y - my;
    return det ** -0.5 * (1 + (c * u * u - 2 * b * u * v + a * v * v) / det / 4) ** -3;
  });
  return p.map((v) => v / sum(p));
};
// The usual tones moved towards those of this photo's cards: a dim or faded photo shifts all of them alike.
function adapt(spots: number[][]) {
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
export function rate<T extends Detected>(found: T[]): T[] {
  const tones = adapt(found.flatMap((d) => (d.read ? [spot(d.read)] : [])));
  return found.map((d) => {
    const { read: f, card } = d;
    if (!f || !card || !d.conf) return d;
    const { tint, level } = cardTone(f.tones), k = f.misfits.length, tints = f.tones.map((t) => t.tint);
    const costs = f.costs.map((c) => Math.min(c, 60)), fits = [0, 1, 2].map((s) => Math.log(sum(f.misfits.map((m) => m[s]))));
    const off = f.checks.filter((n) => n !== f.checks[0]).length;
    const twin = +(found.filter((e) => String(e.card) === String(card)).length > 1); // a deck has every card once
    const quality = [Math.log(f.strength), Math.log(sum(f.misfits.map((m) => Math.min(...m))) / k), Math.log1p(Math.min(...costs)), Math.max(...tints) - Math.min(...tints)];
    const rest = [...quality, off, twin];
    // `margin`: the best against the second best (shading: the tint against its limit). Two that are as good as equal give 0.5 at most, whatever the rest says.
    const won = (w: number[], margin: number, steep: number, more: number[]) => Math.min(score(w, [margin, ...more]), score([0, steep], [margin]));
    return { ...d, conf: [
      won(WEIGHTS.number, Math.min(gap(costs.map((c) => -c)), 25), 3, [+(off === 1), +(off > 1), ...quality, twin]),
      won(WEIGHTS.shape, Math.min(gap(fits.map((v) => -v)) * Math.sqrt(k), 12), 20, rest),
      won(WEIGHTS.shading, Math.min(Math.abs(Math.log(Math.max(tint, 0.004) / OPEN)), 1.5), 40, [Math.min(Math.abs(level - SOLID), 0.4), ...rest, Math.log(Math.max(chances(spot(f), tones)[card[2]], 1e-3))]),
      won(WEIGHTS.colour, Math.min(gap(f.colour), 12), 3, rest),
    ] };
  });
}
