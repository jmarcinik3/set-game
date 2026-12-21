// Small 2D geometry helpers for the photo pipeline.
export type Pt = readonly [number, number];
export type Mat3 = readonly number[]; // row-major 3x3

// Homography mapping src[i] -> dst[i] for four point pairs (h33 = 1, Gauss-Jordan on the 8x8 system).
export function homography(src: readonly Pt[], dst: readonly Pt[]): Mat3 {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return [...A.map((row, i) => row[8] / row[i]), 1];
}

export function apply(H: Mat3, x: number, y: number): Pt {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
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
