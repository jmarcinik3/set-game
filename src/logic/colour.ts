// Colour of one card's ink pixels (r, g, b divided by the card white, so the white balance is already removed,
// plus darkness; 4 values per pixel). Values: 0 red, 1 green, 2 purple (set.ts order).

// E (tuned on 110 real cards): the darkest quarter of the ink pixels (line cores, least mixed with paper), its r, g, b
// shares and brightness r+g+b (3 = paper). Green when g beats max(r, b) by more than -0.025; else red when
// r share + 0.1 x brightness > 0.58 (red prints bright, purple dark), else purple. Returns scores per ink summing to 1.
export function colourE(inks: Float32Array): [number, number, number] {
  const idx: number[] = [];
  for (let i = 0; i + 3 < inks.length; i += 4) idx.push(i);
  if (!idx.length) return [0, 0, 0];
  idx.sort((a, b) => inks[a + 3] - inks[b + 3]);
  const keep = idx.slice(0, Math.max(1, Math.round(idx.length * 0.25))), t = [0, 0, 0];
  for (const i of keep) for (let k = 0; k < 3; k++) t[k] += inks[i + k] / keep.length;
  const s = t[0] + t[1] + t[2] || 1e-6, [r, g, b] = t.map((v) => v / s);
  const green = g - Math.max(r, b) + 0.025, red = r + 0.1 * s - 0.58;
  const n = (u: number[]) => { const z = u[0] + u[1] + u[2]; return u.map((v) => v / z) as [number, number, number]; };
  if (green > 0) return n([0.0001, 0.5 + green * 5, 0.0001]);
  const p = 1 / (1 + Math.exp(-red * 40)); // 0.5 at the boundary
  return n([p, 0.0001, 1 - p]);
}
