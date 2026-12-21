import { describe, expect, it } from 'vitest';
import { area, convexHull, minAreaRect } from './geom.ts';

describe('minAreaRect', () => {
  it('fits a square hull exactly', () => {
    const r = minAreaRect(convexHull([[0, 0], [2, 0], [2, 2], [0, 2], [1, 1]]));
    expect(r.corners).toHaveLength(4);
    expect(r.area).toBeCloseTo(4);
  });

  it('gives a zero-area rect with four corners for a single repeated point', () => {
    const r = minAreaRect(convexHull([[3, 4], [3, 4]]));
    expect(r.corners).toHaveLength(4);
    expect(r.area).toBe(0);
    expect(area(r.corners)).toBe(0);
  });
});
