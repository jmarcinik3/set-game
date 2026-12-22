// Order statistics without a full sort (detection hot paths).
// Sorted copy, numerically. A typed-array sort needs no comparator call per pair; with a NaN (a black card white)
// the comparator sort is kept, as its order with NaN differs.
export const sorted = (a: ArrayLike<number>): ArrayLike<number> => {
  const t = Float64Array.from(a);
  for (let i = 0; i < t.length; i++) if (t[i] !== t[i]) return Array.from(a).sort((x, y) => (x !== x ? (y !== y ? 0 : 1) : y !== y ? -1 : x - y)); // NaN last
  return t.sort();
};
// the element at sorted index k, in O(n) (quickselect on a copy); same value as sorting
export function select(a: ArrayLike<number>, k: number): number {
  const t = Float64Array.from(a);
  for (let i = 0; i < t.length; i++) if (t[i] !== t[i]) return sorted(a)[k];
  let lo = 0, hi = t.length - 1;
  while (hi > lo) {
    const p = t[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (t[i] < p) i++;
      while (t[j] > p) j--;
      if (i <= j) { const x = t[i]; t[i] = t[j]; t[j] = x; i++; j--; }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return t[k];
  }
  return t[k];
}
export const median = (a: ArrayLike<number>) => select(a, a.length >> 1); // the upper middle of an even count
