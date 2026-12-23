// Shape outlines from the app's own art (src/assets/shape-*.svg), shared by the photo reader (shape.ts) and the
// synthetic fixtures.
import diamondSvg from '../assets/shape-diamond.svg?raw';
import ovalSvg from '../assets/shape-oval.svg?raw';
import squiggleSvg from '../assets/shape-squiggle.svg?raw';
import type { Pt } from './geom.ts';

const nums = (s: string) => (s.match(/-?[\d.]+/g) ?? []).map(Number);

// Outline polygon (in the 60 x 30 viewBox) of a shape file: <polygon points>, <rect rx> or a path of M/C/Z.
function outline(raw: string): Pt[] {
  const pts = raw.match(/points="([^"]+)"/);
  if (pts) {
    const n = nums(pts[1]);
    return n.flatMap((_, i) => (i % 2 ? [] : [[n[i], n[i + 1]] as Pt]));
  }
  const rect = raw.match(/<rect ([^>]+)>/);
  if (rect) {
    const a = (k: string) => Number(rect[1].match(new RegExp(`\\b${k}="([^"]+)"`))?.[1] ?? 0);
    const [x, y, w, h, r] = [a('x'), a('y'), a('width'), a('height'), a('rx')];
    const out: Pt[] = [];
    const centres: Pt[] = [[x + w - r, y + r], [x + w - r, y + h - r], [x + r, y + h - r], [x + r, y + r]];
    centres.forEach(([cx, cy], q) => {
      for (let s = 0; s <= 8; s++) {
        const t = ((q - 1) * Math.PI) / 2 + (s / 8) * (Math.PI / 2);
        out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
      }
    });
    return out;
  }
  const d = raw.match(/ d="([^"]+)"/)![1];
  const tok = d.match(/[MCZ]|-?[\d.]+/g)!;
  const out: Pt[] = [];
  let cur: Pt = [0, 0];
  for (let i = 0; i < tok.length; ) {
    const t = tok[i++];
    if (t === 'M') cur = [Number(tok[i++]), Number(tok[i++])];
    else if (t === 'C' || !Number.isNaN(Number(t))) {
      if (t !== 'C') i--;
      const [x1, y1, x2, y2, x3, y3] = tok.slice(i, i + 6).map(Number);
      i += 6;
      for (let s = 1; s <= 16; s++) {
        const u = s / 16, v = 1 - u;
        out.push([
          v ** 3 * cur[0] + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u ** 3 * x3,
          v ** 3 * cur[1] + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u ** 3 * y3,
        ]);
      }
      cur = [x3, y3];
    }
  }
  return out;
}

// Outline per shape value (diamond, oval, squiggle), in the 60 x 30 viewBox.
export const OUTLINES: Pt[][] = [diamondSvg, ovalSvg, squiggleSvg].map(outline);

// Whether (x, y) is inside the polygon, and its squared distance to the outline.
export function toPoly(poly: readonly Pt[], x: number, y: number): { inside: boolean; d2: number } {
  let inside = false, d2 = Infinity;
  for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
    const [ax, ay] = poly[l], [bx, by] = poly[k];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    d2 = Math.min(d2, (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2);
  }
  return { inside, d2 };
}
