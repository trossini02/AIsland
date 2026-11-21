import { describe, expect, it } from 'vitest';
import { B, BLOCKS } from '../../../shared/blocks';
import { fullWorld } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import { CELL, VoxelGrid, type GridDims } from '../../../sim/voxels';
import { generateWorld } from '../../../sim/worldgen';
import { stampBuilding } from '../../../sim/worldgen/structures';
import { buildingsOf } from './buildings';
import { AO_LEVELS, CHUNK, COURSE, airRows, meshChunk, type MeshData } from './mesher';
import { zoneOf } from './roofCut';

const DIMS: GridDims = { nx: 64, ny: 32, nh: 8, x0: 0, y0: 0, h0: 0 };
const grid = (): VoxelGrid => new VoxelGrid(DIMS);
const verts = (m: MeshData): number => m.positions.length / 3;

/** Inverse of the sRGB transfer curve, so face shading can be checked as the brief states it. */
const toSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** The sRGB colour of the first vertex whose normal equals n. */
function colourFacing(m: MeshData, n: [number, number, number]): number[] {
  for (let v = 0; v < verts(m); v++) {
    if (m.normals[v * 3] === n[0] && m.normals[v * 3 + 1] === n[1] && m.normals[v * 3 + 2] === n[2]) {
      return [0, 1, 2].map((c) => toSrgb(m.colors[v * 3 + c]));
    }
  }
  throw new Error(`no face with normal ${n.join(',')}`);
}

/** FNV-1a over the bytes of the arrays: a pin of a mesh exactly as it was meshed before a change. */
function fnv(m: MeshData): string {
  let h = 0x811c9dc5;
  for (const a of [m.positions, m.normals, m.colors, m.indices]) {
    const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
  }
  return (h >>> 0).toString(16);
}

describe('meshChunk', () => {
  it('uses 32-cell chunks', () => {
    expect(CHUNK).toBe(32);
  });

  it('one Stone in an empty grid gives 24 vertices and 36 indices', () => {
    const g = grid();
    g.set(5, 5, 3, B.Stone);
    const { opaque, water } = meshChunk(g, 0, 0);
    expect(verts(opaque)).toBe(24);
    expect(opaque.indices.length).toBe(36);
    expect(verts(water)).toBe(0);
    expect(water.indices.length).toBe(0);
  });

  it('places the cube at its cell in three.js axes (sim x, h, y)', () => {
    const g = grid();
    g.set(5, 6, 3, B.Stone);
    const p = meshChunk(g, 0, 0).opaque.positions;
    const axis = (a: number) => Array.from({ length: p.length / 3 }, (_, v) => p[v * 3 + a]);
    expect(Math.min(...axis(0))).toBeCloseTo(5 * CELL);
    expect(Math.max(...axis(0))).toBeCloseTo(6 * CELL);
    expect(Math.min(...axis(1))).toBeCloseTo(3 * CELL);
    expect(Math.min(...axis(2))).toBeCloseTo(6 * CELL);
  });

  it('two adjacent Stones give 10 faces (40 vertices)', () => {
    const g = grid();
    g.set(5, 5, 3, B.Stone);
    g.set(6, 5, 3, B.Stone);
    const { opaque } = meshChunk(g, 0, 0);
    expect(verts(opaque)).toBe(40);
    expect(opaque.indices.length).toBe(60);
  });

  it('Water next to Stone gives a water mesh without the shared face', () => {
    const g = grid();
    g.set(5, 5, 3, B.Water);
    g.set(6, 5, 3, B.Stone);
    const { opaque, water } = meshChunk(g, 0, 0);
    expect(verts(water)).toBe(20);
    expect(water.indices.length).toBe(30);
    for (let v = 0; v < verts(water); v++) expect(water.normals[v * 3]).not.toBe(1);
    expect(verts(opaque)).toBe(24);               // the stone still shows its face to the water
  });

  it('Water faces show only against Air', () => {
    const g = grid();
    g.set(5, 5, 3, B.Water);
    g.set(6, 5, 3, B.Water);
    expect(verts(meshChunk(g, 0, 0).water)).toBe(40);
  });

  it('a stone on a chunk border culls against the neighbouring chunk\'s block', () => {
    const g = grid();
    g.set(CHUNK - 1, 5, 3, B.Stone);
    g.set(CHUNK, 5, 3, B.Stone);
    expect(verts(meshChunk(g, 0, 0).opaque)).toBe(20);
    expect(verts(meshChunk(g, 1, 0).opaque)).toBe(20);
  });

  it('a stone on a chunk border culls against the block in the next chunk south (y direction)', () => {
    const g = new VoxelGrid({ ...DIMS, ny: 64 });
    g.set(5, CHUNK - 1, 3, B.Stone);
    g.set(5, CHUNK, 3, B.Stone);
    expect(verts(meshChunk(g, 0, 0).opaque)).toBe(20);
    expect(verts(meshChunk(g, 0, 1).opaque)).toBe(20);
    for (const [cy, nz] of [[0, 1], [1, -1]]) {
      const n = meshChunk(g, 0, cy).opaque.normals;
      for (let v = 0; v < n.length / 3; v++) expect(n[v * 3 + 2]).not.toBe(nz);
    }
  });

  it('never draws the underside of the grid floor', () => {
    const g = grid();
    g.set(5, 5, 0, B.Stone);
    expect(verts(meshChunk(g, 0, 0).opaque)).toBe(20);
  });

  it('colors, normals and positions have the same length', () => {
    const g = grid();
    g.set(5, 5, 3, B.Grass);
    g.set(7, 5, 3, B.Water);
    g.set(9, 5, 3, B.FlowerRed);
    const { opaque, water } = meshChunk(g, 0, 0);
    for (const m of [opaque, water]) {
      expect(m.colors.length).toBe(m.positions.length);
      expect(m.normals.length).toBe(m.positions.length);
      expect(Math.max(...m.indices)).toBeLessThan(verts(m));
    }
  });

  it('shades faces: top 1.0, x sides 0.8, z sides 0.7, bottom 0.5, with a tint within ±6% (Task 8.0e: was ±4%)', () => {
    const g = grid();
    g.set(5, 5, 3, B.Snow);
    const { opaque } = meshChunk(g, 0, 0);
    const top = colourFacing(opaque, [0, 1, 0]);
    const ratio = (n: [number, number, number]) => colourFacing(opaque, n)[0] / top[0];
    expect(ratio([1, 0, 0])).toBeCloseTo(0.8, 3);
    expect(ratio([-1, 0, 0])).toBeCloseTo(0.8, 3);
    expect(ratio([0, 0, 1])).toBeCloseTo(0.7, 3);
    expect(ratio([0, 0, -1])).toBeCloseTo(0.7, 3);
    expect(ratio([0, -1, 0])).toBeCloseTo(0.5, 3);
    const base = 0xf2 / 255;                      // Snow's red channel
    expect(Math.abs(top[0] / base - 1)).toBeLessThanOrEqual(0.06 + 1e-6);
  });

  it('is deterministic and tints neighbouring cells differently', () => {
    const g = grid();
    for (let i = 0; i < 8; i++) g.set(i, 5, 3, B.Sand);
    const a = meshChunk(g, 0, 0).opaque;
    expect(Array.from(meshChunk(g, 0, 0).opaque.colors)).toEqual(Array.from(a.colors));
    const tops = new Set<number>();
    for (let v = 0; v < verts(a); v++) if (a.normals[v * 3 + 1] === 1) tops.add(a.colors[v * 3]);
    expect(tops.size).toBeGreaterThan(1);
  });

  it('draws a flower as a small plant inside its cell', () => {
    const g = grid();
    g.set(5, 5, 2, B.Grass);
    g.set(5, 5, 3, B.FlowerYellow);
    const { opaque } = meshChunk(g, 0, 0);
    expect(verts(opaque)).toBeGreaterThan(24);    // the grass cube keeps its top face under the flower
    const p = opaque.positions;
    for (let v = 0; v < verts(opaque); v++) {
      expect(p[v * 3 + 1]).toBeLessThanOrEqual(4 * CELL + 1e-6);
    }
  });

  it('returns empty meshes for an all-air chunk', () => {
    const { opaque, water } = meshChunk(grid(), 1, 0);
    expect(opaque.positions.length + opaque.indices.length + water.positions.length).toBe(0);
  });
});

/** HSL lightness of an sRGB colour (channels 0–1). */
const lightness = (c: number[]): number => (Math.max(...c) + Math.min(...c)) / 2;

describe('ambient occlusion per face corner (Task 8.0e)', () => {
  /** A stone floor at level 1 with two walls on it, along the north (j = 2) and the west (i = 2) edges: an inside corner. */
  function corner(): MeshData {
    const g = grid();
    for (let i = 2; i < 10; i++) for (let j = 2; j < 10; j++) g.set(i, j, 1, B.Stone);
    for (let i = 2; i < 10; i++) g.set(i, 2, 2, B.Stone);
    for (let j = 2; j < 10; j++) g.set(2, j, 2, B.Stone);
    return meshChunk(g, 0, 0).opaque;
  }

  /** The four vertices of the floor cell (3, 3)'s top face, by grid corner "i,j", as sRGB colours. */
  function cornerFace(m: MeshData): { colour: Map<string, number[]>; quad: number } {
    const at = (v: number, a: number) => Math.round(m.positions[v * 3 + a] / CELL);
    for (let v = 0; v < verts(m); v += 4) {
      if (m.normals[v * 3 + 1] !== 1 || at(v, 1) !== 2) continue;
      const keys = [0, 1, 2, 3].map((q) => `${at(v + q, 0)},${at(v + q, 2)}`);
      if (!keys.includes('3,3') || !keys.includes('4,4')) continue;
      const colour = new Map(keys.map((k, q) => [k, [0, 1, 2].map((c) => toSrgb(m.colors[(v + q) * 3 + c]))]));
      return { colour, quad: v / 4 };
    }
    throw new Error('no top face for the floor cell (3, 3)');
  }

  it('has four levels from dark to full light, never black', () => {
    expect(AO_LEVELS).toHaveLength(4);
    expect(AO_LEVELS[3]).toBe(1);
    for (let n = 0; n < 3; n++) expect(AO_LEVELS[n]).toBeLessThan(AO_LEVELS[n + 1]);
    expect(AO_LEVELS[0]).toBeGreaterThanOrEqual(0.55);
  });

  it('shades an inside corner: both walls level 0, one wall and the corner block level 1, the open corner full light', () => {
    const { colour } = cornerFace(corner());
    const open = lightness(colour.get('4,4')!);
    expect(lightness(colour.get('3,3')!) / open).toBeCloseTo(AO_LEVELS[0], 3);
    expect(lightness(colour.get('4,3')!) / open).toBeCloseTo(AO_LEVELS[1], 3);
    expect(lightness(colour.get('3,4')!) / open).toBeCloseTo(AO_LEVELS[1], 3);
  });

  it('leaves a lone block at full light on every corner', () => {
    const g = grid();
    g.set(5, 5, 3, B.Snow);
    const m = meshChunk(g, 0, 0).opaque;
    for (let v = 0; v < verts(m); v += 4) {
      const first = [0, 1, 2].map((c) => m.colors[v * 3 + c]);
      for (let q = 1; q < 4; q++) expect([0, 1, 2].map((c) => m.colors[(v + q) * 3 + c])).toEqual(first);
    }
  });

  it('splits each quad along its brighter diagonal, so a dark corner shades evenly', () => {
    const m = corner();
    const { quad } = cornerFace(m);
    const tri = Array.from(m.indices.slice(quad * 6, quad * 6 + 6));
    const key = (v: number) => `${Math.round(m.positions[v * 3] / CELL)},${Math.round(m.positions[v * 3 + 2] / CELL)}`;
    const first = new Set(tri.slice(0, 3).map(key));
    const shared = tri.slice(3).map(key).filter((k) => first.has(k)).sort();
    expect(shared).toEqual(['3,3', '4,4']);                    // levels 0 + 3 against 1 + 1 for the other diagonal
  });

  it('keeps the vertex and index counts: occlusion only shades', () => {
    const g = grid();
    g.set(5, 5, 3, B.Stone);
    g.set(6, 5, 3, B.Stone);
    g.set(5, 6, 4, B.Stone);
    const { opaque } = meshChunk(g, 0, 0);
    expect(verts(opaque)).toBe(16 * 4);
    expect(opaque.indices.length).toBe(16 * 6);
  });
});

describe('per-block colour variation (Task 8.0e)', () => {
  it('stays within ±6% lightness of the block, is the same every time, and varies from cell to cell', () => {
    for (const b of [B.Grass, B.Sand, B.Stone, B.Planks, B.Leaves, B.Roof, B.Snow, B.Track]) {
      const g = grid();
      for (let i = 0; i < 32; i++) for (let j = 0; j < 32; j++) g.set(i, j, 2, b);
      const m = meshChunk(g, 0, 0).opaque;
      expect(Array.from(meshChunk(g, 0, 0).opaque.colors)).toEqual(Array.from(m.colors));
      const hex = BLOCKS[b].color;
      const base = lightness([(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((c) => c / 255));
      const tops = new Set<number>();
      for (let v = 0; v < verts(m); v++) {
        if (m.normals[v * 3 + 1] !== 1) continue;
        const l = lightness([0, 1, 2].map((c) => toSrgb(m.colors[v * 3 + c])));
        expect(Math.abs(l / base - 1), BLOCKS[b].name).toBeLessThanOrEqual(0.06 + 1e-4);
        tops.add(Math.round(l * 1e4));
      }
      expect(tops.size, BLOCKS[b].name).toBeGreaterThanOrEqual(4);
    }
  });
});

describe('Task 8.0e fix round 1', () => {
  it("a flower's head spans most of its cell, so a meadow reads from afar", () => {
    const g = grid();
    g.set(5, 5, 2, B.Grass);
    g.set(5, 5, 3, B.FlowerRed);
    const { opaque } = meshChunk(g, 0, 0);
    const xs: number[] = [];
    for (let v = 0; v < verts(opaque); v++) if (opaque.positions[v * 3 + 1] > 3 * CELL + 0.4 * CELL) xs.push(opaque.positions[v * 3]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(0.6 * CELL);
  });

  it('meshes every block of a grid whose width is not a multiple of four (no row is skipped as air by mistake)', () => {
    const narrow: GridDims = { ...DIMS, nx: 64 }, odd: GridDims = { ...DIMS, nx: 66 };
    const counts = [narrow, odd].map((dims) => {
      const g = new VoxelGrid(dims);
      for (let j = 0; j < dims.ny; j++) { g.set(30, j, 3, B.Stone); g.set(31, j, 5, B.Stone); }
      return verts(meshChunk(g, 0, 0).opaque);
    });
    expect(counts[1]).toBe(counts[0]);
    expect(airRows(new Uint8Array(66 * 8), 32, 66)).toBeNull();
    expect(airRows(new Uint8Array(64 * 8), 32, 64)).not.toBeNull();
  });
});

describe('roof meshes (Task 5.8): a roof can fade while its walls stay', () => {
  const quads = (m: MeshData): number => m.indices.length / 6;
  const heights = (m: MeshData): number[] => Array.from({ length: verts(m) }, (_, v) => m.positions[v * 3 + 1]);
  /** The quads facing up with every corner at height `y`, each as its four corners' colours. */
  function upFacesAt(m: MeshData, y: number): { x: number; z: number; colours: string[] }[] {
    const out: { x: number; z: number; colours: string[] }[] = [];
    for (let v = 0; v < verts(m); v += 4) {
      const corners = [0, 1, 2, 3].map((q) => v + q);
      if (!corners.every((c) => m.normals[c * 3 + 1] === 1 && Math.abs(m.positions[c * 3 + 1] - y) < 1e-6)) continue;
      out.push({
        x: Math.min(...corners.map((c) => m.positions[c * 3])), z: Math.min(...corners.map((c) => m.positions[c * 3 + 2])),
        colours: corners.map((c) => [0, 1, 2].map((n) => m.colors[c * 3 + n].toFixed(6)).join(',')),
      });
    }
    return out;
  }

  /** A 4 m house (16 cells a side) on flat stone 1 m deep, its door south: walls to 3.75 m, its roof from there. */
  const HOUSE: GridDims = { nx: 32, ny: 32, nh: 32, x0: 0, y0: 0, h0: 0 };
  function house() {
    const g = new VoxelGrid(HOUSE);
    for (let k = 0; k < 4; k++) for (let j = 0; j < HOUSE.ny; j++) for (let i = 0; i < HOUSE.nx; i++) g.set(i, j, k, B.Stone);
    const rect = { x0: 2, x1: 6, y0: 2, y1: 6 };
    const b = stampBuilding(g, { rect, door: { side: 'south', at: 4 }, windows: [{ side: 'north', from: 1.5 }] });
    const door: WorldObject = {
      id: 'door#1', kind: 'door', name: 'door', pos: { x: 4, y: 5.875, h: b.floorH }, radius: 0.5, state: { open: false, side: 'south', area: rect },
    };
    return { g, zone: zoneOf(buildingsOf([door]), HOUSE), wallTop: b.floorH + 2.75 };
  }

  it('a chunk meshed without zoneOf meshes exactly as before', () => {
    // World version 2's island, as pinned (version 3 has grass where the track ran, so its flowers lie elsewhere: Task TR).
    const g = generateWorld({ ...fullWorld(1), worldgenVersion: 2 }).grid;
    // The Full island's village and cabin, pinned on the code before Task 5.8. Re-pinned in Task 5.10: the plank courses
    // and the roofs' tile rows change their colours (chunk 9,7 holds neither, and keeps its pin). Re-pinned in Task 5.12:
    // the plank courses 10% darker instead of 6%.
    for (const [cx, cy, pin] of [[8, 8, 'b4eaa7a9'], [9, 8, '6fd3b33e'], [8, 9, 'e3860427'], [9, 7, '76dc575c']] as const) {
      const m = meshChunk(g, cx, cy);
      expect(fnv(m.opaque), `chunk ${cx},${cy}`).toBe(pin);
      expect(m.water.indices.length).toBe(0);
      expect(m.roof.indices.length).toBe(0);
      expect(m.roof.zone.length).toBe(0);
      expect(fnv(meshChunk(g, cx, cy, { zoneOf: () => -1 }).opaque), `chunk ${cx},${cy}, no zone anywhere`).toBe(pin);
    }
  });

  it('the zoned loop meshes every cell outside a zone exactly as the plain loop does (Task 5.8 fix round 1)', () => {
    const world = generateWorld(fullWorld(1)).grid;
    const { x0, y0 } = world.dims;
    // The village and the cabin, and the pond with the stream and the trees round it (water and plants too).
    const pond = [Math.floor((-4.45 - x0) / CELL / CHUNK), Math.floor((-1.25 - y0) / CELL / CHUNK)] as const;
    for (const [cx, cy] of [[8, 8], [9, 8], pond] as const) {
      // A zone over one column of the ring, emptied from layer 1 up: every layer of the chunk goes through the zoned
      // loop, and the zone holds nothing, so the mesh must be the plain one, byte for byte.
      const g = new VoxelGrid(world.dims);
      g.data.set(world.data);
      const [ci, cj] = [cx * CHUNK - 1, cy * CHUNK];
      for (let k = 1; k < g.dims.nh; k++) g.set(ci, cj, k, B.Air);
      const zoneOf = (i: number, j: number, k: number): number => (i === ci && j === cj && k >= 1 ? 0 : -1);
      const plain = meshChunk(g, cx, cy);
      const zoned = meshChunk(g, cx, cy, { zoneOf });
      expect(fnv(zoned.opaque), `chunk ${cx},${cy} opaque`).toBe(fnv(plain.opaque));
      expect(fnv(zoned.water), `chunk ${cx},${cy} water`).toBe(fnv(plain.water));
      expect(zoned.roof.indices.length).toBe(0);
      expect(quads(plain.opaque)).toBeGreaterThan(1000);
      if (cx === pond[0] && cy === pond[1]) expect(quads(plain.water), 'the pond chunk has water').toBeGreaterThan(0);
      // Task 5.9: hidden cells (the top block of a row of columns, and of a column of the ring) are air to both loops alike.
      const hidden = new Set<number>();
      for (let i = cx * CHUNK - 1; i < cx * CHUNK + 6; i++) {
        let k = g.dims.nh - 1;
        while (k > 0 && !BLOCKS[g.get(i, cj + 3, k)]?.solid) k--;
        hidden.add(g.index(i, cj + 3, k));
      }
      const plainHidden = meshChunk(g, cx, cy, { hidden });
      expect(fnv(plainHidden.opaque), `chunk ${cx},${cy}: the hidden cells change the mesh`).not.toBe(fnv(plain.opaque));
      expect(fnv(meshChunk(g, cx, cy, { zoneOf, hidden }).opaque), `chunk ${cx},${cy} hidden, zoned`).toBe(fnv(plainHidden.opaque));
    }
  });

  it("roof cells go to the roof mesh, walls stay, and the walls' tops are drawn", () => {
    const { g, zone, wallTop } = house();
    const plain = meshChunk(g, 0, 0);
    const cut = meshChunk(g, 0, 0, { zoneOf: zone });
    expect(Math.max(...heights(plain.opaque))).toBeGreaterThan(wallTop + 0.5);    // the roof, meshed with the rest
    expect(Math.max(...heights(cut.opaque))).toBeCloseTo(wallTop, 6);             // the walls, whole up to their top
    expect(Math.min(...heights(cut.roof))).toBeCloseTo(wallTop, 6);               // the roof, from there up
    expect(cut.roof.zone.length).toBe(verts(cut.roof));
    expect(new Set(cut.roof.zone)).toEqual(new Set([0]));
    // Each of the wall ring's 60 cells has its top drawn, at full light (with the roof gone nothing shades it).
    const tops = upFacesAt(cut.opaque, wallTop);
    expect(tops).toHaveLength(60);
    for (const t of tops) expect(new Set(t.colours).size, `wall top at ${t.x},${t.z}`).toBe(1);
    expect(upFacesAt(plain.opaque, wallTop)).toHaveLength(0);
    // Nothing lost, nothing doubled: every face is in one of the two meshes, and the tops are new.
    expect(quads(cut.opaque) + quads(cut.roof)).toBe(quads(plain.opaque) + 60);
    expect(quads(cut.water)).toBe(0);
  });

  it('an edit to a cut roof remeshes into the roof mesh', () => {
    const { g, zone, wallTop } = house();
    const before = meshChunk(g, 0, 0, { zoneOf: zone });
    // The roof block at the eaves' north-east corner, over the corner of the walls.
    const [i, j, k] = [23, 8, Math.round(wallTop / CELL)];
    expect(g.get(i, j, k)).toBe(B.Roof);
    expect(upFacesAt(before.roof, (k + 1) * CELL).some((f) => Math.abs(f.x - i * CELL) < 1e-6 && Math.abs(f.z - j * CELL) < 1e-6)).toBe(true);
    g.set(i, j, k, B.Air);
    const after = meshChunk(g, 0, 0, { zoneOf: zone });
    expect(quads(after.roof)).toBeLessThan(quads(before.roof));
    expect(upFacesAt(after.roof, (k + 1) * CELL).some((f) => Math.abs(f.x - i * CELL) < 1e-6 && Math.abs(f.z - j * CELL) < 1e-6)).toBe(false);
    expect(fnv(after.opaque)).toBe(fnv(before.opaque));                         // the walls' mesh doesn't change
    expect(after.roof.zone.length).toBe(verts(after.roof));
  });
});

describe('hidden cells (Task 5.9): a chest drawn as a mesh of its own hides its voxels', () => {
  /** How many quads of the mesh face up with every corner at height `y`. */
  const upAt = (m: MeshData, y: number): number => {
    let n = 0;
    for (let v = 0; v < verts(m); v += 4) {
      if ([0, 1, 2, 3].every((q) => m.normals[(v + q) * 3 + 1] === 1 && Math.abs(m.positions[(v + q) * 3 + 1] - y) < 1e-6)) n++;
    }
    return n;
  };
  const top = (m: MeshData): number => Math.max(...Array.from({ length: verts(m) }, (_, v) => m.positions[v * 3 + 1]));

  it('hidden cells are drawn as air, the floor under them shows, and they are drawn again when the chest goes', () => {
    const g = grid();
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) g.set(i, j, 0, B.Stone);
    // A chest on the floor: two columns of planks with a log on top.
    for (const i of [2, 3]) { g.set(i, 2, 1, B.Planks); g.set(i, 2, 2, B.Log); }
    const chest = [2, 3].flatMap((i) => [g.index(i, 2, 1), g.index(i, 2, 2)]);
    const data = g.data.slice();
    const shown = meshChunk(g, 0, 0);
    const hidden = meshChunk(g, 0, 0, { hidden: new Set(chest) });
    expect(top(shown.opaque)).toBeCloseTo(3 * CELL, 6);                 // the chest's lid
    expect(top(hidden.opaque)).toBeCloseTo(CELL, 6);                    // nothing over the floor
    expect(upAt(shown.opaque, CELL)).toBe(64 - 2);                      // the chest stands on two of the floor's tops
    expect(upAt(hidden.opaque, CELL)).toBe(64);                         // which show under a hidden chest
    expect(g.data).toEqual(data);                                       // the grid itself is untouched
    // The chest goes: meshed with nothing hidden, its cells are drawn exactly as before.
    expect(meshChunk(g, 0, 0).opaque).toEqual(shown.opaque);
  });

  it('a hidden cell across a chunk border shows the face of its neighbour in this chunk', () => {
    const g = grid();
    g.set(31, 5, 1, B.Stone);                                           // the last column of chunk 0
    g.set(32, 5, 1, B.Planks);                                          // the first of chunk 1: a chest's cell
    const faces = (hidden?: Set<number>) => meshChunk(g, 0, 0, hidden ? { hidden } : {}).opaque.indices.length / 6;
    expect(faces(new Set([g.index(32, 5, 1)]))).toBe(faces() + 1);      // the stone's east face, against the hidden cell
  });
});

describe('plank and tile courses (Task 5.10)', () => {
  /** The mean sRGB red of the vertices whose normal is `n` and whose face starts on layer k (the face's lowest corner). */
  function meanRed(m: MeshData, n: [number, number, number], rows: number[]): number {
    let sum = 0, count = 0;
    for (let v = 0; v < verts(m); v += 4) {
      if (m.normals[v * 3] !== n[0] || m.normals[v * 3 + 1] !== n[1] || m.normals[v * 3 + 2] !== n[2]) continue;
      const k = Math.round(Math.min(...[0, 1, 2, 3].map((q) => m.positions[(v + q) * 3 + 1])) / CELL);
      if (!rows.includes(k)) continue;
      for (let q = 0; q < 4; q++) { sum += toSrgb(m.colors[(v + q) * 3]); count++; }
    }
    expect(count, `faces facing ${n.join(',')} on rows ${rows.join(',')}`).toBeGreaterThan(0);
    return sum / count;
  }

  it('plank walls show courses: rows 2–3 darker than rows 0–1; floors and a chunk without planks or roofs as before', () => {
    // Task 5.12: the plank courses 10% darker (6% before): at 6% the planks' own ±4% tints hid them in the pictures.
    expect(COURSE).toEqual({ rows: 2, darken: 0.1, roofStep: 0.03 });
    // A free-standing plank wall, 60 cells long and 8 high: its south face, row pair by row pair.
    const g = new VoxelGrid({ nx: 64, ny: 32, nh: 8, x0: 0, y0: 0, h0: 0 });
    for (let i = 2; i < 62; i++) for (let k = 0; k < 8; k++) g.set(i, 10, k, B.Planks);
    const m = meshChunk(g, 0, 0).opaque;
    const south: [number, number, number] = [0, 0, 1];
    const near = (a: number, b: number) => expect(Math.abs(a - b), `${a} against ${b}`).toBeLessThan(0.012);   // tints average out
    near(meanRed(m, south, [2, 3]) / meanRed(m, south, [0, 1]), 1 - COURSE.darken);
    near(meanRed(m, south, [6, 7]) / meanRed(m, south, [4, 5]), 1 - COURSE.darken);
    near(meanRed(m, south, [4, 5]) / meanRed(m, south, [0, 1]), 1);
    // A plank floor's tops and undersides (an inside chunk: no side faces) are byte for byte as before, on a darker
    // course (layer 2) and a lighter one (layer 3); pinned on the code before Task 5.10.
    for (const [k, pin] of [[2, 'fd28469d'], [3, 'ea1ad7ed']] as const) {
      const floor = new VoxelGrid({ nx: 96, ny: 96, nh: 8, x0: 0, y0: 0, h0: 0 });
      for (let j = 0; j < 96; j++) for (let i = 0; i < 96; i++) floor.set(i, j, k, B.Planks);
      expect(fnv(meshChunk(floor, 1, 1).opaque), `a plank floor on layer ${k}`).toBe(pin);
    }
    // The Full island's mountain, its forest with a stream, and a pond: no planks or roofs in them or their ring, so
    // their meshes are byte for byte as before (pinned on the code before Task 5.10, on world version 2's island: Task TR).
    const world = generateWorld({ ...fullWorld(1), worldgenVersion: 2 }).grid;
    for (const [cx, cy, opaque, water] of [[10, 6, 'c7c52c82', '811c9dc5'], [5, 8, 'e6dd8b33', '5ee4ebdf'], [7, 7, '22ad1bc1', '41eea01d']] as const) {
      let coursed = 0;
      for (let j = cy * CHUNK - 1; j <= cy * CHUNK + CHUNK; j++) {
        for (let i = cx * CHUNK - 1; i <= cx * CHUNK + CHUNK; i++) {
          for (let k = 0; k < world.dims.nh; k++) if (world.get(i, j, k) === B.Planks || world.get(i, j, k) === B.Roof) coursed++;
        }
      }
      expect(coursed, `planks and roofs by chunk ${cx},${cy}`).toBe(0);
      const mesh = meshChunk(world, cx, cy);
      expect(fnv(mesh.opaque), `chunk ${cx},${cy}`).toBe(opaque);
      expect(fnv(mesh.water), `chunk ${cx},${cy} water`).toBe(water);
    }
  });

  it('roof tops alternate ±3% row by row, as tile courses, through both mesh loops', () => {
    // A stepped roof: rows of Roof one layer up every two cells, 30 cells long, its tops seen from above.
    const g = new VoxelGrid({ nx: 64, ny: 32, nh: 12, x0: 0, y0: 0, h0: 0 });
    for (let s = 0; s < 6; s++) for (let i = 2; i < 32; i++) for (const j of [2 * s, 2 * s + 1]) g.set(i, j + 4, 2 + s, B.Roof);
    const up: [number, number, number] = [0, 1, 0];
    const tops = (m: MeshData, k: number) => meanRed(m, up, [k + 1]);       // a top face lies on the layer above its cell
    const near = (a: number, b: number) => expect(Math.abs(a - b), `${a} against ${b}`).toBeLessThan(0.012);   // tints average out
    for (const m of [meshChunk(g, 0, 0).opaque, meshChunk(g, 0, 0, { zoneOf: () => 0 }).roof]) {
      near(tops(m, 3) / tops(m, 2), (1 - COURSE.roofStep) / (1 + COURSE.roofStep));
      near(tops(m, 4) / tops(m, 3), (1 + COURSE.roofStep) / (1 - COURSE.roofStep));
      near(tops(m, 6) / tops(m, 2), 1);
    }
    // Their sides keep their colour, row by row: each step's face over the row below it.
    const m = meshChunk(g, 0, 0).opaque;
    const north: [number, number, number] = [0, 0, -1];
    near(meanRed(m, north, [4]) / meanRed(m, north, [3]), 1);
  });
});
