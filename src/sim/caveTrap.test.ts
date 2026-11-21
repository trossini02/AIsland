import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { bigWorld, fullWorld, type WorldConfig } from '../shared/config';
import { dist2, type Pos, type XY } from '../shared/geometry';
import { NavGrid } from './nav';
import { CELL } from './voxels';
import { REACH, World } from './world';
import { generateWorld } from './worldgen';
import { BIG } from './worldgen/bigLayout';
import { FULL } from './worldgen/layout';

interface Cave { mouth: XY; end: XY; width: number }

/** Every voxel column over the cave tunnel (the only place cave rock is made) whose highest solid block is cave rock. */
function caveRockColumns(w: World, cave: Cave): XY[] {
  const g = w.grid;
  const pad = cave.width;
  const [i0, j0] = g.cellOf(Math.min(cave.mouth.x, cave.end.x) - pad, Math.min(cave.mouth.y, cave.end.y) - pad, 0);
  const [i1, j1] = g.cellOf(Math.max(cave.mouth.x, cave.end.x) + pad, Math.max(cave.mouth.y, cave.end.y) + pad, 0);
  const out: XY[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const k = g.topSolid(i, j);
      if (k >= 0 && g.get(i, j, k) === B.CaveRock) out.push({ x: g.dims.x0 + (i + 0.5) * CELL, y: g.dims.y0 + (j + 0.5) * CELL });
    }
  }
  return out;
}

// The owner's 5-agent run, rebuilt from its seed (no saved files). Green was stuck at (-18.75,-52.25) for 26 island
// hours; Yellow walked in from (-19.75,-52.75).
const OWNERS_BIG: WorldConfig = { ...bigWorld(909146722), places: { market: true, onsen: true, port: true } };

const islands: [name: string, cfg: WorldConfig, cave: Cave][] = [
  ['Full seed 1', fullWorld(1), FULL.cave],
  ['Big 909146722', OWNERS_BIG, BIG.cave],
];

describe("the owner's Big island: nobody is trapped over the cave", () => {
  let w: World;
  let nav: NavGrid;
  beforeAll(() => {
    w = new World(OWNERS_BIG, generateWorld(OWNERS_BIG), 3600);
    nav = new NavGrid(w);
  }, 60_000);

  it("Green's spot on the cave rock has a way down", () => {
    const square = w.places.find((p) => p.name === 'square')!.center;
    for (const from of [{ x: -18.75, y: -52.25, h: 11.5 }, { x: -15.8, y: -52.3, h: 16.5 }]) {
      const p = nav.findPath(from, square)!;
      expect(p.reached, `from (${from.x}, ${from.y})`).toBe(true);
      expect(Math.abs(p.points[0].h - w.grid.floorBelow(from.x, from.y, 99))).toBeLessThanOrEqual(0.5);
    }
  });

  it("Yellow's walk from the slope starts where her feet are, not at the tunnel floor", () => {
    const yellow: Pos = { x: -19.75, y: -52.75, h: 9.75 };
    const p = nav.findPath(yellow, w.places.find((q) => q.name === 'cave')!.center)!;
    expect(p.points[0].h).toBeCloseTo(9.75, 1);
    expect(p.reached).toBe(true);
  });
});

describe.each(islands)('the walk map over the cave on %s', (_name, cfg, cave) => {
  let w: World;
  let nav: NavGrid;
  beforeAll(() => {
    w = new World(cfg, generateWorld(cfg), 3600);
    nav = new NavGrid(w);
  }, 60_000);

  it('is never below the rock the body stands on', () => {
    const cols = caveRockColumns(w, cave);
    expect(cols.length).toBeGreaterThan(50);
    for (const c of cols) expect(nav.heightAt(c.x, c.y)!, `(${c.x}, ${c.y})`).toBeGreaterThanOrEqual(w.grid.surfaceH(c.x, c.y) - 0.01);
  });

  it('every place is still reached from spawn 0', () => {
    expect(w.places.length).toBeGreaterThan(5);
    for (const place of w.places) {
      const p = nav.findPath(w.spawns[0], place.center)!;
      expect(dist2(p.points.at(-1)!, place.center), place.name).toBeLessThanOrEqual(Math.max(REACH, place.radius));
    }
  });
});
