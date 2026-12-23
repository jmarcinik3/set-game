// Colour of one card's ink pixels (r, g, b divided by the card white, so the white balance is already removed,
// plus darkness; 4 values per pixel). Values: 0 red, 1 green, 2 purple (set.ts order).

// The mean of the darkest quarter of the ink pixels (line cores, least mixed with paper), as absorbance: -log of the
// light left, per channel. Its red and green shares stay the same however thin or dark the line is (dark red ink no
// longer looks purple). Three linear scores (softmax regression on 2275 labelled cards), and
// the strength of the ink: the absorbance of all channels.
export function colourE(inks: Float32Array): { colour: number[]; strength: number } {
  const idx: number[] = [];
  for (let i = 0; i + 3 < inks.length; i += 4) idx.push(i);
  if (!idx.length) return { colour: [0, 0, 0], strength: 0.05 };
  idx.sort((a, b) => inks[a + 3] - inks[b + 3]);
  const keep = idx.slice(0, Math.max(1, Math.round(idx.length * 0.25))), t = [0, 0, 0];
  for (const i of keep) for (let k = 0; k < 3; k++) t[k] += inks[i + k] / keep.length;
  const a = t.map((v) => -Math.log(Math.min(1, Math.max(0.02, v)))), s = a[0] + a[1] + a[2] + 0.05, r = a[0] / s, g = a[1] / s;
  return { colour: [9 - 38 * r + 4 * g, 7 + 17 * r - 37 * g, -16 + 21 * r + 33 * g], strength: s };
}
