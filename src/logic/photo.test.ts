import { describe, expect, it } from 'vitest';
import { scene, type SceneOpts } from './fixtures/scene.ts';
import { rate } from './confidence.ts';
import { CARDS } from './params.ts';
import { classify, detectAt, detectCards, features, flatten, readQuad, warp, type Features, type Img } from './photo.ts';
import { outlines } from './outline.ts';
import { ATTRS, DECK } from './set.ts';
import { centre, dist, type Pt } from './geom.ts';

const SURE = CARDS.confidence.sure;
const apart = (a: readonly Pt[], b: readonly Pt[]) => dist(centre(a), centre(b));
// a true card straightened, its short side across
const upright = (img: Img, q: Pt[]) => warp(img, dist(q[0], q[1]) > dist(q[1], q[2]) ? [q[1], q[2], q[3], q[0]] : q, CARDS);

// Pair each true card with the detected quad whose centre is nearest (within a quarter card).
function run(o: SceneOpts) {
  const { img, truth } = scene(o);
  const found = detectCards(img, CARDS);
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
      expect(outlines(img, CARDS.outline).length, `seed ${o.seed}`).toBe(truth.length);
    }
  });

  it('a tap finds a missed card, and nothing on bare table or a known card', () => {
    for (const seed of [1, 2, 3]) {
      const { img, truth } = scene({ ...CONDITIONS[1], seed });
      const found = detectCards(img, CARDS);
      for (const t of truth.slice(0, 3)) {
        const [tx, ty] = centre(t.corners);
        const known = found.filter((f) => apart(f.quad, t.corners) > 20).map((f) => f.quad);
        expect(known.length, `seed ${seed}`).toBe(truth.length - 1);
        expect(detectAt(img, tx, ty, known, CARDS)?.card, `seed ${seed} ${String(t.card)}`).toEqual(t.card);
        expect(detectAt(img, tx, ty, found.map((f) => f.quad), CARDS), 'known card').toBeNull();
      }
      expect(detectAt(img, 3, 3, found.map((f) => f.quad), CARDS), 'table corner').toBeNull();
    }
  });

  it('reads all 81 cards on a clean table', () => {
    for (let k = 0; k < 81; k += 9) {
      const { img, truth } = scene({ seed: 99, cards: DECK.slice(k, k + 9), light: 0, noise: 0, rotate: 0, perspective: 0 });
      const found = detectCards(img, CARDS);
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
    const f = features(warp(img, outlines(img, CARDS.outline)[0], CARDS), CARDS)!;
    expect(classify(f, CARDS)).toEqual(truth[0].card);
  });

  it('confidence drops near a threshold, for a poor layout fit, an equal card and an odd tone for the photo', () => {
    const clean: Features = { count: 2, misfits: [[0.6, 0.02, 0.4], [0.6, 0.02, 0.4]], tones: [{ tint: 0.15, level: 0.35 }, { tint: 0.15, level: 0.35 }], colour: [-9, 9, -9], strength: 1, checks: [2, 2, 2], costs: [30, 1, 30] };
    const read = (f: Partial<Features>) => { const g = { ...clean, ...f }; return { quad: [], card: classify(g, CARDS), conf: [0, 0, 0, 0], read: g }; };
    const conf = (f: Partial<Features>) => rate([read(f)], CARDS)[0].conf!;
    const all = (tint: number, level: number) => [{ tint, level }, { tint, level }];
    for (const c of conf({})) expect(c).toBeGreaterThan(SURE);
    expect(conf({ misfits: [[0.1, 0.11, 0.5], [0.12, 0.1, 0.5]] })[1], 'two drawings fit alike').toBeLessThan(SURE);
    expect(conf({ colour: [0.1, 0, -9] })[3], 'two colours alike').toBeLessThan(SURE);
    expect(conf({ tones: all(0.046, 0.15) })[2], 'between open and striped').toBeLessThan(SURE);
    expect(conf({ tones: all(0.4, 0.79) })[2], 'between striped and solid').toBeLessThan(SURE);
    expect(conf({ costs: [12, 10, 10] })[0], 'two layouts fit alike').toBeLessThan(SURE);
    expect(conf({ checks: [2, 2, 1] })[0], 'one check disagrees').toBeLessThan(conf({})[0]);
    expect(conf({ checks: [2, 1, 1] })[0], 'two disagree').toBeLessThan(conf({ checks: [2, 2, 1] })[0]);
    const other = read({ colour: [9, -9, -9] }), twin = rate([read({}), read({})], CARDS)[0].conf!, alone = rate([read({}), other], CARDS)[0].conf!;
    expect(twin[2], 'equal card').toBeLessThan(alone[2]);
    // a dim photo whose open cards are all a little tinted: one more such card read as striped is less sure than alone
    const dim = Array.from({ length: 8 }, () => read({ tones: all(0.035, 0.12) })), odd = read({ tones: all(0.05, 0.13) });
    expect(rate([odd, ...dim], CARDS)[0].conf![2]).toBeLessThan(rate([odd], CARDS)[0].conf![2]);
    expect(rate([{ ...read({}), conf: null }], CARDS)[0].conf, 'a corrected card stays without').toBeNull();
  });
  it('reads with the values it is given', () => {
    const { img, truth } = scene({ seed: 5, cards: [[1, 1, 1, 0]], width: 300, height: 300, light: 0, noise: 0 });
    const read = (par: typeof CARDS) => readQuad(img, truth[0].corners, par).card;
    expect(read(CARDS)).toEqual([1, 1, 1, 0]);
    expect(read({ ...CARDS, shading: { ...CARDS.shading, open: 1 } }), 'no tint is enough for striped').toEqual([1, 1, 2, 0]);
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
      const f = features(flatten(c, CARDS), CARDS);
      expect(f && classify(f, CARDS), String(card)).toEqual(card);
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
      const f = features(flatten(c, CARDS), CARDS);
      expect(f && classify(f, CARDS), String(card)).toEqual(card);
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
      const f = features(flatten(c, CARDS), CARDS);
      expect(f && classify(f, CARDS), String(card)).toEqual(card);
    }
  });
});
