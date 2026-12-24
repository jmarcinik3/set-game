// Symbol count helpers on one straightened card's ink mask (CW x CH, 1 = ink). Symbols stack along the card's long
// axis (y).
import { pieces } from './geom.ts';
import type { Params } from './params.ts';

// Independent count checks (FBL with the fit-only count from features): each reads a different signal, so a damaged
// ink mask rarely fools all of them the same way. Used only for the number confidence, never for the count itself.
// blobs: 8-connected ink pieces of 60+ px; pieces overlapping along y by more than half the shorter are one symbol
export function countBlobs(ink: Uint8Array, { card, count, read }: Params): number {
  const spans = pieces(ink, card.width, card.height).filter((p) => p.px.length >= count.minBlob).map((p) => [p.y0, p.y1]).sort((a, b) => a[0] - b[0]);
  const merged: number[][] = [];
  for (const s of spans) {
    const m = merged[merged.length - 1];
    if (m && Math.min(m[1], s[1]) - Math.max(m[0], s[0]) > count.blobOverlap * Math.min(m[1] - m[0], s[1] - s[0])) m[1] = Math.max(m[1], s[1]);
    else merged.push([...s]);
  }
  return Math.max(1, Math.min(read.maxCount, merged.length));
}
// layout fit without the mask: the row darkness of the card crop (x 15..85, smoothed over 5 rows, rescaled 0..1)
// against 1, 2 or 3 centred bands of height 22..46 rows a quarter band apart; best Pearson correlation wins
export function countLayout(card: { data: ArrayLike<number> }, { card: { width: CW, height: CH }, count, read }: Params): number {
  const raw = Array.from({ length: CH }, (_, y) => {
    let s = 0;
    for (let x = count.sides; x < CW - count.sides; x++) { const i = (y * CW + x) * 4; s += 255 - Math.min(card.data[i], card.data[i + 1], card.data[i + 2]); }
    return s / (CW - 2 * count.sides);
  });
  const ys = raw.map((_, y) => { let s = 0, n = 0; for (let k = -2; k <= 2; k++) if (raw[y + k] !== undefined) { s += raw[y + k]; n++; } return s / n; }).slice(count.ends, CH - count.ends);
  const mp = ys.reduce((a, v) => a + v, 0) / ys.length;
  let best = 1, bs = -2;
  for (let n = 1; n <= read.maxCount; n++) for (let h = count.heights[0]; h <= count.heights[1]; h++) {
    const pitch = h * count.pitch, top = CH / 2 - (n * h + (n - 1) * (pitch - h)) / 2;
    const t = ys.map((_, k) => { const y = k + count.ends; for (let j = 0; j < n; j++) if (y >= top + j * pitch && y < top + j * pitch + h) return 1 as number; return 0; });
    const mt = t.reduce((a, v) => a + v, 0) / t.length;
    let sxy = 0, sxx = 0, syy = 0;
    t.forEach((v, k) => { sxy += (v - mt) * (ys[k] - mp); sxx += (v - mt) ** 2; syy += (ys[k] - mp) ** 2; });
    const r = sxy / Math.sqrt(sxx * syy || 1);
    if (r > bs) { bs = r; best = n; }
  }
  return best;
}
