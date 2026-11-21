/**
 * Easing curves for motion drawn frame by frame in the 3D views (the faces, the Looks preview's turn): the app's CSS curves
 * (DESIGN.md, Motion) as functions of time. One solver, so the curves can't drift apart (Task 8.0d fix round 1, review
 * minor 3).
 */

/** One coordinate of a cubic Bézier from 0 to 1 with control values `a` and `b`, at `s`. */
function bezier(a: number, b: number, s: number): number {
  const r = 1 - s;
  return 3 * a * s * r * r + 3 * b * s * s * r + s * s * s;
}

/**
 * The curve cubic-bezier(x1, y1, x2, y2): the progress at time `t` (0..1), its x solved by bisection (24 steps, well under
 * a thousandth). The returned function allocates nothing, so it can run every frame.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  return (t) => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (bezier(x1, x2, mid) < t) lo = mid; else hi = mid;
    }
    return bezier(y1, y2, (lo + hi) / 2);
  };
}

/** The strong ease-out, the app's --ease-out: cubic-bezier(0.23, 1, 0.32, 1). */
export const easeOut = cubicBezier(0.23, 1, 0.32, 1);
/** The strong ease-in-out: cubic-bezier(0.77, 0, 0.175, 1). */
export const easeInOut = cubicBezier(0.77, 0, 0.175, 1);
