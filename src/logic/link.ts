// Compact share links: a set of card ids (0..80) as one number, written in base64url.
// The number ranks all 2^81 subsets, smallest sets first (then by the combinatorial number system),
// so a typical table is short: 3 cards take 3 characters, 12 cards 8, any table at most 14.
const N = 81;
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// C[n][k] for n, k <= 81
const C: bigint[][] = [];
for (let n = 0; n <= N; n++) {
  C.push([1n]);
  for (let k = 1; k <= n; k++) C[n].push(C[n - 1][k - 1] + (k < n ? C[n - 1][k] : 0n));
}
const choose = (n: number, k: number) => (k <= n ? C[n][k] : 0n);
// OFFSET[k]: how many sets have fewer than k cards
const OFFSET: bigint[] = [0n];
for (let k = 0; k < N; k++) OFFSET.push(OFFSET[k] + C[N][k]);

export function encodeCards(ids: Iterable<number>): string {
  const s = [...new Set(ids)].filter((i) => Number.isInteger(i) && i >= 0 && i < N).sort((a, b) => a - b);
  let r = OFFSET[s.length];
  s.forEach((c, i) => (r += choose(c, i + 1)));
  let out = '';
  for (; r > 0n; r >>= 6n) out = DIGITS[Number(r & 63n)] + out;
  return out;
}

// null for a string that is not a link we wrote
export function decodeCards(text: string): number[] | null {
  let r = 0n;
  for (const ch of text) {
    const d = DIGITS.indexOf(ch);
    if (d < 0) return null;
    r = (r << 6n) | BigInt(d);
  }
  if (r >= OFFSET[N] + 1n) return null; // past the last set (all 81 cards)
  let k = 0;
  while (k < N && r >= OFFSET[k + 1]) k++;
  r -= OFFSET[k];
  const out: number[] = [];
  for (let i = k, c = N - 1; i > 0; i--) {
    while (choose(c, i) > r) c--;
    out.push(c);
    r -= choose(c, i);
    c--;
  }
  return out.reverse();
}
