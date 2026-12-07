// Colour of one card's ink pixels (r, g, b divided by the card white, so the white balance is already removed,
// plus darkness; 4 values per pixel). Values: 0 red, 1 green, 2 purple (set.ts order).

// the card inks (same as CardSvg INK), 0..1, on white paper
const INK = [[0xd6, 0x29, 0x3e], [0x12, 0x93, 0x5a], [0x6f, 0x3f, 0xd1]].map((c) => c.map((v) => v / 255));

type RGB = [number, number, number];
function pixels(inks: Float32Array): RGB[] {
  const out: RGB[] = [];
  for (let i = 0; i + 3 < inks.length; i += 4) out.push([inks[i], inks[i + 1], inks[i + 2]]);
  return out;
}
function hueOf([r, g, b]: number[]): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min || 1e-6;
  return (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
}
const angle = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
const nearest = (v: number, refs: number[]) => {
  let best = 0;
  refs.forEach((r, i) => { if (angle(v, r) < angle(v, refs[best])) best = i; });
  return best;
};

// pixels: every ink pixel votes for the nearest ink hue, weighted by its saturation, so grey dirt, glare and
// near-white edge pixels barely count
const HUES = INK.map(hueOf);
// share of the saturation-weighted votes per ink (red, green, purple), sums to 1 (all 0 with no coloured ink)
export function colourShares(inks: Float32Array): [number, number, number] {
  const t: [number, number, number] = [0, 0, 0];
  for (const c of pixels(inks)) {
    const max = Math.max(...c), min = Math.min(...c);
    if (max <= 0) continue;
    t[nearest(hueOf(c), HUES)] += (max - min) / max;
  }
  const s = t[0] + t[1] + t[2];
  return s > 0 ? (t.map((v) => v / s) as [number, number, number]) : t;
}
