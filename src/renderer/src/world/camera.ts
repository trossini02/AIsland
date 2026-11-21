/**
 * The island camera's limits and keyboard moves (Task 8.1), as pure functions of where the camera is and the point it looks
 * at (three.js metres: y is up, x east, z south). The live view applies `clampOrbit` after every camera change, so however
 * the owner drags, scrolls or presses keys, the camera never goes under the ground, too near, too far or off the island.
 */
export interface Vec3 { x: number; y: number; z: number }

export interface OrbitLimits {
  minDistance: number;
  maxDistance: number;
  /** The largest angle from straight up at which the camera may look at its point (radians), so it never looks from below. */
  maxPolar: number;
  /** How far from the island's centre (across the ground) the point it looks at may go, in metres. */
  reach: number;
  /** How far above the ground (or the sea, at 0) the camera stays, in metres. */
  clearance: number;
  /** The ground's top at (x, z): the land, a rock or a wall, not a roof or a tree top (the camera can look in under those). */
  groundAt(x: number, z: number): number;
}

/** The camera and the point it looks at, kept within `lim`. A pose already within every limit comes back exactly as it was. */
export function clampOrbit(target: Vec3, camera: Vec3, lim: OrbitLimits): { target: Vec3; camera: Vec3 } {
  const t = { ...target };
  const c = { ...camera };
  // The point it looks at stays over the island; the camera moves with it, so the view keeps its angle.
  const r = Math.hypot(t.x, t.z);
  if (r > lim.reach) {
    const k = lim.reach / r;
    const dx = t.x * k - t.x, dz = t.z * k - t.z;
    t.x += dx; t.z += dz; c.x += dx; c.z += dz;
  }
  // The distance and the angle from straight up, keeping the side it looks from.
  const ox = c.x - t.x, oy = c.y - t.y, oz = c.z - t.z;
  const d = Math.hypot(ox, oy, oz);
  const dist = Math.min(lim.maxDistance, Math.max(lim.minDistance, d));
  const polar = d > 0 ? Math.acos(Math.max(-1, Math.min(1, oy / d))) : 0;
  const angle = Math.min(polar, lim.maxPolar);
  if (dist !== d || angle !== polar) {
    const across = Math.hypot(ox, oz);
    const sx = across > 0 ? ox / across : 0, sz = across > 0 ? oz / across : 1;
    c.x = t.x + dist * Math.sin(angle) * sx;
    c.y = t.y + dist * Math.cos(angle);
    c.z = t.z + dist * Math.sin(angle) * sz;
  }
  // Above the ground and above the sea.
  const floor = Math.max(lim.groundAt(c.x, c.z), 0) + lim.clearance;
  if (c.y < floor) c.y = floor;
  return { target: t, camera: c };
}

/** A pan step, as a share of the camera's distance (so it feels the same near and far), and never less than half a metre. */
const PAN_SHARE = 0.06, PAN_MIN = 0.5;
/** One press of + brings the camera this much nearer; − takes it as much farther. */
const ZOOM = 0.85;

/**
 * What a key does to the view: the arrow keys pan the camera and its point across the ground, the way the camera faces
 * (up is away from the camera); + (or =) zooms in and − (or _) zooms out. Null for any other key.
 */
export function keyMove(key: string, target: Vec3, camera: Vec3): { target: Vec3; camera: Vec3 } | null {
  const ox = camera.x - target.x, oy = camera.y - target.y, oz = camera.z - target.z;
  const d = Math.hypot(ox, oy, oz);
  if (key === '+' || key === '=' || key === '-' || key === '_') {
    const k = key === '+' || key === '=' ? ZOOM : 1 / ZOOM;
    return { target: { ...target }, camera: { x: target.x + ox * k, y: target.y + oy * k, z: target.z + oz * k } };
  }
  const across = Math.hypot(ox, oz);
  const fx = across > 0 ? -ox / across : 0, fz = across > 0 ? -oz / across : -1;   // the way it faces, across the ground
  const step = Math.max(PAN_MIN, d * PAN_SHARE);
  const move: Record<string, [number, number]> = {
    ArrowUp: [fx, fz], ArrowDown: [-fx, -fz], ArrowRight: [-fz, fx], ArrowLeft: [fz, -fx],
  };
  const m = move[key];
  if (!m) return null;
  const dx = m[0] * step, dz = m[1] * step;
  return {
    target: { x: target.x + dx, y: target.y, z: target.z + dz },
    camera: { x: camera.x + dx, y: camera.y, z: camera.z + dz },
  };
}

/**
 * How far the Full island's land reaches from its centre (metres, measured on its generated ground; it is the same for
 * every seed). Its home view, 111 m from the centre, is the one the others are scaled from (audit P1-5).
 */
export const FULL_LAND_RADIUS = 59;
/** The Full island's home view: from the south-east, 60 m up, looking at the centre. */
const HOME_FULL: Vec3 = { x: 62, y: 60, z: 70 };
const HOME_MIN = 30, HOME_MAX = 420;

/**
 * How far the land reaches from the island's centre (metres): the farthest point, on a lattice `step` metres apart over
 * the island's area, whose ground stands above the sea. 0 with no land.
 */
export function landRadius(groundAt: (x: number, z: number) => number, area: { x0: number; z0: number; w: number; d: number }, step = 1): number {
  let r = 0;
  for (let x = area.x0; x < area.x0 + area.w; x += step) {
    for (let z = area.z0; z < area.z0 + area.d; z += step) {
      const d = Math.hypot(x, z);
      if (d > r && groundAt(x, z) > 0) r = d;
    }
  }
  return r;
}

/**
 * The view an island opens with, and the one "Reset view" goes back to (audit P1-5): from the south-east at the centre, as
 * far away as fits its land, so the small Classic island fills the frame as the Full one does. Between 30 and 420 m.
 */
export function homePose(landR: number): { target: Vec3; camera: Vec3 } {
  const full = Math.hypot(HOME_FULL.x, HOME_FULL.y, HOME_FULL.z);
  const dist = Math.min(HOME_MAX, Math.max(HOME_MIN, (full * landR) / FULL_LAND_RADIUS));
  const k = dist / full;
  return { target: { x: 0, y: 0, z: 0 }, camera: { x: HOME_FULL.x * k, y: HOME_FULL.y * k, z: HOME_FULL.z * k } };
}
