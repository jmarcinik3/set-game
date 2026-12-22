// Symbol count helpers on one straightened card's ink mask (CW x CH, 1 = ink). Symbols stack along the card's long
// axis (y).
import { CH, CW } from './photo.ts';

// Independent count checks (FBL with the fit-only count from features): each reads a different signal, so a damaged
// ink mask rarely fools all of them the same way. Used only for the number confidence, never for the count itself.
const clamp3 = (n: number) => Math.max(1, Math.min(3, n));
// blobs: 8-connected ink pieces of 60+ px; pieces overlapping along y by more than half the shorter are one symbol
export function countBlobs(ink: Uint8Array): number {
  const seen = new Uint8Array(CW * CH), spans: [number, number][] = [];
  for (let s = 0; s < CW * CH; s++) {
    if (!ink[s] || seen[s]) continue;
    let n = 0, y0 = CH, y1 = 0;
    const st = [s];
    seen[s] = 1;
    while (st.length) {
      const p = st.pop()!, x = p % CW, y = (p - x) / CW;
      n++; y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy * CW + dx;
        if (x + dx >= 0 && x + dx < CW && q >= 0 && q < CW * CH && ink[q] && !seen[q]) { seen[q] = 1; st.push(q); }
      }
    }
    if (n >= 60) spans.push([y0, y1]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const m = merged[merged.length - 1];
    if (m && Math.min(m[1], s[1]) - Math.max(m[0], s[0]) > 0.5 * Math.min(m[1] - m[0], s[1] - s[0])) m[1] = Math.max(m[1], s[1]);
    else merged.push([...s]);
  }
  return clamp3(merged.length);
}
// layout fit without the mask: the row darkness of the card crop (x 15..85, smoothed over 5 rows, rescaled 0..1)
// against 1, 2 or 3 centred bands of height 22..46 rows a quarter band apart; best Pearson correlation wins
export function countLayout(card: { data: ArrayLike<number> }): number {
  const raw = Array.from({ length: CH }, (_, y) => {
    let s = 0;
    for (let x = 15; x < CW - 15; x++) { const i = (y * CW + x) * 4; s += 255 - Math.min(card.data[i], card.data[i + 1], card.data[i + 2]); }
    return s / (CW - 30);
  });
  const ys = raw.map((_, y) => { let s = 0, n = 0; for (let k = -2; k <= 2; k++) if (raw[y + k] !== undefined) { s += raw[y + k]; n++; } return s / n; }).slice(8, CH - 8);
  const mp = ys.reduce((a, v) => a + v, 0) / ys.length;
  let best = 1, bs = -2;
  for (let n = 1; n <= 3; n++) for (let h = 22; h <= 46; h++) {
    const pitch = h * 1.25, top = CH / 2 - (n * h + (n - 1) * (pitch - h)) / 2;
    const t = ys.map((_, k) => { const y = k + 8; for (let j = 0; j < n; j++) if (y >= top + j * pitch && y < top + j * pitch + h) return 1 as number; return 0; });
    const mt = t.reduce((a, v) => a + v, 0) / t.length;
    let sxy = 0, sxx = 0, syy = 0;
    t.forEach((v, k) => { sxy += (v - mt) * (ys[k] - mp); sxx += (v - mt) ** 2; syy += (ys[k] - mp) ** 2; });
    const r = sxy / Math.sqrt(sxx * syy || 1);
    if (r > bs) { bs = r; best = n; }
  }
  return best;
}
