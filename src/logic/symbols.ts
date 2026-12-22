// Cards from their symbols alone, for photos whose card borders do not show (white cards on a white table). Every SET symbol
// is the same size and about 2:1, so the symbols of a photo teach the table's perspective: the one that makes them all alike.
import { apply, convexHull, homography, minAreaRect, type Mat3, type Pt } from './geom.ts';
import { select } from './select.ts';
import type { Img } from './photo.ts';

type Q = Pt[];
const SL = 68, CARD: [number, number] = [100, 155]; // plane units: symbol length, card
export const INK = 0.22; // depth above this is ink
const mid = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

// darkness of the darkest channel against the paper near it (0 paper, 1 black): paper = the mean colour of the brightest
// fifth of the 3x3 tiles around
export function inkDepth(img: Img): Float32Array {
  const { width: W, height: H, data: d } = img, T = Math.max(8, Math.round(Math.max(W, H) / 16)), tw = Math.ceil(W / T), th = Math.ceil(H / T);
  const paper: number[][] = [];
  for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
    const px: number[] = [];
    for (let y = Math.max(0, (ty - 1) * T); y < Math.min(H, (ty + 2) * T); y += 2) for (let x = Math.max(0, (tx - 1) * T); x < Math.min(W, (tx + 2) * T); x += 2) px.push((y * W + x) * 4);
    const L = px.map((i) => d[i] + d[i + 1] + d[i + 2]), cut = select(L, Math.floor(L.length * 0.8)), s = [0, 0, 0]; let n = 0;
    px.forEach((i, k) => { if (L[k] >= cut) { n++; for (let c = 0; c < 3; c++) s[c] += d[i + c]; } });
    paper.push(s.map((v) => Math.max(1, v / n)));
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fx = Math.min(tw - 1, Math.max(0, x / T - 0.5)), fy = Math.min(th - 1, Math.max(0, y / T - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(tw - 1, x0 + 1), y1 = Math.min(th - 1, y0 + 1), u = fx - x0, v = fy - y0, i = (y * W + x) * 4;
    let m = 9; for (let c = 0; c < 3; c++) { const p = (paper[y0 * tw + x0][c] * (1 - u) + paper[y0 * tw + x1][c] * u) * (1 - v) + (paper[y1 * tw + x0][c] * (1 - u) + paper[y1 * tw + x1][c] * u) * v; m = Math.min(m, d[i + c] / p); }
    out[y * W + x] = Math.max(0, 1 - m);
  }
  return out;
}

interface Sym { hull: Pt[]; c: Pt; a: number; fill: number }
function blobs(mask: Uint8Array, W: number, H: number): Sym[] {
  const seen = new Uint8Array(W * H), out: Sym[] = [];
  for (let s = 0; s < W * H; s++) {
    if (!mask[s] || seen[s]) continue;
    const st = [s], px: number[] = []; seen[s] = 1; let edge = false;
    while (st.length) {
      const p = st.pop()!, x = p % W, y = (p - x) / W; px.push(p);
      if (!x || !y || x === W - 1 || y === H - 1) edge = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy, q = Y * W + X; if (X >= 0 && Y >= 0 && X < W && Y < H && mask[q] && !seen[q]) { seen[q] = 1; st.push(q); } }
    }
    if (edge || px.length < 25) continue;
    const row = new Map<number, [number, number]>();
    for (const p of px) { const x = p % W, y = (p - x) / W, e = row.get(y); if (!e) row.set(y, [x, x]); else { e[0] = Math.min(e[0], x); e[1] = Math.max(e[1], x); } }
    const pts: Pt[] = []; for (const [y, [a, b]] of row) pts.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]);
    const hull = convexHull(pts), r = minAreaRect(hull);
    if (r.area < 0.0004 * W * H || r.area > 0.06 * W * H) continue;
    let A = 0; hull.forEach((p, i) => { const q = hull[(i + 1) % hull.length]; A += p[0] * q[1] - q[0] * p[1]; }); A = Math.abs(A) / 2;
    const c = r.corners.reduce((m, p) => [m[0] + p[0] / 4, m[1] + p[1] / 4] as Pt, [0, 0] as Pt);
    out.push({ hull, c, a: A, fill: A / r.area });
  }
  return out;
}

// one symbol seen through H: centre, long axis turn, length, width. The long axis is that of the tightest
// rectangle, or for a diamond (fills about half of it) the outline's principal axis: its tightest rectangle lies along a side
const seen = (H: Mat3, s: Sym) => {
  const h = s.hull.map(([x, y]) => apply(H, x, y));
  let A = 0, mx = 0, my = 0, xx = 0, xy = 0, yy = 0; // area moments of the hull polygon
  for (let i = 0; i < h.length; i++) { const [a, b] = h[i], [c, d] = h[(i + 1) % h.length], k = a * d - c * b; A += k / 2; mx += (k * (a + c)) / 6; my += (k * (b + d)) / 6; xx += (k * (a * a + a * c + c * c)) / 12; yy += (k * (b * b + b * d + d * d)) / 12; xy += (k * (2 * a * b + a * d + c * b + 2 * c * d)) / 24; }
  mx /= A; my /= A;
  const m = minAreaRect(convexHull(h)), q = m.corners, e0 = [q[1][0] - q[0][0], q[1][1] - q[0][1]], e1 = [q[2][0] - q[1][0], q[2][1] - q[1][1]], e = Math.hypot(e0[0], e0[1]) > Math.hypot(e1[0], e1[1]) ? e0 : e1;
  const t = Math.abs(A) > 0.68 * m.area ? Math.atan2(e[1], e[0]) : 0.5 * Math.atan2(2 * (xy / A - mx * my), xx / A - mx * mx - (yy / A - my * my)), cs = Math.cos(t), sn = Math.sin(t);
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const [x, y] of h) { const a = (x - mx) * cs + (y - my) * sn, b = (y - my) * cs - (x - mx) * sn; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
  const u = (a0 + a1) / 2, v = (b0 + b1) / 2;
  return { c: [mx + u * cs - v * sn, my + u * sn + v * cs] as Pt, t, l: a1 - a0, w: b1 - b0 };
};

// `cards`: one per row of symbols; `size`: the same with another card size (plane units, short x long side); `H`: photo to plane
export interface SymbolRead { cards: Q[]; size: (short: number, long: number) => Q[]; H: Mat3 | null; rows: number }
export function symbolCards(img: Img, depth = inkDepth(img)): SymbolRead {
  const { width: W, height: Hh } = img, none: SymbolRead = { cards: [], size: () => [], H: null, rows: 0 };
  const m = new Uint8Array(W * Hh), m2 = new Uint8Array(W * Hh);
  for (let i = 0; i < W * Hh; i++) m[i] = +(depth[i] > INK);
  for (let y = 1; y < Hh - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; m2[i] = m[i] | m[i - 1] | m[i + 1] | m[i - W] | m[i + W]; } // close 1 px gaps in thin outlines
  let syms = blobs(m2, W, Hh).filter((s) => s.fill > 0.42);
  syms = syms.filter((s) => { const r = minAreaRect(s.hull), q = r.corners, a = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]), b = Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1]); return Math.max(a, b) / Math.min(a, b) > 1.15 && Math.max(a, b) / Math.min(a, b) < 4.5; });
  // the size most symbols share (areas within a factor 4 of the weighted middle one)
  if (syms.length < 4) return none;
  const am = mid(syms.map((s) => s.a)); syms = syms.filter((s) => s.a > am / 4 && s.a < am * 4);
  if (syms.length < 4) return none;
  // the plane: H = perspective (g, h) after stretch and shear (p, q), about the photo centre. Cost: how unlike the symbols are
  const K = Math.max(W, Hh) / 2, view = ([g, h, p, q]: number[]): Mat3 => { // image -> plane
    const cx = W / 2, cy = Hh / 2; // x' = (x-cx)/K ...; w = 1 + g x' + h y'; u = (x' + p y') / w; v = q' y' / w
    const e = Math.exp(q), k = 1 / K;
    return [k, p * k, -k * cx - p * k * cy, 0, e * k, -e * k * cy, g * k, h * k, 1 - g * k * cx - h * k * cy];
  };
  // symbols of one card stack straight across their long axis: each symbol and its nearest alike one, 1 to 2 widths off
  const pairs: [number, number][] = [];
  syms.forEach((a, i) => { let bj = -1, bd = Infinity; syms.forEach((b, j) => { const d = Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]); if (j !== i && Math.abs(Math.log(a.a / b.a)) < 0.35 && Math.abs(a.fill - b.fill) < 0.12 && d < bd) { bd = d; bj = j; } }); if (bj >= 0 && bd < 1.3 * Math.sqrt(a.a * 2)) pairs.push([i, bj]); });
  const cost = (v: number[]) => {
    if (Math.abs(v[0]) + Math.abs(v[1]) > 0.85 || Math.abs(v[2]) > 1.5 || Math.abs(v[3]) > 1.3) return 1e3;
    const H = view(v), r = syms.map((s) => seen(H, s)), l = r.map((x) => Math.log(x.l)), w = r.map((x) => Math.log(x.w)), ml = mid(l), mw = mid(w);
    const rob = (x: number, s: number) => { const z = (x / s) ** 2; return z / (1 + z); };
    // turn: against the most common one modulo 90 degrees (cards can lie either way)
    const t0 = r.map((x) => x.t); let bt = 9e9; for (const t of t0) { let s = 0; for (const u of t0) s += rob(Math.sin(2 * (u - t)) / 2, 0.08); bt = Math.min(bt, s); }
    let s = 0; for (let i = 0; i < r.length; i++) s += rob(l[i] - ml, 0.08) + rob(w[i] - mw, 0.12) + rob(l[i] - w[i] - Math.log(2.05), 0.15);
    let pc = 0; for (const [i, j] of pairs) pc += rob(Math.cos(Math.atan2(r[j].c[1] - r[i].c[1], r[j].c[0] - r[i].c[0]) - r[i].t), 0.08);
    return (s + bt + pc) / r.length + 0.05 * (v[0] ** 2 + v[1] ** 2) + 0.02 * v[2] ** 2;
  };
  // search: Nelder-Mead from a few tilts
  let best = { v: [0, 0, 0, 0], c: cost([0, 0, 0, 0]) };
  for (const s of [[0, 0, 0, 0], [0, -0.3, 0, 0.3], [0, 0.3, 0, 0.3], [0, 0, 0, 0.5], [0, 0, 0, -0.5], [0.3, 0, 0, -0.3], [-0.3, 0, 0, -0.3], [0, -0.3, 0.3, 0.6], [0, -0.3, -0.3, 0.6]]) {
    let S = [s, ...[0, 1, 2, 3].map((i) => s.map((x, k) => x + (k === i ? 0.15 : 0)))].map((v) => ({ v, c: cost(v) }));
    for (let it = 0; it < 120; it++) {
      S.sort((a, b) => a.c - b.c); if (S[4].c - S[0].c < 1e-4) break;
      const o = [0, 1, 2, 3].map((k) => (S[0].v[k] + S[1].v[k] + S[2].v[k] + S[3].v[k]) / 4), go = (t: number) => { const v = o.map((x, k) => x + t * (S[4].v[k] - x)); return { v, c: cost(v) }; };
      const r = go(-1); if (r.c < S[0].c) { const e = go(-2); S[4] = e.c < r.c ? e : r; } else if (r.c < S[3].c) S[4] = r; else { const k = go(r.c < S[4].c ? -0.5 : 0.5); if (k.c < Math.min(r.c, S[4].c)) S[4] = k; else S = S.map((x, i) => (i ? (() => { const v = x.v.map((y, j) => (y + S[0].v[j]) / 2); return { v, c: cost(v) }; })() : x)); }
    }
    S.sort((a, b) => a.c - b.c); if (S[0].c < best.c) best = S[0];
  }
  const V = view(best.v), r0 = syms.map((s) => seen(V, s)), k = SL / mid(r0.map((x) => x.l)), H: Mat3 = [V[0] * k, V[1] * k, V[2] * k, V[3] * k, V[4] * k, V[5] * k, V[6], V[7], V[8]] as Mat3;
  // symbols that fit, joined into rows: side by side, 0.9 to 1.6 widths apart across the long axis
  const S = syms.map((s) => seen(H, s)), wm = mid(S.map((x) => x.w)), ok = S.filter((x) => Math.abs(Math.log(x.l / SL)) < 0.3 && Math.abs(Math.log(x.w / wm)) < 0.4);
  const used = new Set<number>(), rows: { c: Pt; t: number }[] = [];
  const beside = (a: typeof ok[0], b: typeof ok[0]) => { const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1], cs = Math.cos(a.t), sn = Math.sin(a.t), al = Math.abs(dx * cs + dy * sn), ac = Math.abs(-dx * sn + dy * cs); return al < 0.25 * SL && ac > 1.0 * wm && ac < 1.65 * wm && Math.abs(Math.sin(a.t - b.t)) < 0.3; };
  ok.forEach((_, i) => {
    if (used.has(i)) return; const g = [i]; used.add(i);
    for (let j = 0; j < g.length; j++) ok.forEach((b, n) => { if (!used.has(n) && beside(ok[g[j]], b)) { used.add(n); g.push(n); } });
    if (g.length > 3) return;
    let x = 0, y = 0, c2 = 0, s2 = 0; for (const n of g) { x += ok[n].c[0] / g.length; y += ok[n].c[1] / g.length; c2 += Math.cos(2 * ok[n].t); s2 += Math.sin(2 * ok[n].t); }
    let t = Math.atan2(s2, c2) / 2;
    if (g.length > 1) { const far = g.map((n) => ok[n].c).sort((p, q) => Math.hypot(q[0] - x, q[1] - y) - Math.hypot(p[0] - x, p[1] - y)); const u = Math.atan2(far[0][1] - y, far[0][0] - x) + Math.PI / 2; t += Math.atan(Math.tan(u - t)) * 0.5; } // the row's own direction, half and half
    rows.push({ c: [x, y], t });
  });
  // the camera sees the plane from one side: the inverse maps cards back to the photo
  const box: Q = [[0, 0], [W, 0], [W, Hh], [0, Hh]], back = homography(box.map(([x, y]) => apply(H, x, y)), box);
  const size = (S0: number, L0: number) => rows.map(({ c, t }) => { const cs = Math.cos(t), sn = Math.sin(t); return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as Pt[]).map(([u, v]) => { const a = (u * S0) / 2, b = (v * L0) / 2; return apply(back, c[0] + a * cs - b * sn, c[1] + a * sn + b * cs); }); });
  return { cards: size(...CARD), size, H, rows: rows.length };
}
