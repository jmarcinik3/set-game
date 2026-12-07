// Symbol count helpers on one straightened card's ink mask (CW x CH, 1 = ink). Symbols stack along the card's long
// axis (y). `features` cleans the ink with cleanInk and checks its layout fit against countExtent.
import { CH, CW } from './photo.ts';

// ink rows: fraction of ink per row over the inner columns, smoothed over 3 rows
function rowProfile(ink: Uint8Array): number[] {
  const raw = Array.from({ length: CH }, (_, y) => {
    let n = 0;
    for (let x = 8; x < CW - 8; x++) n += ink[y * CW + x];
    return n / (CW - 16);
  });
  return raw.map((_, y) => (raw[Math.max(0, y - 1)] + raw[y] + raw[Math.min(CH - 1, y + 1)]) / 3);
}

// one symbol's height: half the ink width (symbols are 2:1, side by side across the card)
function symbolHeight(ink: Uint8Array): number {
  let x0 = CW, x1 = 0;
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) if (ink[y * CW + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
  return Math.max(0, x1 - x0 + 1) / 2;
}

// runs of rows with ink (> 3% of the row), gaps under 3 rows bridged, runs at least 8 rows tall and at least
// half a symbol (a shorter run is shadow or table at the card edge)
function inkRuns(ink: Uint8Array): [number, number][] {
  const on = rowProfile(ink).map((v) => v > 0.03);
  for (let y = 1; y < CH - 1; y++) {
    if (on[y]) continue;
    let e = y;
    while (e < CH && !on[e]) e++;
    if (e - y < 3 && on[y - 1] && e < CH) for (let k = y; k < e; k++) on[k] = true;
    y = e;
  }
  const runs: [number, number][] = [];
  for (let y = 0; y < CH; ) {
    if (!on[y]) { y++; continue; }
    let e = y;
    while (e < CH && on[e]) e++;
    if (e - y >= 8) runs.push([y, e]);
    y = e;
  }
  const h = symbolHeight(ink);
  return runs.filter(([a, b]) => b - a >= 0.5 * h);
}

// extent: span of the ink along y against one symbol's height, taken as half its width (symbols are 2:1).
// span(n) = n h + (n - 1) g with g ~ h / 4: 1, 2.25, 3.5 symbol heights; cut halfway.
export function countExtent(ink: Uint8Array): number {
  const runs = inkRuns(ink);
  if (!runs.length) return 1;
  const h = symbolHeight(ink), span = runs[runs.length - 1][1] - runs[0][0];
  return span / h < 1.62 ? 1 : span / h < 2.87 ? 2 : 3;
}

// blank the rows of ink runs under half a symbol (shadow or table caught at the card edge)
export function cleanInk(ink: Uint8Array): Uint8Array {
  const keep = new Uint8Array(CH);
  for (const [a, b] of inkRuns(ink)) keep.fill(1, a, b);
  return ink.map((v, i) => v & keep[Math.floor(i / CW)]);
}
