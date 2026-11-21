import { describe, expect, it } from 'vitest';
import { FULL_LAND_RADIUS, clampOrbit, homePose, keyMove, landRadius, type OrbitLimits, type Vec3 } from './camera';

const flat = (h: number) => (): number => h;
const LIMITS: OrbitLimits = { minDistance: 3, maxDistance: 420, maxPolar: Math.PI * 0.47, reach: 60, clearance: 0.6, groundAt: flat(0) };
const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** The angle from straight up to the camera, seen from the point it looks at. */
const polar = (t: Vec3, c: Vec3): number => Math.acos((c.y - t.y) / dist(t, c));

describe('clampOrbit (Task 8.1): the camera never goes under the ground or off the island', () => {
  it('leaves a pose that keeps every limit as it is', () => {
    const r = clampOrbit(v(0, 0, 0), v(62, 60, 70), LIMITS);
    expect(r).toEqual({ target: v(0, 0, 0), camera: v(62, 60, 70) });
  });

  it('lifts a camera that went into the ground to just above it, wherever the ground is', () => {
    const hill = { ...LIMITS, groundAt: (x: number) => (x > 5 ? 12 : 2) };
    const r = clampOrbit(v(0, 2, 0), v(10, 8, 0), hill);
    expect(r.camera).toEqual(v(10, 12.6, 0));
    expect(r.target).toEqual(v(0, 2, 0));
    // Over the sea (no ground but the water at 0), it stays above the water, even looking at a point under it.
    expect(clampOrbit(v(0, -3, 0), v(0.5, -2, 30), { ...LIMITS, groundAt: flat(-10) }).camera.y).toBeCloseTo(0.6, 6);
  });

  it('keeps the distance between the nearest and the farthest allowed, along the same line', () => {
    const far = clampOrbit(v(0, 0, 0), v(300, 300, 300), LIMITS);
    expect(dist(far.target, far.camera)).toBeCloseTo(420, 6);
    expect(far.camera.x).toBeCloseTo(far.camera.z, 6);
    const near = clampOrbit(v(0, 0, 0), v(1, 1, 0), LIMITS);
    expect(dist(near.target, near.camera)).toBeCloseTo(3, 6);
    expect(near.camera.x).toBeCloseTo(near.camera.y, 6);
  });

  it('never tips below the highest allowed angle from straight up, keeping the side it looks from', () => {
    const low = clampOrbit(v(0, 10, 0), v(0, 10, 50), { ...LIMITS, groundAt: flat(-100) });   // level with the point: 90°
    expect(polar(low.target, low.camera)).toBeCloseTo(LIMITS.maxPolar, 6);
    expect(dist(low.target, low.camera)).toBeCloseTo(50, 6);
    expect(low.camera.x).toBeCloseTo(0, 6);
    expect(low.camera.z).toBeGreaterThan(0);
  });

  it('keeps the point it looks at over the island, moving the camera with it', () => {
    const r = clampOrbit(v(80, 0, 0), v(90, 20, 0), LIMITS);
    expect(r.target).toEqual(v(60, 0, 0));
    expect(r.camera).toEqual(v(70, 20, 0));
  });
});

describe('keyMove (Task 8.1): the arrow keys pan across the ground and + and − zoom', () => {
  // The camera south of the point it looks at (three.js: +z is south), so up is north (−z) and right is east (+x).
  const t = v(0, 0, 0), c = v(0, 30, 40);

  it('pans the camera and the point it looks at together, the way the camera faces, by a step that grows with the distance', () => {
    const up = keyMove('ArrowUp', t, c)!;
    expect(up.target.z).toBeLessThan(0);
    expect(up.target.x).toBeCloseTo(0, 6);
    expect(up.target.y).toBe(0);
    expect(up.camera.z - c.z).toBeCloseTo(up.target.z - t.z, 6);
    expect(up.camera.y).toBe(c.y);
    expect(keyMove('ArrowRight', t, c)!.target.x).toBeGreaterThan(0);
    expect(keyMove('ArrowLeft', t, c)!.target.x).toBeLessThan(0);
    expect(keyMove('ArrowDown', t, c)!.target.z).toBeGreaterThan(0);
    const step = Math.abs(up.target.z);
    const farUp = keyMove('ArrowUp', t, v(0, 60, 80))!;
    expect(Math.abs(farUp.target.z)).toBeCloseTo(step * 2, 6);
  });

  it('zooms in with + (or =) and out with − (or _), keeping the point it looks at', () => {
    const near = keyMove('+', t, c)!;
    expect(near.target).toEqual(t);
    expect(dist(near.target, near.camera)).toBeLessThan(50);
    expect(dist(keyMove('=', t, c)!.target, keyMove('=', t, c)!.camera)).toBeCloseTo(dist(near.target, near.camera), 6);
    const away = keyMove('-', t, c)!;
    expect(dist(away.target, away.camera)).toBeGreaterThan(50);
    expect(dist(keyMove('_', t, c)!.target, keyMove('_', t, c)!.camera)).toBeCloseTo(dist(away.target, away.camera), 6);
  });

  it('does nothing for any other key', () => {
    expect(keyMove('a', t, c)).toBeNull();
    expect(keyMove('Enter', t, c)).toBeNull();
  });
});

describe('the home view fits the island (audit P1-5)', () => {
  it("measures how far the land reaches from the centre, the ground's top above the sea", () => {
    const disc = (r: number) => (x: number, z: number): number => (Math.hypot(x, z) <= r ? 1 : -2);
    expect(landRadius(disc(20), { x0: -64, z0: -64, w: 128, d: 128 })).toBeGreaterThan(19);
    expect(landRadius(disc(20), { x0: -64, z0: -64, w: 128, d: 128 })).toBeLessThanOrEqual(20);
    expect(landRadius(flat(-2), { x0: -64, z0: -64, w: 128, d: 128 })).toBe(0);
  });

  it('keeps the Full island view as it was: from the south-east at the centre, 111 m away', () => {
    const home = homePose(FULL_LAND_RADIUS);
    expect(home.target).toEqual(v(0, 0, 0));
    expect(home.camera.x).toBeCloseTo(62, 6);
    expect(home.camera.y).toBeCloseTo(60, 6);
    expect(home.camera.z).toBeCloseTo(70, 6);
  });

  it('comes nearer for a small island and farther for a big one, along the same line, between 30 and 420 m', () => {
    const classic = homePose(16.8), big = homePose(117);
    const d = (p: { target: Vec3; camera: Vec3 }) => dist(p.target, p.camera);
    expect(d(classic)).toBeCloseTo(111.1 * 16.8 / FULL_LAND_RADIUS, 0);
    expect(d(big)).toBeCloseTo(111.1 * 117 / FULL_LAND_RADIUS, 0);
    expect(classic.camera.x / classic.camera.z).toBeCloseTo(62 / 70, 6);
    expect(d(homePose(0))).toBeCloseTo(30, 6);
    expect(d(homePose(5000))).toBeCloseTo(420, 6);
  });
});
