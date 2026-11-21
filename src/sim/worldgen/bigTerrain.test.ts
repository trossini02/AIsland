import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { dist2, type XY } from '../../shared/geometry';
import { CELL, GRID_BIG, type VoxelGrid } from '../voxels';
import { BIG } from './bigLayout';
import { generateBigTerrain } from './bigTerrain';
import type { Rect } from './terrain';

const TRACK: number[] = [B.Track, B.TrackLine];

/** Block at the top of the column at (x, y), liquids included: nothing at all sits above it. */
function top(g: VoxelGrid, x: number, y: number): number {
  const [i, j] = g.cellOf(x, y, 0);
  return g.get(i, j, g.topAny(i, j));
}

/** The point r m from the track's centre at compass bearing deg: 0 = north (−y), 90 = east (+x), 180 = south (+y). */
function atBearing(deg: number, r: number): XY {
  const a = (deg * Math.PI) / 180;
  return { x: BIG.track.c.x + Math.sin(a) * r, y: BIG.track.c.y - Math.cos(a) * r };
}

/** Points about `step` m apart along a polyline, from its first point. */
function along(pts: readonly XY[], step: number): XY[] {
  const out: XY[] = [];
  for (let s = 0; s + 1 < pts.length; s++) {
    const [a, b] = [pts[s], pts[s + 1]];
    const n = Math.ceil(dist2(a, b) / step);
    for (let t = 0; t < n; t++) out.push({ x: a.x + ((b.x - a.x) * t) / n, y: a.y + ((b.y - a.y) * t) / n });
  }
  return out;
}

/** A 1 m lattice over a rectangle, edges included. */
function lattice(r: Rect): XY[] {
  const out: XY[] = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) out.push({ x, y });
  return out;
}

const ringOff = (p: XY) => Math.abs(dist2(p, BIG.track.c) - BIG.track.r);

let g: VoxelGrid;
let elapsedMs = 0;
/**
 * This process's own CPU time, in ms (H1: load flakes, as in big.test.ts). The speed check times the work by it, not by the
 * wall clock, which other programs (a second test run, a build) stretch.
 */
const cpuMs = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

beforeAll(() => {
  const t0 = cpuMs();
  g = generateBigTerrain(1);
  elapsedMs = cpuMs() - t0;
}, 60_000);

describe('generateBigTerrain', () => {
  it('builds on the Big grid', () => {
    expect(g.dims).toEqual(GRID_BIG);
  });

  it('has grass in the middle, a narrow north beach and a wide south beach, then sea', () => {
    expect(top(g, 0, 0)).toBe(B.Grass);
    for (const y of [-95, 100]) {
      expect(top(g, 0, y)).toBe(B.Sand);
      expect(g.surfaceH(0, y)).toBeGreaterThanOrEqual(0);
    }
    for (const y of [-99, 108]) {                    // the sea has a sand floor and no water voxels
      expect(top(g, 0, y)).toBe(B.Sand);
      expect(g.surfaceH(0, y)).toBeLessThan(0);
    }
  });

  it('lays the track as an open arc from east to south, flat with nothing on it (Ruling R)', () => {
    for (let deg = 90; deg <= 180; deg += 3) {
      for (const r of [79.5, 80, 80.5]) {
        const p = atBearing(deg, r);
        expect(TRACK, `bearing ${deg}, r ${r}`).toContain(top(g, p.x, p.y));
        expect(g.surfaceH(p.x, p.y)).toBeLessThan(1.3);
      }
    }
  });

  it('leaves the rest of the circle without track', () => {
    for (const deg of [0, 45, 200, 300]) {
      const p = atBearing(deg, 80);
      expect(TRACK, `bearing ${deg}`).not.toContain(top(g, p.x, p.y));
    }
  });

  it('keeps the track on top where the pier and port paths cross it at ground level (Ruling A)', () => {
    for (const path of [BIG.paths[5], BIG.paths[6]]) {
      const pts = along(path, 0.1);
      const crossing = pts.filter((p) => ringOff(p) <= 0.6);
      expect(crossing.length).toBeGreaterThan(5);
      for (const p of crossing) expect(TRACK).toContain(top(g, p.x, p.y));
      const beside = pts.filter((p) => ringOff(p) >= 1 && ringOff(p) <= 2.5);
      expect(beside.length).toBeGreaterThan(10);
      for (const p of beside) {
        expect(top(g, p.x, p.y)).toBe(B.Path);
        expect(g.surfaceH(p.x, p.y)).toBe(1);
      }
    }
  });

  it('raises the mountain to a flat snowy 3x3 m lookout, reached by a gravel trail (Ruling C)', () => {
    const { c, trailStart } = BIG.mountain;
    expect(g.surfaceH(c.x, c.y)).toBeGreaterThanOrEqual(25);
    expect(top(g, c.x, c.y)).toBe(B.Snow);
    const summit = g.surfaceH(c.x, c.y);
    for (let dx = -1.375; dx <= 1.375; dx += CELL) {
      for (let dy = -1.375; dy <= 1.375; dy += CELL) {
        expect(g.surfaceH(c.x + dx, c.y + dy)).toBe(summit);
        expect(top(g, c.x + dx, c.y + dy)).toBe(B.Snow);
      }
    }
    expect(top(g, trailStart.x, trailStart.y)).toBe(B.Gravel);
  });

  it('tops the mountain with Rock from 14 m and Snow from 21 m', () => {
    const { c, baseR } = BIG.mountain;
    let rock = 0;
    let snow = 0;
    for (let x = c.x - baseR; x <= c.x + baseR; x++) {
      for (let y = c.y - baseR; y <= c.y + baseR; y++) {
        const b = top(g, x, y);
        if (b === B.Gravel || b === B.CaveRock) continue;   // the trail and the cave roof
        const h = g.surfaceH(x, y);                         // within 0.125 m of the unrounded height
        if (h >= 21.25) {
          expect(b, `(${x}, ${y}) at ${h} m`).toBe(B.Snow);
          snow++;
        } else if (h >= 14.25 && h <= 20.75) {
          expect(b, `(${x}, ${y}) at ${h} m`).toBe(B.Rock);
          rock++;
        }
      }
    }
    expect(rock).toBeGreaterThan(100);
    expect(snow).toBeGreaterThan(20);
  });

  it('cuts the cave tunnel into the mountain (Ruling B), whose rock is stood on (Ruling LA)', () => {
    const floor = g.floorBelow(-20, -52, 1.6);                   // the tunnel floor
    const [i, j, k] = g.cellOf(-20, -52, floor + 1.0);
    expect(g.get(i, j, k)).toBe(B.Air);
    expect(g.surfaceH(-20, -52)).toBeGreaterThan(5);
    expect(g.standH(-20, -52)).toBe(g.surfaceH(-20, -52));
  });

  it('fills the lake and the spring with water', () => {
    expect(top(g, BIG.lake.c.x, BIG.lake.c.y)).toBe(B.Water);
    expect(top(g, BIG.spring.x, BIG.spring.y)).toBe(B.Water);
  });

  it('runs the stream to the sea without crossing the track', () => {
    // Water every 1 m means no 1.5 m-wide track (or bridge) lies across it.
    let checked = 0;
    for (const p of along(BIG.stream, 1)) {
      if (dist2(p, BIG.shore.c) > BIG.shore.r - 1) continue;
      expect(top(g, p.x, p.y), `stream at (${p.x.toFixed(2)}, ${p.y.toFixed(2)})`).toBe(B.Water);
      checked++;
    }
    expect(checked).toBeGreaterThan(120);
    const mouth = BIG.stream[BIG.stream.length - 1];
    expect(g.surfaceH(mouth.x, mouth.y)).toBeLessThan(0);
  });

  it('flattens the village to 1.0 m', () => {
    const village: Record<string, Rect> = {
      square: BIG.square, townHall: BIG.townHall, police: BIG.police, library: BIG.library,
      shop: BIG.shop, farm: BIG.farm, ...Object.fromEntries(BIG.homes.map((h, k) => [`home ${k}`, h])),
    };
    for (const [name, r] of Object.entries(village)) {
      for (const p of lattice(r)) {
        const h = g.standH(p.x, p.y);
        expect(h, `${name} at (${p.x}, ${p.y})`).toBeGreaterThanOrEqual(0.9);
        expect(h, `${name} at (${p.x}, ${p.y})`).toBeLessThanOrEqual(1.1);
      }
    }
  });

  it('is deterministic per seed', { timeout: 60_000 }, () => {
    const same = (a: Uint8Array, b: Uint8Array) =>
      Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
    expect(same(generateBigTerrain(1).data, g.data)).toBe(true);
    expect(same(generateBigTerrain(2).data, g.data)).toBe(false);
  });

  it('generates in under 6000 ms', () => {
    expect(elapsedMs).toBeLessThan(6000);
  });
});
