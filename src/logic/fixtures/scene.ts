// Synthetic "photos" of SET cards for tests: rasterises the app's own shape art (src/assets/shape-*.svg) with the
// colours and stripes of SetCard, then adds rotation, scale, perspective, uneven light, colour cast and noise.
// Pure TS (no canvas), seeded, so tests and the browser can both build the same image.
import { DECK, type Card } from '../set.ts';
import { apply, homography, type Pt } from '../geom.ts';
import { OUTLINES } from '../shapes.ts';
import type { Img } from '../photo.ts';

type RGB = readonly [number, number, number];
const INK: RGB[] = [[0xd6, 0x29, 0x3e], [0x12, 0x93, 0x5a], [0x6f, 0x3f, 0xd1]]; // same as CardSvg INK
const FACE: RGB = [0xf7, 0xf6, 0xf1];
const EDGE: RGB = [0x9a, 0x9a, 0xb0];
const WHITE: RGB = [255, 255, 255]; // stripe pattern background
// Symbol layout: scale of the 60 x 30 symbol, gap between symbols (card units), and side by side (symbols turned
// upright) instead of stacked. The default is this app's cards (CardSvg ROWS: centres 75 / 57, 93 / 39, 75, 111).
export interface Layout { scale?: number; gap?: number; horizontal?: boolean }
const centres = (count: number, { scale = 1, gap = 6, horizontal = false }: Layout) =>
  Array.from({ length: count + 1 }, (_, i) => (horizontal ? 50 : 75) + (i - count / 2) * (30 * scale + gap));

// Each shape rasterised once at R px per viewBox unit: 0 outside, 1 stroke (width 3), 2 interior.
const R = 8;
function rasterise(poly: Pt[]): Uint8Array {
  const g = new Uint8Array(60 * R * 30 * R);
  for (let j = 0; j < 30 * R; j++) {
    for (let i = 0; i < 60 * R; i++) {
      const x = (i + 0.5) / R, y = (j + 0.5) / R;
      let inside = false;
      let d2 = Infinity;
      for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
        const [ax, ay] = poly[l], [bx, by] = poly[k];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        d2 = Math.min(d2, (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2);
      }
      g[j * 60 * R + i] = d2 < 1.5 * 1.5 ? 1 : inside ? 2 : 0;
    }
  }
  return g;
}
let shapes: Uint8Array[] | null = null;
const shapeGrids = () => (shapes ??= OUTLINES.map(rasterise));

// Colour of a card face at (u, v) in its 100 x 150 viewBox, or null outside the rounded card.
export function face(card: Card, u: number, v: number, lay: Layout = {}): RGB | null {
  const dx = Math.max(10 - u, u - 90, 0), dy = Math.max(10 - v, v - 140, 0);
  const r = Math.hypot(dx, dy);
  if (u < 0.5 || u > 99.5 || v < 0.5 || v > 149.5 || r > 9.5) return null;
  if (r > 8.5 || u < 1.5 || u > 98.5 || v < 1.5 || v > 148.5) return EDGE;
  const [count, shape, shading, colour] = card;
  const k = lay.scale ?? 1;
  for (const c of centres(count, lay)) {
    // position inside the 60 x 30 symbol box (upright symbols: x runs down the card)
    const [x, y] = lay.horizontal ? [(v - (75 - 30 * k)) / k, (u - (c - 15 * k)) / k] : [(u - (50 - 30 * k)) / k, (v - (c - 15 * k)) / k];
    if (x < 0 || x >= 60 || y < 0 || y >= 30) continue;
    const s = shapeGrids()[shape][Math.floor(y * R) * 60 * R + Math.floor(x * R)];
    if (s === 1 || (s === 2 && shading === 0)) return INK[colour];
    if (s === 2 && shading === 1) return v % 4 >= 1.4 && v % 4 < 2.8 ? INK[colour] : WHITE;
  }
  return FACE;
}

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SceneOpts {
  seed: number;
  count?: number; // cards in the photo
  width?: number;
  height?: number;
  rotate?: number; // max rotation, degrees (plus a random quarter turn)
  perspective?: number; // max corner jitter, fraction of card width
  light?: number; // 0 flat .. 1 strong gradient
  noise?: number; // uniform noise amplitude, 0..255
  cards?: readonly Card[]; // fixed cards instead of random ones
  // per-card variation, 0..1 (off by default so seeded tests keep their scenes): size (resolution),
  // brightness / shadow, colour cast and ink fading
  vary?: number;
  cast?: number; // whole-photo colour cast strength (default 0.12)
  // a grey-brown smudge on every card with 2-3 symbols, drawn from one symbol into the next (or across all three)
  // so their ink connects: width in card units (the outline stroke is 3), dark = face brightness under it (0..1)
  smudge?: { width: number; dark: number; ink?: boolean };
  layout?: Layout; // symbol size, spacing, orientation (default: this app's cards) // ink: smeared card ink (the symbols' colour) instead of dirt
}
export interface Scene {
  img: Img;
  truth: { card: Card; corners: Pt[] }[];
}

export function scene(o: SceneOpts): Scene {
  const { seed, width: W = 800, height: H = 600, rotate = 20, perspective = 0.06, light = 0.5, noise = 12, vary = 0, cast: castK = 0.12 } = o;
  const rand = rng(seed);
  const pool = [...DECK];
  const cards =
    o.cards ?? Array.from({ length: o.count ?? 12 }, () => pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  const cols = Math.ceil(Math.sqrt((cards.length * W) / H));
  const rows = Math.ceil(cards.length / cols);
  const cw = W / cols, ch = H / rows;
  const s = (0.72 * Math.min(cw, ch)) / 150; // px per card unit; the diagonal (180) still fits the cell
  const unit: Pt[] = [[0, 0], [100, 0], [100, 150], [0, 150]];
  const placed = cards.map((card, n) => {
    const cx = (n % cols + 0.5) * cw + (rand() - 0.5) * 0.1 * cw;
    const cy = (Math.floor(n / cols) + 0.5) * ch + (rand() - 0.5) * 0.1 * ch;
    const t = ((rand() * 2 - 1) * rotate * Math.PI) / 180 + (rand() < 0.5 ? Math.PI / 2 : 0);
    const k = vary ? 1 - vary * 0.45 * rand() : 1; // smaller card = fewer pixels per symbol
    const tone: RGB = vary ? [0, 1, 2].map(() => 1 - vary * 0.5 * rand() + vary * 0.15 * rand()) as unknown as RGB : [1, 1, 1];
    const shade = vary ? 1 - vary * 0.55 * rand() : 1; // local shadow
    const fade = vary ? vary * 0.5 * rand() : 0; // washed-out ink, toward the card white
    const corners = unit.map(([u, v]): Pt => {
      const x = (u - 50) * s * k, y = (v - 75) * s * k;
      const j = perspective * 100 * s;
      return [cx + x * Math.cos(t) - y * Math.sin(t) + (rand() - 0.5) * j, cy + x * Math.sin(t) + y * Math.cos(t) + (rand() - 0.5) * j];
    });
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    // smudge: a segment in card units from inside one symbol to inside the next (5 units into each)
    let smear: [Pt, Pt] | null = null;
    if (o.smudge && card[0] > 0) {
      const lay = o.layout ?? {}, k = lay.scale ?? 1, ys0 = centres(card[0], lay);
      const a = card[0] === 2 && rand() < 0.3 ? [0, 2] : (() => { const i = Math.floor(rand() * (ys0.length - 1)); return [i, i + 1]; })();
      const x0 = (lay.horizontal ? 65 : 40) + rand() * 20, x1 = x0 + (rand() - 0.5) * 16;
      smear = lay.horizontal ? [[ys0[a[0]] + 5 * k, x0], [ys0[a[1]] - 5 * k, x1]] : [[x0, ys0[a[0]] + 5 * k], [x1, ys0[a[1]] - 5 * k]];
    }
    return {
      card,
      smear,
      tone,
      shade,
      fade,
      corners,
      inv: homography(corners, unit),
      box: [Math.floor(Math.min(...xs)), Math.ceil(Math.max(...xs)), Math.floor(Math.min(...ys)), Math.ceil(Math.max(...ys))],
    };
  });

  const felt: RGB = [30 + rand() * 40, 50 + rand() * 40, 40 + rand() * 50];
  const cast: RGB = [1 + (rand() - 0.5) * castK, 1, 1 + (rand() - 0.5) * castK];
  const ph = [rand() * 6, rand() * 6, rand() * 6];
  const lx = rand(), ly = rand();
  const data = new Uint8ClampedArray(W * H * 4);
  const px = [0, 0, 0];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tex = 1 + 0.08 * Math.sin(x / 23 + ph[0]) * Math.sin(y / 31 + ph[1]) + 0.05 * Math.sin((x + y) / 7 + ph[2]);
      px[0] = felt[0] * tex; px[1] = felt[1] * tex; px[2] = felt[2] * tex;
      for (const p of placed) {
        if (x < p.box[0] || x > p.box[1] || y < p.box[2] || y > p.box[3]) continue;
        const acc = [0, 0, 0];
        let hit = 0;
        for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
          const [u, v] = apply(p.inv, x + ox, y + oy);
          let c = face(p.card, u, v, o.layout);
          if (!c) continue;
          if (p.smear && o.smudge) {
            const [[ax, ay], [bx, by]] = p.smear, dx = bx - ax, dy = by - ay;
            const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)));
            const d = Math.hypot(u - ax - t * dx, v - ay - t * dy);
            const w = Math.max(0, Math.min(1, (o.smudge.width / 2 - d) / 0.8 + 0.5)); // soft edge
            const sm = o.smudge, ink = INK[p.card[3]];
            if (w) c = c.map((ch, q) => (sm.ink ? ch * (1 - w * (1 - sm.dark)) + ink[q] * w * (1 - sm.dark) : ch * (1 - w + w * sm.dark * [0.95, 0.88, 0.8][q]))) as unknown as RGB;
          }
          hit++;
          for (let q = 0; q < 3; q++) acc[q] += (c[q] + (250 - c[q]) * p.fade) * p.tone[q] * p.shade;
        }
        if (hit) for (let k = 0; k < 3; k++) px[k] = (acc[k] + px[k] * (4 - hit)) / 4;
      }
      const L = 1 - light * 0.45 * Math.abs(x / W - lx) - light * 0.3 * Math.abs(y / H - ly);
      const i = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) data[i + k] = px[k] * L * cast[k] + (rand() - 0.5) * 2 * noise;
      data[i + 3] = 255;
    }
  }
  return { img: { width: W, height: H, data }, truth: placed.map(({ card, corners }) => ({ card, corners })) };
}
