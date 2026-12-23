import { describe, expect, it } from 'vitest';
import { scene, type SceneOpts } from './fixtures/scene.ts';
import { classify, confidence, detectAt, detectCards, features, flatten, warp, type Img } from './photo.ts';
import { outlines } from './outline.ts';
import { ATTRS, DECK } from './set.ts';
import { centre, dist, type Pt } from './geom.ts';

const apart = (a: readonly Pt[], b: readonly Pt[]) => dist(centre(a), centre(b));
// a true card straightened, its short side across
const upright = (img: Img, q: Pt[]) => warp(img, dist(q[0], q[1]) > dist(q[1], q[2]) ? [q[1], q[2], q[3], q[0]] : q);

// Pair each true card with the detected quad whose centre is nearest (within a quarter card).
function run(o: SceneOpts) {
  const { img, truth } = scene(o);
  const found = detectCards(img);
  return truth.map((t) => {
    const d = found.find((f) => apart(f.quad, t.corners) < dist(t.corners[0], t.corners[1]) / 4);
    return { truth: t.card, card: d ? d.card : undefined };
  });
}

// Fixture set: 6 seeds x 4 conditions, 12 cards each (288 cards).
const CONDITIONS: Omit<SceneOpts, 'seed'>[] = [
  { light: 0, noise: 0, rotate: 0, perspective: 0 },
  { light: 0.5, noise: 12, rotate: 20, perspective: 0.06 },
  { light: 1, noise: 25, rotate: 30, perspective: 0.1, width: 1200, height: 900 },
  { light: 0.6, noise: 15, rotate: 25, perspective: 0.08, width: 640, height: 480 },
];
const SCENES = CONDITIONS.flatMap((c) => Array.from({ length: 6 }, (_, s) => ({ ...c, seed: s + 1 })));

describe('photo pipeline on synthetic fixtures', { timeout: 120_000 }, () => {
  it('finds every card (segmentation)', () => {
    for (const o of SCENES) {
      const { img, truth } = scene(o);
      expect(outlines(img).length, `seed ${o.seed}`).toBe(truth.length);
    }
  });

  it('a tap finds a missed card, and nothing on bare table or a known card', () => {
    for (const seed of [1, 2, 3]) {
      const { img, truth } = scene({ ...CONDITIONS[1], seed });
      const found = detectCards(img);
      for (const t of truth.slice(0, 3)) {
        const [tx, ty] = centre(t.corners);
        const known = found.filter((f) => apart(f.quad, t.corners) > 20).map((f) => f.quad);
        expect(known.length, `seed ${seed}`).toBe(truth.length - 1);
        expect(detectAt(img, tx, ty, known)?.card, `seed ${seed} ${String(t.card)}`).toEqual(t.card);
        expect(detectAt(img, tx, ty, found.map((f) => f.quad)), 'known card').toBeNull();
      }
      expect(detectAt(img, 3, 3, found.map((f) => f.quad)), 'table corner').toBeNull();
    }
  });

  it('reads all 81 cards on a clean table', () => {
    for (let k = 0; k < 81; k += 9) {
      const { img, truth } = scene({ seed: 99, cards: DECK.slice(k, k + 9), light: 0, noise: 0, rotate: 0, perspective: 0 });
      const found = detectCards(img);
      for (const t of truth) {
        const d = found.find((f) => apart(f.quad, t.corners) < 20);
        expect(d?.card, String(t.card)).toEqual(t.card);
        for (const c of d!.conf!) expect(c, `confidence ${String(t.card)}`).toBeGreaterThan(0.8);
      }
    }
  });

  it('per-attribute accuracy >= 95% under rotation, perspective, light and noise', () => {
    const right = [0, 0, 0, 0];
    let total = 0, missed = 0;
    for (const o of SCENES) {
      for (const r of run(o)) {
        total++;
        if (!r.card) { missed++; continue; }
        ATTRS.forEach((_, i) => (right[i] += r.card![i] === r.truth[i] ? 1 : 0));
        if (r.card[1] !== r.truth[1]) console.log('shape miss', o.seed, String(r.truth), '->', String(r.card));
      }
    }
    const acc = Object.fromEntries(ATTRS.map((a, i) => [a, +(right[i] / total).toFixed(3)]));
    console.log(`fixtures: ${total} cards, ${missed} not found/unread`, acc);
    for (const a of ATTRS) expect(acc[a]).toBeGreaterThanOrEqual(0.95);
  });

  it('warp + features of a single card are stable', () => {
    const { img, truth } = scene({ seed: 5, cards: [[2, 2, 1, 2]], width: 300, height: 300 });
    const f = features(warp(img, outlines(img)[0]))!;
    expect(classify(f)).toEqual(truth[0].card);
  });

  it('confidence drops near a threshold, for a poor layout fit and a tone near a shading cut', () => {
    const clean = { count: 2, shape: [0.95, 0.6, 0.55] as [number, number, number], shading: [1, 0, 0] as [number, number, number], colour: [0, 1, 0] as [number, number, number], cost: 2, tones: [{ tint: 0.9, level: 1.05 }], checks: [2, 2, 2] };
    for (const c of confidence(clean)) expect(c).toBeGreaterThan(0.99);
    expect(confidence({ ...clean, shape: [0.8, 0.8, 0.5] })[1]).toBeCloseTo(0.5);
    expect(confidence({ ...clean, colour: [0.5, 0.49, 0.01] })[3]).toBeLessThan(0.8);
    expect(confidence({ ...clean, tones: [{ tint: 0.05, level: 0.15 }] })[2], 'between open and striped').toBeLessThan(0.7);
    expect(confidence({ ...clean, tones: [{ tint: 0.5, level: 0.78 }] })[2], 'between striped and solid').toBeLessThan(0.7);
    expect(confidence({ ...clean, cost: 20 })[0]).toBeLessThan(0.05);
    expect(confidence({ ...clean, checks: [clean.count, clean.count, clean.count] })[0], 'checks agree').toBeGreaterThan(0.99);
    const other = clean.count === 1 ? 2 : 1;
    expect(confidence({ ...clean, checks: [clean.count, clean.count, other] })[0], 'one check disagrees: to check').toBeLessThan(0.9);
    expect(confidence({ ...clean, checks: [clean.count, other, other] })[0], 'two disagree').toBeLessThan(0.5);
  });
  it('counts symbols joined by a smudge (grey dirt or smeared ink)', () => {
    const multi = DECK.filter((c) => c[0] > 0);
    for (const smudge of [{ width: 4, dark: 0.65 }, { width: 12, dark: 0.45, ink: true }]) {
      let n = 0, right = 0, shape = 0;
      for (let seed = 1; seed <= 4; seed++) {
        const cards = Array.from({ length: 12 }, (_, k) => multi[(seed * 37 + k * 11) % multi.length]);
        for (const r of run({ seed, cards, light: 0.5, noise: 12, rotate: 20, perspective: 0.06, smudge })) {
          n++;
          if (r.card && r.card[0] === r.truth[0]) right++;
          if (r.card && r.card[1] === r.truth[1]) shape++;
        }
      }
      expect(right / n, `count, ${JSON.stringify(smudge)}`).toBeGreaterThanOrEqual(0.95);
      expect(shape / n, `shape, ${JSON.stringify(smudge)}`).toBeGreaterThanOrEqual(0.95);
    }
  });

  it('reads a symbol whose outline is half faded by glare', () => {
    const { img, truth } = scene({ seed: 5, cards: DECK.filter((c) => c[0] === 1 && c[1] === 0 && c[2] === 2), light: 0, noise: 0, rotate: 0, perspective: 0 });
    for (const { card, corners: q } of truth) {
      const c = upright(img, q);
      const white = [0, 1, 2].map((k) => c.data[(75 * 100 + 8) * 4 + k]);
      for (let y = 75; y < 150; y++) {
        for (let x = 50; x < 100; x++) {
          // keeps the ink's hue, its darkest channel at 0.8 of the paper
          const i = (y * 100 + x) * 4, dark = 1 - Math.min(...white.map((w, k) => c.data[i + k] / w));
          if (dark > 0.2) for (let k = 0; k < 3; k++) c.data[i + k] = white[k] - ((white[k] - c.data[i + k]) * 0.2) / dark;
        }
      }
      const f = features(flatten(c));
      expect(f && classify(f), String(card)).toEqual(card);
    }
  });

  it("does not count a hard shadow in a card's corner as a symbol", () => {
    const { img, truth } = scene({ seed: 5, cards: DECK.filter((c) => c[0] === 0).slice(0, 12), light: 0, noise: 0, rotate: 0, perspective: 0 });
    for (const { card, corners: q } of truth) {
      const c = upright(img, q);
      for (let y = 0; y < 150; y++) {
        for (let x = 0; x < 100; x++) {
          if ((99 - x) / 50 + (149 - y) / 50 < 1) for (let k = 0; k < 3; k++) c.data[(y * 100 + x) * 4 + k] *= 0.6;
        }
      }
      const f = features(flatten(c));
      expect(f && classify(f), String(card)).toEqual(card);
    }
  });

  it('reads striped symbols whose stripes a blur has melted together', () => {
    const { img, truth } = scene({ seed: 5, cards: DECK.filter((c) => c[2] === 1), light: 0, noise: 0, rotate: 0, perspective: 0 });
    for (const { card, corners: q } of truth) {
      const c = upright(img, q), src = c.data.slice(), R = 3;
      for (let y = R; y < 150 - R; y++) for (let x = R; x < 100 - R; x++) for (let k = 0; k < 3; k++) {
        let t = 0;
        for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) t += src[((y + v) * 100 + x + u) * 4 + k];
        c.data[(y * 100 + x) * 4 + k] = t / (2 * R + 1) ** 2;
      }
      const f = features(flatten(c));
      expect(f && classify(f), String(card)).toEqual(card);
    }
  });
});
