// Degenerate inputs for the outline and card-growing pipeline: nothing throws, nothing non-finite or zero-area comes out.
import { describe, expect, it } from 'vitest';
import { findCards } from './grow.ts';
import { outlines } from './outline.ts';
import { CARDS } from './params.ts';
import { area } from './geom.ts';
import type { Img } from './photo.ts';

const mk = (w: number, h: number, f: (x: number, y: number) => number): Img => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = f(x, y), i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { width: w, height: h, data };
};

describe('outlines', () => {
  it('returns no zero-area quad for a 1 px line (a blob with no area)', () => {
    const img = mk(400, 300, (x, y) => (y === 150 && x > 50 && x < 260 ? 255 : 0));
    for (const q of outlines(img, CARDS.outline)) {
      expect(q.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
      expect(area(q)).toBeGreaterThan(0);
    }
  });
});

describe('findCards on degenerate photos', () => {
  const cases: [string, Img][] = [
    ['1x1', mk(1, 1, () => 128)],
    ['2x2', mk(2, 2, () => 9)],
    ['1 px high strip', mk(2000, 1, (x) => (x % 2) * 255)],
    ['1 px wide strip', mk(1, 3000, (_x, y) => (y % 2) * 255)],
    ['all black', mk(800, 600, () => 0)],
    ['all white', mk(800, 600, () => 255)],
    ['flat grey', mk(900, 700, () => 120)],
    ['hash noise', mk(300, 200, (x, y) => (x * 7919 + y * 104729) % 256)],
  ];
  for (const [name, img] of cases) {
    it(`${name}: returns finite quads`, () => {
      const quads = findCards(img, CARDS);
      for (const q of quads) expect(q.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
    });
  }
});

describe('findCards on a white table (no card borders)', () => {
  // 3x4 cards of 1-3 oval outlines, card 100 x 155 px, symbol 68 x 33 px, 42 px apart
  const at: [number, number, number][] = [0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c): [number, number, number] => [115 + c * 130, 110 + r * 185, ((r * 4 + c) % 3) + 1]));
  const img = mk(620, 590, (x, y) => (at.some(([cx, cy, n]) => Array.from({ length: n }, (_, i) => cy + (i - (n - 1) / 2) * 42).some((sy) => { const d = Math.hypot((x - cx) / 34, (y - sy) / 16.5); return d <= 1 && d > 0.8; })) ? 60 : 245));
  it('finds every card from its symbols, at card size', () => {
    const quads = findCards(img, CARDS);
    expect(quads.length).toBe(at.length);
    for (const [cx, cy] of at) {
      const q = quads.find((k) => Math.hypot(k.reduce((s, p) => s + p[0], 0) / 4 - cx, k.reduce((s, p) => s + p[1], 0) / 4 - cy) < 8);
      expect(q).toBeDefined();
      expect(Math.abs(area(q!)) / (100 * 155)).toBeGreaterThan(0.85);
      expect(Math.abs(area(q!)) / (100 * 155)).toBeLessThan(1.15);
    }
  });
});
