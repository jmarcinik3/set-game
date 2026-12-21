// Degenerate inputs for the outline and card-growing pipeline: nothing throws, nothing non-finite or zero-area comes out.
import { describe, expect, it } from 'vitest';
import { findCards } from './grow.ts';
import { outlines } from './outline.ts';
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
    for (const q of outlines(img)) {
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
      const quads = findCards(img);
      for (const q of quads) expect(q.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
    });
  }
});
