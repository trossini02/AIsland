import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { B, isSolid } from '../../shared/blocks';
import { dist2, type XY } from '../../shared/geometry';
import { CELL, GRID, VoxelGrid } from '../voxels';
import { FULL } from './layout';
import { generateTerrain } from './terrain';

const STD = new VoxelGrid();

/** Block at the top of the column at (x, y), liquids included. */
function top(g: VoxelGrid, x: number, y: number): number {
  const [i, j] = STD.cellOf(x, y, 0);
  return g.get(i, j, g.topAny(i, j));
}

/** Top face of the solid run that starts at the bottom of the column: a tunnel's floor. */
function floorH(g: VoxelGrid, x: number, y: number): number {
  const [i, j] = STD.cellOf(x, y, 0);
  let k = 0;
  while (isSolid(g.get(i, j, k))) k++;
  return GRID.h0 + k * CELL;
}

/** Points every `step` metres along a polyline, starting at its first point. */
function alongPolyline(pts: readonly XY[], step: number): XY[] {
  const out: XY[] = [];
  let offset = 0;
  for (let s = 0; s + 1 < pts.length; s++) {
    const [a, b] = [pts[s], pts[s + 1]];
    const len = dist2(a, b);
    let d = offset;
    for (; d <= len; d += step) out.push({ x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len });
    offset = d - len;
  }
  return out;
}

const onTrackRing = (p: XY) => Math.abs(dist2(p, FULL.track.c) - FULL.track.r);

let g: VoxelGrid;
let elapsedMs = 0;
/**
 * This process's own CPU time, in ms (H1: load flakes, as in big.test.ts). The speed check times the work by it, not by the
 * wall clock, which other programs (a second test run, a build) stretch.
 */
const cpuMs = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

beforeAll(() => {
  const t0 = cpuMs();
  g = generateTerrain(1);
  elapsedMs = cpuMs() - t0;
});

describe('generateTerrain (full island)', () => {
  it('has grass inland, sand beaches and sea beyond the shore', () => {
    expect(top(g, 0, 0)).toBe(B.Grass);
    expect(g.surfaceH(0, 0)).toBeGreaterThan(0.5);
    expect(top(g, 0, -47)).toBe(B.Sand);
    expect(g.surfaceH(0, -51)).toBeLessThan(0);
    expect(top(g, 0, 45)).toBe(B.Sand);
    expect(top(g, 0, 51)).toBe(B.Sand);
    expect(g.surfaceH(0, 54)).toBeLessThan(0);
  });

  it('has no water voxels in the sea', () => {
    for (let a = 0; a < 360; a += 10) {
      const p = { x: FULL.shore.c.x + Math.sin((a * Math.PI) / 180) * 54, y: FULL.shore.c.y - Math.cos((a * Math.PI) / 180) * 54 };
      expect(top(g, p.x, p.y)).toBe(B.Sand);
      expect(g.surfaceH(p.x, p.y)).toBeLessThan(0);
    }
  });

  it('keeps the running track intact with nothing above it', () => {
    for (let a = 0; a < 360; a += 5) {
      for (const r of [35.5, 36, 36.5]) {
        const p = { x: Math.sin((a * Math.PI) / 180) * r, y: -3 - Math.cos((a * Math.PI) / 180) * r };
        expect([B.Track, B.TrackLine, B.Planks]).toContain(top(g, p.x, p.y));
        expect(g.surfaceH(p.x, p.y)).toBeLessThan(1.3);
      }
    }
  });

  it('paints a lane line round the track centreline', () => {
    let bearingsWithLine = 0;
    for (let a = 0; a < 360; a++) {
      const line = [35.875, 36, 36.125].some((r) => {
        const p = { x: Math.sin((a * Math.PI) / 180) * r, y: -3 - Math.cos((a * Math.PI) / 180) * r };
        return top(g, p.x, p.y) === B.TrackLine;
      });
      if (line) bearingsWithLine++;
    }
    expect(bearingsWithLine).toBeGreaterThan(0.9 * 360);
  });

  it('keeps track blocks where the south-beach path crosses the track (Ruling A)', () => {
    const crossing = alongPolyline(FULL.paths[0], 0.1).filter((p) => onTrackRing(p) <= 0.6);
    expect(crossing.length).toBeGreaterThan(5);
    for (const p of crossing) expect([B.Track, B.TrackLine]).toContain(top(g, p.x, p.y));
  });

  it('raises the mountain to a flat snowy 3x3 m lookout, clear of the track', () => {
    expect(g.surfaceH(3, -18)).toBeGreaterThanOrEqual(14);
    expect(top(g, 3, -18)).toBe(B.Snow);
    expect(g.surfaceH(3, -18 + 15)).toBeLessThan(1.6);
    const summit = g.surfaceH(3, -18);
    for (let dx = -1.375; dx <= 1.375; dx += CELL) {
      for (let dy = -1.375; dy <= 1.375; dy += CELL) {
        expect(g.surfaceH(3 + dx, -18 + dy)).toBe(summit);
        expect(top(g, 3 + dx, -18 + dy)).toBe(B.Snow);
      }
    }
  });

  it('starts the gravel mountain trail at trailStart (Ruling C)', () => {
    expect(top(g, FULL.mountain.trailStart.x, FULL.mountain.trailStart.y)).toBe(B.Gravel);
  });

  it('fills the pond, the spring and the stream with water', () => {
    expect(top(g, -7, 3)).toBe(B.Water);
    expect(top(g, -2, -9)).toBe(B.Water);
    // the pond: surface 0.25 m below the 1.0 m ground, 0.75 m deep
    const [pi, pj] = STD.cellOf(-7, 3, 0);
    const surface = g.topAny(pi, pj);
    expect(GRID.h0 + (surface + 1) * CELL).toBe(0.75);
    for (let k = surface - 2; k <= surface; k++) expect(g.get(pi, pj, k)).toBe(B.Water);
    expect(isSolid(g.get(pi, pj, surface - 3))).toBe(true);
    // every 1 m along the stream, skipping 1 m around the bridge and the mouth that lies in the sea
    let checked = 0;
    for (const p of alongPolyline(FULL.stream, 1)) {
      if (dist2(p, FULL.bridge) <= 1) continue;
      if (dist2(p, FULL.shore.c) > FULL.shore.r - 1) continue;
      expect(top(g, p.x, p.y), `stream at (${p.x.toFixed(2)}, ${p.y.toFixed(2)})`).toBe(B.Water);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('bridges the stream with planks at ground level over lowered water', () => {
    const [bi, bj] = STD.cellOf(FULL.bridge.x, FULL.bridge.y, 0);
    const deck = g.topSolid(bi, bj);
    expect(g.get(bi, bj, deck)).toBe(B.Planks);
    expect(GRID.h0 + (deck + 1) * CELL).toBe(1);
    expect(g.get(bi, bj, deck - 1)).toBe(B.Air);
    expect(g.get(bi, bj, deck - 2)).toBe(B.Water);
  });

  it('cuts a cave tunnel with its floor at ground level and rock above (Ruling B)', () => {
    const caveFloor = floorH(g, -5, -19);
    const [ci, cj, ck] = STD.cellOf(-5, -19, caveFloor + 1.0);
    expect(g.get(ci, cj, ck)).toBe(B.Air);
    expect(g.topSolid(ci, cj)).toBeGreaterThan(ck + 8);
    expect(Math.abs(caveFloor - g.surfaceH(-11, -19))).toBeLessThanOrEqual(0.5);
  });

  it('lays dirt paths', () => {
    expect(top(g, 18, -4)).toBe(B.Path);
  });

  it('is deterministic per seed', () => {
    const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a.buffer).equals(Buffer.from(b.buffer));
    expect(same(generateTerrain(1).data, g.data)).toBe(true);
    expect(same(generateTerrain(2).data, g.data)).toBe(false);
  });

  it('generates in under 3000 ms', () => {
    expect(elapsedMs).toBeLessThan(3000);
  });

  it('builds the same island as before terrain took a layout and a grid (Ruling AS)', () => {
    // SHA-256 of generateTerrain(1).data, taken before the refactor in Task 4.1.
    expect(createHash('sha256').update(g.data).digest('hex'))
      .toBe('1ccb5e44e805a36fb2a56fe9c64ace13dfa8a3cf9e04e56d986920768c92f5f5');
  });
});
