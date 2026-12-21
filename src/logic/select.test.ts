import { describe, expect, it } from 'vitest';
import { select } from './select.ts';

// quickselect must return the k-th smallest for every k, with duplicates and a NaN fallback
describe('select', () => {
  it('matches a full sort for every k on random arrays with many duplicates', () => {
    let s = 7;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let trial = 0; trial < 300; trial++) {
      const n = 1 + Math.floor(rnd() * 40);
      const a = Array.from({ length: n }, () => Math.floor(rnd() * 6));
      const sorted = [...a].sort((x, y) => x - y);
      for (let k = 0; k < n; k++) expect(select(a, k)).toBe(sorted[k]);
    }
  });

  it('handles NaN by falling back to the sorted order', () => {
    expect(select([3, NaN, 1], 0)).toBe(1);
  });

  it('accepts typed arrays', () => {
    expect(select(new Float32Array([5, 1, 4]), 1)).toBe(4);
  });
});
