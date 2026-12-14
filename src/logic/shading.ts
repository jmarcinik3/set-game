// Shading of each symbol's interior (`Shade` from features: darkness of the pixels 4 px inside the outline,
// 1 = card white). Values: 0 solid, 1 striped, 2 open (set.ts order). Stripes may run along the symbol (this app's
// art) or across it (other decks), so the stripe test checks both directions.
import type { Shade } from './photo.ts';

const vals = (s: Shade) => { const out: number[] = []; for (let i = 0; i < s.v.length; i++) if (!Number.isNaN(s.v[i])) out.push(s.v[i]); return out; };
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 1);
const median = (a: number[]) => { if (!a.length) return 1; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
// per position along x: fn over that column's interior pixels. A smudge covers a few columns, so the median over
// columns ignores it (whole-symbol means were pulled by ink smudges: open read striped, striped read solid)
function columns(s: Shade, fn: (v: number[]) => number): number[] {
  const out: number[] = [];
  for (let a = 0; a < s.w; a++) {
    const c: number[] = [];
    for (let b = 0; b < s.h; b++) { const v = s.v[b * s.w + a]; if (!Number.isNaN(v)) c.push(v); }
    if (c.length) out.push(fn(c));
  }
  return out;
}
const robustMean = (s: Shade) => median(columns(s, mean));

// interior darkness on a 0..1 scale from card white (0) to the outline ink (1), so ink strength and light cancel
const level = (s: Shade, v: number) => Math.max(0, Math.min(1, (1 - v) / Math.max(0.05, 1 - s.ink)));

// profile along x (alongX) or y: mean interior darkness per position (positions with no interior pixel skipped)
function profile(s: Shade, alongX: boolean): number[] {
  const long = alongX, n = long ? s.w : s.h, m = long ? s.h : s.w, out: number[] = [];
  for (let a = 0; a < n; a++) {
    let t = 0, c = 0;
    for (let b = 0; b < m; b++) {
      const v = s.v[long ? b * s.w + a : a * s.w + b];
      if (!Number.isNaN(v)) { t += v; c++; }
    }
    if (c) out.push(t / c);
  }
  // clip positions far darker than the profile's median (a smudge), so they do not fake a stripe or fill
  const md = median(out);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], md - 0.5 * (1 - s.ink));
  return out;
}

// contrast: mean interior level between card white (0) and outline ink (1); thirds by the expected solid ~1,
// striped ~0.45, open ~0.1-0.2 (shadow lifts it): cut at 0.3
function shadeContrast(s: Shade): number {
  const t = level(s, robustMean(s));
  return t > 0.65 ? 0 : t > 0.3 ? 1 : 2;
}

// frequency: share of the profile's variation at stripe periods (2-10 px, DFT) and its strength; a strong, mostly
// periodic profile is striped, else solid or open by the mean level
function periodic(s: Shade, p: number[]): boolean {
  const n = p.length;
  if (n < 8) return false;
  const mu = mean(p), d = p.map((v) => v - mu);
  const total = d.reduce((a, v) => a + v * v, 0);
  let band = 0;
  for (let k = 1; k <= n / 2; k++) {
    let re = 0, im = 0;
    d.forEach((v, i) => { re += v * Math.cos((2 * Math.PI * k * i) / n); im -= v * Math.sin((2 * Math.PI * k * i) / n); });
    if (n / k >= 2 && n / k <= 10) band += (2 * (re * re + im * im)) / n;
  }
  const amp = Math.sqrt(total / n) / Math.max(0.05, 1 - s.ink);
  return total > 0 && band / total > 0.4 && amp > 0.08;
}
function shadeFrequency(s: Shade): number {
  const v = vals(s);
  if (!v.length) return 2;
  const t = level(s, robustMean(s));
  if (t > 0.8) return 0;
  if (t < 0.1) return 2;
  if (periodic(s, profile(s, true)) || periodic(s, profile(s, false))) return 1;
  return level(s, robustMean(s)) > 0.5 ? 0 : 2;
}

// texture: mean absolute step between neighbouring interior pixels (both axes, the larger), over the ink
// contrast; median over columns. Stripes give big steps, flat fills small ones; then by level
function shadeTexture(s: Shade): number {
  if (!vals(s).length) return 2;
  const k = Math.max(0.05, 1 - s.ink), at = (x: number, y: number) => s.v[y * s.w + x];
  const per: number[] = [];
  for (let x = 0; x < s.w - 1; x++) {
    let dx = 0, nx = 0, dy = 0, ny = 0;
    for (let y = 0; y < s.h - 1; y++) {
      const v = at(x, y);
      if (Number.isNaN(v)) continue;
      if (!Number.isNaN(at(x + 1, y))) { dx += Math.abs(v - at(x + 1, y)); nx++; }
      if (!Number.isNaN(at(x, y + 1))) { dy += Math.abs(v - at(x, y + 1)); ny++; }
    }
    if (nx + ny) per.push(Math.max(nx ? dx / nx : 0, ny ? dy / ny : 0) / k);
  }
  if (median(per) > 0.12) return 1;
  return level(s, robustMean(s)) > 0.5 ? 0 : 2;
}

// trio: frequency, texture and contrast, one per independent signal (profile repeats, local steps, mean level).
// T+C+guard: open when frequency and contrast both say open, else striped when texture says so, else contrast.
// Best on 194 hand-labelled real cards (193 right vs 185 for the old 2-of-3 vote); fixture tests still pass
export const hasInterior = (s: Shade) => vals(s).length >= 20;
// The three readings (frequency, texture, contrast), each 0 solid, 1 striped, 2 open.
export const shadeVotes = (s: Shade): [number, number, number] => [shadeFrequency(s), shadeTexture(s), shadeContrast(s)];
export function shadeTrio(s: Shade, [f, t, c] = shadeVotes(s)): number {
  return f === 2 && c === 2 ? 2 : t === 1 ? 1 : c;
}
