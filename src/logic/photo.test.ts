import { describe, expect, it } from 'vitest';
import { scene, type SceneOpts } from './fixtures/scene.ts';
import { classify, confidence, detectAt, detectCards, features, warp } from './photo.ts';
import { outlines } from './outline.ts';
import { ATTRS, DECK } from './set.ts';
import type { Pt } from './geom.ts';

const centre = (q: readonly Pt[]) => [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4];

// Pair each true card with the detected quad whose centre is nearest (within a quarter card).
function run(o: SceneOpts) {
  const { img, truth } = scene(o);
  const found = detectCards(img);
  return truth.map((t) => {
    const [tx, ty] = centre(t.corners);
    const width = Math.hypot(t.corners[1][0] - t.corners[0][0], t.corners[1][1] - t.corners[0][1]);
    const d = found.find((f) => { const [x, y] = centre(f.quad); return Math.hypot(x - tx, y - ty) < width / 4; });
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
        const known = found.filter((f) => Math.hypot(centre(f.quad)[0] - tx, centre(f.quad)[1] - ty) > 20).map((f) => f.quad);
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
        const [tx, ty] = centre(t.corners);
        const d = found.find((f) => Math.hypot(centre(f.quad)[0] - tx, centre(f.quad)[1] - ty) < 20);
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

  it('confidence drops near a threshold, for an unclear layout fit, unequal symbols and split shading readings', () => {
    const clean = { count: 2, shape: [0.95, 0.6, 0.55] as [number, number, number], shading: [1, 0, 0] as [number, number, number], colour: [0, 1, 0] as [number, number, number], heights: [30, 30], margin: 20, cost: 2, agree: 1 };
    for (const c of confidence(clean)) expect(c).toBeGreaterThan(0.99);
    expect(confidence({ ...clean, shape: [0.8, 0.8, 0.5] })[1]).toBeCloseTo(0.5);
    expect(confidence({ ...clean, colour: [0.5, 0.49, 0.01] })[3]).toBeLessThan(0.8);
    expect(confidence({ ...clean, votes: [[0, 0, 1], [0, 0, 1]] })[2], 'one reading disagrees').toBeLessThan(0.9);
    expect(confidence({ ...clean, votes: [[0, 0, 0], [0, 0, 0]] })[2], 'readings agree').toBeGreaterThan(0.99);
    expect(confidence({ ...clean, agree: 4 / 6 })[2], 'shading readings split').toBeLessThan(0.1);
    expect(confidence({ ...clean, margin: 0 })[0]).toBeLessThan(0.2);
    expect(confidence({ ...clean, cost: 20 })[0]).toBeLessThan(0.05);
    expect(confidence({ ...clean, heights: [30, 18] })[0]).toBeLessThan(0.01);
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
});
