import { describe, expect, it } from 'vitest';
import { decodeCards, encodeCards } from './link.ts';

describe('share link', () => {
  it('round-trips random tables of every size', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let k = 0; k <= 81; k++)
      for (let t = 0; t < 20; t++) {
        const ids = new Set<number>();
        while (ids.size < k) ids.add(Math.floor(rnd() * 81));
        const want = [...ids].sort((a, b) => a - b);
        expect(decodeCards(encodeCards(ids))).toEqual(want);
      }
  });
  it('is short', () => {
    expect(encodeCards([])).toBe('');
    expect(encodeCards([78, 79, 80]).length).toBe(3);
    expect(encodeCards([69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80]).length).toBe(8);
    expect(encodeCards(Array.from({ length: 81 }, (_, i) => i))).toBe('H' + '_'.repeat(13));
  });
  it('rejects what it did not write', () => {
    expect(decodeCards('a,b')).toBeNull();
    expect(decodeCards('I' + 'A'.repeat(13))).toBeNull(); // 2^81: past the full table
  });
});
