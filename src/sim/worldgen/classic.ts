import { B } from '../../shared/blocks';
import type { GeneratedWorld, Item, ItemKind, Place, WorldObject } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { Rng, fbm2D, makeNoise2D } from '../rng';
import { CELL, GRID, VoxelGrid } from '../voxels';
import { addClassicVillage } from './houses';
import { stampFlowers, stampPalm } from './structures';

// The Classic island, in map metres. Most of the grid is sea.
const SHORE_R = 17;
const SHORE_WOBBLE = 0.5;        // ± shoreline noise
const BEACH_WIDTH = 3;
const GROUND_H = 1.0;
const BEACH_TOP_H = 0.75;        // beach height at the grass edge
const SEA_FLOOR_H = -2.5;        // reached SEA_SLOPE_M out from the shore
const SEA_SLOPE_M = 8;
const HILL = { c: { x: 5, y: -5 }, r: 6, peak: 4 };
const ROCK_H = 3;                // Rock from this height up
const SEED_SALT = 0x0c1a551c;

const BIG_ROCK: XY = { x: -5, y: 3 };
const PALMS: XY[] = [{ x: 2, y: 15 }, { x: -9, y: 13 }];
const BLOCKS: XY[] = [{ x: -2, y: -2 }, { x: 2, y: -3 }, { x: -3, y: -7 }, { x: 1, y: 2 }];
const STONES: XY[] = [{ x: 9, y: 3 }, { x: -9, y: -4 }, { x: -1, y: -10 }];
export const SPAWNS: XY[] = [{ x: 0, y: 6 }, { x: -1, y: 6 }, { x: 1, y: 6 }, { x: -2, y: 6 }, { x: 2, y: 6 }];

const SLAB = GRID.nx * GRID.ny;
const cellsTo = (h: number) => Math.round((h - GRID.h0) / CELL);
const smoothstep = (t: number) => {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return u * u * (3 - 2 * u);
};

/** Ground height at (x, y) in metres, and whether it is beach. Sea columns are below 0. */
function shape(shoreNoise: (x: number, y: number) => number) {
  return (x: number, y: number): { h: number; beach: boolean } => {
    const wobble = SHORE_WOBBLE * (fbm2D(shoreNoise, x * 0.12, y * 0.12, 3) * 2 - 1);
    const shoreDist = Math.hypot(x, y) - SHORE_R - wobble;
    if (shoreDist > 0) return { h: Math.min(SEA_FLOOR_H * Math.min(shoreDist / SEA_SLOPE_M, 1), -CELL), beach: true };
    if (shoreDist > -BEACH_WIDTH) return { h: BEACH_TOP_H * (-shoreDist / BEACH_WIDTH), beach: true };
    const rise = (HILL.peak - GROUND_H) * smoothstep(1 - Math.hypot(x - HILL.c.x, y - HILL.c.y) / HILL.r);
    return { h: GROUND_H + rise, beach: false };
  };
}

function terrain(seed: number): VoxelGrid {
  const at = shape(makeNoise2D(new Rng(seed).int(0, 0x7fffffff)));
  const grid = new VoxelGrid();
  const d = grid.data;
  for (let j = 0; j < GRID.ny; j++) {
    const y = GRID.y0 + (j + 0.5) * CELL;
    for (let i = 0; i < GRID.nx; i++) {
      const { h, beach } = at(GRID.x0 + (i + 0.5) * CELL, y);
      const n = cellsTo(h);
      const rocky = !beach && h >= ROCK_H;
      const top = h < 0 || beach ? B.Sand : rocky ? B.Rock : B.Grass;
      const sub = h < 0 || beach ? B.Sand : rocky ? B.Rock : B.Dirt;
      const base = i + GRID.nx * j;
      for (let k = 0; k < n; k++) d[base + k * SLAB] = k === n - 1 ? top : k >= n - 3 ? sub : B.Stone;
    }
  }
  return grid;
}

/**
 * The Classic island: a hill, a big rock, two palms and a few blocks and stones. Deterministic per seed. `v2` (world
 * version 2, Task 3.3): a small house for each of `v2.homes` agents round the meadow, added last (`addClassicVillage`).
 * Without it, the island is version 1's, byte for byte.
 */
export function generateClassic(seed: number, v2?: { homes: number }): GeneratedWorld {
  const grid = terrain(seed);
  const rng = new Rng(seed ^ SEED_SALT);
  const objects: WorldObject[] = [];
  const items: Item[] = [];
  const counts = new Map<string, number>();
  const nextId = (kind: string) => {
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    return `${kind}#${n}`;
  };

  for (const p of PALMS) objects.push({ id: nextId('palm'), ...stampPalm(grid, p, rng) });
  const addItems = (kind: ItemKind, spots: XY[]) => {
    for (const p of spots) {
      items.push({ id: nextId(kind), kind, pos: { x: p.x, y: p.y, h: grid.standH(p.x, p.y) }, vel: null, heldBy: null, owner: null, meta: {} });
    }
  };
  addItems('big_rock', [BIG_ROCK]);
  addItems('block', BLOCKS);
  addItems('stone', STONES);

  const flowerRng = new Rng(rng.int(0, 0x7fffffff));
  stampFlowers(grid, (x, y) => (Math.hypot(x - BIG_ROCK.x, y - BIG_ROCK.y) <= 1.25 ? 0 : 0.05), flowerRng);

  const spawns = SPAWNS.map((s) => ({ x: s.x, y: s.y, h: grid.standH(s.x, s.y) }));
  const gen: GeneratedWorld = { grid, objects, items, places: classicPlaces(), spawns, boundaryR: 58 };
  if (v2) addClassicVillage(gen, v2.homes);
  return gen;
}

/** Every named place on the Classic island, as fresh objects (the same for every seed). */
export function classicPlaces(): Place[] {
  const place = (name: string, aliases: string[], center: XY, radius: number, description: string): Place =>
    ({ name, aliases, center, radius, description });
  return [
    place('hill', ['hilltop', 'peak', 'top'], { ...HILL.c }, HILL.r, 'A grassy hill with a rocky top, about 4 m high.'),
    place('big rock', [], { ...BIG_ROCK }, 1.5, 'A huge rock on the grass.'),
    place('beach', [], { x: 0, y: 15.5 }, 4, 'A ring of sand around the island, with palm trees.'),
    place('meadow', ['centre', 'center'], { x: 0, y: 0 }, 5, 'The open grass in the middle of the island.'),
  ];
}
