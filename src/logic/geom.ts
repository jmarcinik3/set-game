// Small 2D geometry helpers for the photo pipeline.
export type Pt = readonly [number, number];
export type Mat3 = readonly number[]; // row-major 3x3

// Gauss-Jordan with partial pivoting on n rows of n + 1 numbers (the last one the right-hand side), in place.
// An unknown whose pivot is under `eps` gets null.
export function solve(M: number[][], eps = 0): (number | null)[] {
  const n = M.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < eps) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => (Math.abs(row[i]) < eps ? null : row[n] / row[i]));
}

// Homography mapping src[i] -> dst[i] for four point pairs (h33 = 1).
export function homography(src: readonly Pt[], dst: readonly Pt[]): Mat3 {
  const A = src.flatMap(([x, y], i) => {
    const [u, v] = dst[i];
    return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
  });
  return [...(solve(A) as number[]), 1];
}

export function apply(H: Mat3, x: number, y: number): Pt {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export const mapAll = (H: Mat3, pts: readonly Pt[]): Pt[] => pts.map(([x, y]) => apply(H, x, y));
export const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const box = (w: number, h: number): Pt[] => [[0, 0], [w, 0], [w, h], [0, h]];
export const centre = (q: readonly Pt[]): Pt => [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4]; // of a quad

// Whether a point is in a convex quad (its border counts).
export function inQuad(q: readonly Pt[], x: number, y: number): boolean {
  let pos = false, neg = false;
  for (let k = 0; k < 4; k++) {
    const p = q[k], r = q[(k + 1) % 4], z = (r[0] - p[0]) * (y - p[1]) - (r[1] - p[1]) * (x - p[0]);
    if (z > 0) pos = true; else if (z < 0) neg = true;
  }
  return !(pos && neg);
}
// Share of quad q inside quad c, on an n x n grid of points across q.
export function share(q: readonly Pt[], c: readonly Pt[], n: number): number {
  let on = 0;
  for (let i = 0.5; i < n; i++) for (let j = 0.5; j < n; j++) {
    const u = i / n, v = j / n, [x, y] = [0, 1].map((k) => (1 - v) * ((1 - u) * q[0][k] + u * q[1][k]) + v * ((1 - u) * q[3][k] + u * q[2][k]));
    if (inQuad(c, x, y)) on++;
  }
  return on / (n * n);
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

// Convex hull, counter-clockwise (monotone chain).
export function convexHull(points: readonly Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const half = (list: Pt[]) => {
    const h: Pt[] = [];
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half(p.reverse())];
}

export const area = (poly: readonly Pt[]) =>
  Math.abs(poly.reduce((s, a, i) => s + cross([0, 0], a, poly[(i + 1) % poly.length]), 0)) / 2;

// Smallest-area enclosing rectangle of a convex hull; one side is always parallel to a hull edge.
export function minAreaRect(hull: readonly Pt[]): { corners: Pt[]; area: number } {
  let best = { corners: [] as Pt[], area: Infinity };
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i];
    const [bx, by] = hull[(i + 1) % hull.length];
    const len = Math.hypot(bx - ax, by - ay);
    if (!len) continue;
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of hull) {
      const u = x * ux + y * uy;
      const v = -x * uy + y * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const a = (u1 - u0) * (v1 - v0);
    if (a < best.area) {
      const at = (u: number, v: number): Pt => [u * ux - v * uy, u * uy + v * ux];
      best = { corners: [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], area: a };
    }
  }
  // A hull of one repeated point has no edge to align to: a zero-area rect at that point (callers index corners).
  if (!best.corners.length && hull.length) best = { corners: [hull[0], hull[0], hull[0], hull[0]], area: 0 };
  return best;
}

// The 8-connected pieces of a w x h mask: each one's pixels and bounding box.
export interface Piece { px: number[]; x0: number; x1: number; y0: number; y1: number }
export function pieces(mask: Uint8Array, w: number, h: number): Piece[] {
  const seen = new Uint8Array(w * h), out: Piece[] = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || seen[s]) continue;
    const st = [s], px: number[] = [];
    seen[s] = 1;
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    while (st.length) {
      const p = st.pop()!, x = p % w, y = (p - x) / w;
      px.push(p);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let Y = Math.max(0, y - 1); Y <= Math.min(h - 1, y + 1); Y++) for (let X = Math.max(0, x - 1); X <= Math.min(w - 1, x + 1); X++) {
        const q = Y * w + X;
        if (mask[q] && !seen[q]) { seen[q] = 1; st.push(q); }
      }
    }
    out.push({ px, x0, x1, y0, y1 });
  }
  return out;
}
