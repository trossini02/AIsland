import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { bigWorld, fullWorld, type WorldConfig } from '../../../shared/config';
import type { GeneratedWorld, Place, WorldObject } from '../../../shared/entities';
import { NAV_CELL, NavGrid, navCellAt } from '../../../sim/nav';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { World } from '../../../sim/world';
import { generateWorld } from '../../../sim/worldgen';
import { ONSEN_RIM } from '../../../sim/worldgen/structures';
import { buildingDecor } from './buildingDecor';
import { buildingsOf, type Building } from './buildings';
import { decorChunk, type Decor } from './decor';
import { CHUNK } from './mesher';
import { PROPS, WALK_CELL, nearProps, placeProps, propsTouched, type Prop } from './placeProps';
import { zoneOf } from './roofCut';

// Task 5.11: the market, the onsen, the port and the town's buildings get props of their own (a striped sloped awning,
// goods, stone lanterns, a bamboo fence, bollards, a lamp post, crates, a bell cupola, sign boards and door lamps), drawn
// from the places, the objects and the buildings. Pictures only: nothing here is a block, and nobody walks through one.

const ISLANDS: Record<string, WorldConfig> = {
  full: fullWorld(1),                                         // every place on
  big: bigWorld(1),
  fullV1: { ...fullWorld(1), worldgenVersion: 1 },          // an old run's island: no doors, so no buildings
  bigV1: { ...bigWorld(1), worldgenVersion: 1 },
};
const made = new Map<string, GeneratedWorld>();
/** A generated island, made once per test file (the tests that edit a grid make their own). */
function island(name: keyof typeof ISLANDS): GeneratedWorld {
  let gen = made.get(name);
  if (!gen) made.set(name, (gen = generateWorld(ISLANDS[name])));
  return gen;
}
const propsOf = (gen: GeneratedWorld) => placeProps(gen, buildingsOf(gen.objects));

/**
 * A body standing at a walk-map cell's middle (Task 5.10 fix round 1, controller's note on 5.11): ±`half` round it (a head
 * is 0.5 m wide, 0.54 m with its hair; agentModel), from where it stands up to `tall` (a medium agent with its hair).
 */
const BODY = { half: 0.27, tall: 1.85 };
/**
 * Ruling PD: the props that can only stand on walkable ground. Bodies 0.54 m wide round walk-map cells 0.5 m apart cover
 * all of it, so these keep the point check instead (no walk-map cell's middle inside them): a body walking there can pass
 * through them. Every other prop must meet no body. A prop joins this list only with a line saying why.
 */
const ON_WALKABLE_GROUND: { kind: Decor['kind']; islands: readonly string[]; why: string }[] = [
  { kind: 'lantern', islands: ['full', 'big'], why: "the onsen's two stone lanterns stand on its rim, and all of the rim is walkable" },
  { kind: 'fence', islands: ['full', 'big'], why: "the onsen's bamboo fence stands on its rim" },
  { kind: 'crate', islands: ['full', 'big'], why: "the port's two crates stand at the dock's land end, where deck and beach are walkable" },
  { kind: 'goods', islands: ['big'], why: "Big's shop counter top is walkable (a body can climb onto it); Full's counter is not" },
];
const standsOnWalkableGround = (island_: string, p: Prop): boolean =>
  ON_WALKABLE_GROUND.some((e) => e.kind === p.kind && e.islands.includes(island_));
/**
 * Ruling PE (Task 5.12, from Task 5.11's review): the body check covers swimmers too, at every swimmable walk-map cell. The
 * dock's piles stand in the sea against its deck, so these keep the point check for a swimmer: a swimmer beside the dock
 * can pass through them. Only props within 2 m of the port's edge count (`lamp` is also the police station's door lamp).
 * A prop joins this list only with a line saying why.
 */
const BESIDE_THE_DOCK: { kind: Decor['kind']; islands: readonly string[]; why: string }[] = [
  { kind: 'bollard', islands: ['full', 'big'], why: 'a swimmer beside the dock can pass through it (the bollards are piles in the sea against the deck)' },
  { kind: 'lamp', islands: ['big'], why: "a swimmer beside the dock can pass through it (Big's port lamp post stands in the sea at a corner of the deck)" },
];
const besideTheDock = (island_: string, p: Prop, port: Place): boolean =>
  Math.hypot(p.x - port.center.x, p.z - port.center.y) <= port.radius + 2
  && BESIDE_THE_DOCK.some((e) => e.kind === p.kind && e.islands.includes(island_));
/** A swimmer's body (Ruling PE): BODY.half round its walk-map cell's middle, from 0.5 m under the water's top to BODY.tall over it. */
const SWIMMER_UNDER = 0.5;

const lo = (d: Decor, a: 'x' | 'y' | 'z'): number => d[a] - d[a === 'x' ? 'sx' : a === 'y' ? 'sy' : 'sz'] / 2;
const hi = (d: Decor, a: 'x' | 'y' | 'z'): number => d[a] + d[a === 'x' ? 'sx' : a === 'y' ? 'sy' : 'sz'] / 2;
type Box = Record<'x' | 'y' | 'z', [number, number]>;
const boxOf = (d: Decor): Box => ({ x: [lo(d, 'x'), hi(d, 'x')], y: [lo(d, 'y'), hi(d, 'y')], z: [lo(d, 'z'), hi(d, 'z')] });
/** True when two boxes share some volume (touching faces don't count). */
const overlap = (a: Box, b: Box): boolean =>
  (['x', 'y', 'z'] as const).every((k) => Math.min(a[k][1], b[k][1]) - Math.max(a[k][0], b[k][0]) > 1e-6);
const ofKind = (list: readonly Prop[], ...kinds: Decor['kind'][]): Prop[] => list.filter((p) => kinds.includes(p.kind));
const near = (list: readonly Prop[], x: number, z: number, m: number): Prop[] => list.filter((p) => Math.hypot(p.x - x, p.z - z) <= m);
/** The props in groups: boxes whose footprints come within `gap` metres of each other belong together (a lantern, a crate stack). */
function groups(list: readonly Prop[], gap = 0.02): Prop[][] {
  const parent = list.map((_, n) => n);
  const root = (n: number): number => (parent[n] === n ? n : (parent[n] = root(parent[n])));
  const close = (a: Prop, b: Prop): boolean => lo(a, 'x') - gap <= hi(b, 'x') && lo(b, 'x') - gap <= hi(a, 'x') && lo(a, 'z') - gap <= hi(b, 'z') && lo(b, 'z') - gap <= hi(a, 'z');
  for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) if (close(list[a], list[b])) parent[root(a)] = root(b);
  const out = new Map<number, Prop[]>();
  list.forEach((p, n) => out.set(root(n), [...(out.get(root(n)) ?? []), p]));
  return [...out.values()];
}
const span = (list: readonly Prop[], a: 'x' | 'y' | 'z'): [number, number] => [Math.min(...list.map((p) => lo(p, a))), Math.max(...list.map((p) => hi(p, a)))];
const middle = (list: readonly Prop[]): { x: number; z: number } => {
  const [x0, x1] = span(list, 'x'), [z0, z1] = span(list, 'z');
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2 };
};
const placeNamed = (gen: GeneratedWorld, name: string): Place => {
  const p = gen.places.find((q) => q.name === name);
  if (!p) throw new Error(`no place ${name}`);
  return p;
};
const objectOf = (gen: GeneratedWorld, kind: string): WorldObject => {
  const o = gen.objects.find((q) => q.kind === kind);
  if (!o) throw new Error(`no ${kind}`);
  return o;
};
/** The building whose area holds a place's centre (the town hall, the shop, the cabin). */
const buildingAt = (gen: GeneratedWorld, name: string): Building => {
  const c = placeNamed(gen, name).center;
  const b = buildingsOf(gen.objects).find((x) => c.x > x.area.x0 && c.x < x.area.x1 && c.y > x.area.y0 && c.y < x.area.y1);
  if (!b) throw new Error(`no building at ${name}`);
  return b;
};
const layerOf = (grid: VoxelGrid, cell: number): number => Math.floor(cell / (grid.dims.nx * grid.dims.ny));
const columnOf = (grid: VoxelGrid, cell: number): { x: number; y: number } => {
  const { nx, ny, x0, y0 } = grid.dims;
  const rest = cell % (nx * ny);
  return { x: x0 + ((rest % nx) + 0.5) * CELL, y: y0 + (Math.floor(rest / nx) + 0.5) * CELL };
};
/** The top of an object's still solid cells (`state.cells`), and the footprint they cover (map metres). */
function cellsBox(grid: VoxelGrid, o: WorldObject): { top: number; x0: number; x1: number; y0: number; y1: number } {
  const { nx, ny, x0, y0, h0 } = grid.dims;
  let top = -Infinity, a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (const cell of o.state.cells as number[]) {
    if (grid.data[cell] === B.Air) continue;
    const k = layerOf(grid, cell), rest = cell - k * nx * ny, j = Math.floor(rest / nx), i = rest - j * nx;
    top = Math.max(top, h0 + (k + 1) * CELL);
    a = Math.min(a, x0 + i * CELL); b = Math.max(b, x0 + (i + 1) * CELL); c = Math.min(c, y0 + j * CELL); d = Math.max(d, y0 + (j + 1) * CELL);
  }
  return { top, x0: a, x1: b, y0: c, y1: d };
}
/** The port's dock from the grid: its plank deck's cells at the deck layer near the port, and the deck's top. */
function dockOf(gen: GeneratedWorld): { x0: number; x1: number; y0: number; y1: number; top: number } {
  const g = gen.grid, port = placeNamed(gen, 'port');
  const k = Math.round((0.75 - g.dims.h0) / CELL) - 1;
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let y = port.center.y - port.radius - 2; y <= port.center.y + port.radius + 2; y += CELL) {
    for (let x = port.center.x - port.radius - 2; x <= port.center.x + port.radius + 2; x += CELL) {
      const [i, j] = g.cellOf(x, y, 0);
      if (g.get(i, j, k) !== B.Planks) continue;
      const cx = g.dims.x0 + i * CELL, cy = g.dims.y0 + j * CELL;
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx + CELL); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy + CELL);
    }
  }
  return { x0, x1, y0, y1, top: g.dims.h0 + (k + 1) * CELL };
}
/** The bearing (degrees, 0 north = −y, 90 east) from a to b, and the gap between two bearings. */
const bearing = (a: { x: number; y: number }, b: { x: number; y: number }): number => ((Math.atan2(b.x - a.x, -(b.y - a.y)) * 180) / Math.PI + 360) % 360;
const turnBetween = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
/** The door's opening of a building: 1 m along its wall, 2.25 m up from the floor, through the wall and 0.5 m either side. */
function doorway(b: Building): Box {
  const { x0, x1, y0, y1 } = b.area;
  const y: [number, number] = [b.floorH, b.floorH + 2.25];
  const along = (c: number): [number, number] => [c - 0.5, c + 0.5];
  switch (b.door.side) {
    case 'north': return { x: along(b.door.x), y, z: [y0 - 0.5, y0 + CELL + 0.5] };
    case 'south': return { x: along(b.door.x), y, z: [y1 - CELL - 0.5, y1 + 0.5] };
    case 'west': return { x: [x0 - 0.5, x0 + CELL + 0.5], y, z: along(b.door.y) };
    case 'east': return { x: [x1 - CELL - 0.5, x1 + 0.5], y, z: along(b.door.y) };
  }
}
/** Every decoration of the grid's chunks that reach within `m` metres of a building. */
function decorNear(grid: VoxelGrid, b: Building, m: number): Decor[] {
  const { x0, y0 } = grid.dims;
  const chunk = (v: number, o: number) => Math.max(0, Math.floor((v - o) / CELL / CHUNK));
  const out: Decor[] = [];
  for (let cy = chunk(b.area.y0 - m, y0); cy <= chunk(b.area.y1 + m, y0); cy++) {
    for (let cx = chunk(b.area.x0 - m, x0); cx <= chunk(b.area.x1 + m, x0); cx++) out.push(...decorChunk(grid, cx, cy));
  }
  return out.filter((d) => d.x >= b.area.x0 - m && d.x <= b.area.x1 + m && d.z >= b.area.y0 - m && d.z <= b.area.y1 + m);
}
/** The props of a building's door: within 2 m of the door's middle, outside its wall. */
function atDoor(props: readonly Prop[], b: Building): Prop[] {
  const out = { north: (p: Prop) => hi(p, 'z') <= b.area.y0 + 1e-6, south: (p: Prop) => lo(p, 'z') >= b.area.y1 - 1e-6,
    west: (p: Prop) => hi(p, 'x') <= b.area.x0 + 1e-6, east: (p: Prop) => lo(p, 'x') >= b.area.x1 - 1e-6 }[b.door.side];
  return near(props, b.door.x, b.door.y, 2).filter(out);
}

// Most of these build an island: one timed out at 5 s in a busy full suite (housekeeping part 2), so each gets 60 s.
describe('placeProps (Task 5.11): the market, the onsen, the port and the town', { timeout: 60_000 }, () => {
  it('the walk map cell it keeps props off is the sim\'s own', () => {
    expect(WALK_CELL).toBe(NAV_CELL);
  });

  it("the market's awning slopes, and its flat cloth is hidden", () => {
    const gen = island('full');
    const g = gen.grid;
    const market = placeNamed(gen, 'market');
    const ground = objectOf(gen, 'market_counter').pos.h;
    const { hidden, boxes } = propsOf(gen);
    // The flat awning: every Cloth cell of one layer in the market, and nothing else.
    expect(hidden.length).toBeGreaterThan(100);
    const layers = new Set(hidden.map((c) => layerOf(g, c)));
    expect(layers.size).toBe(1);
    const [k] = layers;
    for (const c of hidden) {
      expect(g.data[c], `cell ${c}`).toBe(B.Cloth);
      const p = columnOf(g, c);
      expect(Math.hypot(p.x - market.center.x, p.y - market.center.y)).toBeLessThanOrEqual(market.radius);
    }
    let cloth = 0;
    for (let y = market.center.y - market.radius; y <= market.center.y + market.radius; y += CELL) {
      for (let x = market.center.x - market.radius; x <= market.center.x + market.radius; x += CELL) {
        const [i, j] = g.cellOf(x, y, 0);
        if (g.get(i, j, k) === B.Cloth && Math.hypot(x - market.center.x, y - market.center.y) <= market.radius) cloth++;
      }
    }
    expect(hidden.length).toBe(cloth);
    const flatBottom = g.dims.h0 + k * CELL;
    // The new awning: 0.25 m stripes of cream and terracotta, its front (the side the path and the "Market" sign are on)
    // 0.4 m lower than its back, everywhere well over a body's head. Fix round 1: each stripe is one sloped slab, 0.07 m
    // thick, from the front edge to the back, so the stripes run down the slope unbroken (as steps they read as a check).
    const awning = ofKind(boxes, 'awning');
    expect(awning.length).toBeGreaterThanOrEqual(8);
    expect(new Set(awning.map((a) => a.colour))).toEqual(new Set([PROPS.awning.cream, PROPS.awning.terracotta]));
    const along = awning[0].slope!.along, across = along === 'x' ? 'z' : 'x';
    const length = (a: Prop): number => (along === 'x' ? a.sx : a.sz), width = (a: Prop): number => (along === 'x' ? a.sz : a.sx);
    for (const a of awning) {
      expect(a.slope!.along).toBe(along);
      expect(Math.abs(a.slope!.rise)).toBeCloseTo(0.4, 6);
      expect(a.sy - Math.abs(a.slope!.rise)).toBeCloseTo(0.07, 6);                 // its thickness
      expect(width(a)).toBeCloseTo(0.25, 6);                                        // a stripe across the slope
      expect(length(a)).toBeGreaterThan(3);                                         // the whole slope down
    }
    const low = Math.min(...awning.map((a) => lo(a, 'y')));
    expect(low).toBeGreaterThanOrEqual(ground + 2.2);
    expect(low).toBeGreaterThan(flatBottom - 0.01);                               // no lower than the flat cloth was
    const sign = gen.objects.find((o) => o.kind === 'sign' && o.state.text === 'Market')!;
    // Its low end (the front) is the one nearer the sign, 3 m and more nearer than its high end (the back).
    const end = (a: Prop, high: boolean): { x: number; z: number } => {
      const toward = (a.slope!.rise > 0) === high ? 1 : -1;
      return along === 'x' ? { x: a.x + toward * a.sx / 2, z: a.z } : { x: a.x, z: a.z + toward * a.sz / 2 };
    };
    const meanOf = (ps: { x: number; z: number }[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, z: ps.reduce((s, p) => s + p.z, 0) / ps.length });
    const signDistance = (p: { x: number; z: number }) => Math.hypot(p.x - sign.pos.x, p.z - sign.pos.y);
    const frontEdge = signDistance(meanOf(awning.map((a) => end(a, false))));
    expect(frontEdge).toBeLessThan(signDistance(meanOf(awning.map((a) => end(a, true)))) - 3);
    // The stripes lie side by side across the slope, cream and terracotta by turns.
    const side = [...awning].sort((a, b) => a[across] - b[across]);
    for (let n = 1; n < side.length; n++) {
      expect(side[n][across] - side[n - 1][across]).toBeCloseTo(0.25, 6);
      expect(side[n].colour).not.toBe(side[n - 1].colour);
    }
    // It covers the stall where the flat cloth was.
    const [cx0, cx1] = span(awning, 'x'), [cz0, cz1] = span(awning, 'z');
    for (const c of hidden) {
      const p = columnOf(g, c);
      expect(p.x > cx0 && p.x < cx1 && p.y > cz0 && p.y < cz1).toBe(true);
    }
    // The stall's posts reach up to it (their tops inside its slab, none short of it), and a sign board hangs under its
    // front edge, above 2.2 m.
    expect(ofKind(boxes, 'stall').length).toBe(4);
    const slab = awning[0], rise = slab.slope!.rise, from = (along === 'x' ? slab.x : slab.z) - length(slab) / 2;
    const underside = (at: number): number => lo(slab, 'y') + (rise > 0 ? at - from : from + length(slab) - at) * Math.abs(rise) / length(slab);
    for (const p of ofKind(boxes, 'stall')) {
      expect(lo(p, 'y')).toBeCloseTo(flatBottom, 6);
      const [a0, a1] = [lo(p, along), hi(p, along)];
      expect(hi(p, 'y'), 'a post reaches the awning').toBeGreaterThanOrEqual(Math.max(underside(a0), underside(a1)) - 1e-6);
      expect(hi(p, 'y'), 'a post stays inside the slab').toBeLessThanOrEqual(Math.min(underside(a0), underside(a1)) + 0.07 + 1e-6);
    }
    const board = near(ofKind(boxes, 'board'), market.center.x, market.center.y, market.radius + 1);
    expect(board.length).toBeGreaterThan(1);
    expect(span(board, 'y')[0]).toBeGreaterThanOrEqual(ground + 2.2);
    expect(span(board, 'y')[1]).toBeLessThanOrEqual(low + 1e-6);
    expect(Math.hypot(middle(board).x - sign.pos.x, middle(board).z - sign.pos.y)).toBeLessThan(frontEdge + 0.5);
  });

  it('the goods stand on the counter top', () => {
    for (const name of ['full', 'big'] as const) {
      const gen = island(name);
      const counter = cellsBox(gen.grid, objectOf(gen, 'market_counter'));
      const goods = ofKind(propsOf(gen).boxes, 'goods');
      const items = groups(goods);
      expect(items.length, name).toBeGreaterThanOrEqual(3);
      expect(items.length, name).toBeLessThanOrEqual(4);
      for (const p of goods) {
        expect(lo(p, 'y'), `${name} goods bottom`).toBeCloseTo(counter.top, 2);
        expect(lo(p, 'x')).toBeGreaterThanOrEqual(counter.x0 - 1e-6);
        expect(hi(p, 'x')).toBeLessThanOrEqual(counter.x1 + 1e-6);
        expect(lo(p, 'z')).toBeGreaterThanOrEqual(counter.y0 - 1e-6);
        expect(hi(p, 'z')).toBeLessThanOrEqual(counter.y1 + 1e-6);
      }
      // Fruit of more than one colour, and fish.
      const colours = new Set(goods.map((p) => p.colour));
      expect(PROPS.goods.fruit.filter((c) => colours.has(c)).length, name).toBeGreaterThanOrEqual(2);
      expect(colours.has(PROPS.goods.fish), name).toBe(true);
    }
  });

  it('the onsen gets two lanterns on its rim, and the port bollards along its edge and a lamp at its end', () => {
    for (const name of ['full', 'big'] as const) {
      const gen = island(name);
      const g = gen.grid;
      const { boxes } = propsOf(gen);
      // The onsen: two stone lanterns, 0.3 m square and 0.7 m tall, standing on the stone rim's outer half, each with a
      // window that glows; a bamboo fence 0.6 m tall on the rim along the quarter facing away from the island's middle.
      const pool = objectOf(gen, 'onsen_pool');
      const r = pool.radius, R = pool.radius + ONSEN_RIM, rimTop = pool.pos.h + CELL;
      const lanterns = groups(ofKind(boxes, 'lantern'));
      expect(lanterns.length, name).toBe(2);
      for (const l of lanterns) {
        const [x0, x1] = span(l, 'x'), [z0, z1] = span(l, 'z'), [y0, y1] = span(l, 'y');
        expect(x1 - x0).toBeLessThanOrEqual(0.3 + 1e-6);
        expect(z1 - z0).toBeLessThanOrEqual(0.3 + 1e-6);
        expect(y0, `${name} lantern on the rim`).toBeCloseTo(rimTop, 2);
        expect(y1 - y0).toBeCloseTo(0.7, 2);
        const m = middle(l), d = Math.hypot(m.x - pool.pos.x, m.z - pool.pos.y);
        expect(d).toBeGreaterThanOrEqual(r + ONSEN_RIM / 2 - 1e-6);
        expect(d).toBeLessThanOrEqual(R);
        const [i, j] = g.cellOf(m.x, m.z, 0);
        expect(g.get(i, j, Math.round((rimTop - g.dims.h0) / CELL) - 1), `${name}: stone under the lantern`).toBe(B.StoneBrick);
        expect(l.some((p) => p.glow)).toBe(true);
      }
      const middleOfIsland = { x: g.dims.x0 + (g.dims.nx * CELL) / 2, y: g.dims.y0 + (g.dims.ny * CELL) / 2 };
      const away = bearing(middleOfIsland, pool.pos);
      const fence = ofKind(boxes, 'fence');
      expect(fence.length, name).toBeGreaterThan(10);
      for (const f of fence) {
        expect(lo(f, 'y'), `${name} fence on the rim`).toBeCloseTo(rimTop, 2);
        expect(hi(f, 'y') - lo(f, 'y')).toBeLessThanOrEqual(0.6 + 1e-6);
        const at = { x: f.x, y: f.z }, d = Math.hypot(at.x - pool.pos.x, at.y - pool.pos.y);
        expect(d).toBeGreaterThanOrEqual(r - 1e-6);
        expect(d).toBeLessThanOrEqual(R + 1e-6);
        expect(turnBetween(bearing(pool.pos, at), away), `${name} fence faces away`).toBeLessThanOrEqual(45 + 3);
      }
      expect(Math.max(...fence.map((f) => turnBetween(bearing(pool.pos, { x: f.x, y: f.z }), away)))).toBeGreaterThan(35);   // a whole quarter
      // The port: bollards 0.2 m square and 0.4 m tall over the deck every 2 m along the dock's edges where it stands over
      // the sea, a lamp post 2.2 m tall glowing at its head at a corner of its sea end, and two crates stacked at its land
      // end, against its edge. Ruling PD: the bollards and the lamp post stand in the sea against the deck (piles from the
      // sea floor), so nobody on the dock walks through them.
      const dock = dockOf(gen);
      const seaEnd = Math.abs(dock.x1 - middleOfIsland.x) > Math.abs(dock.x0 - middleOfIsland.x) ? dock.x1 : dock.x0;
      const landEnd = seaEnd === dock.x1 ? dock.x0 : dock.x1;
      const bollards = groups(ofKind(boxes, 'bollard'));
      expect(bollards.length, name).toBeGreaterThanOrEqual(4);
      for (const edge of [dock.y0, dock.y1]) {
        const row = bollards.filter((b) => Math.abs(middle(b).z - edge) < 0.25).map((b) => middle(b).x).sort((a, b) => a - b);
        expect(row.length, `${name} bollards along ${edge}`).toBeGreaterThanOrEqual(2);
        for (let n = 1; n < row.length; n++) expect(row[n] - row[n - 1]).toBeCloseTo(2, 6);
      }
      for (const b of bollards) {
        const [x0, x1] = span(b, 'x'), [z0, z1] = span(b, 'z'), [y0, y1] = span(b, 'y');
        expect(Math.max(x1 - x0, z1 - z0)).toBeLessThanOrEqual(0.22);
        expect(Math.min(x1 - x0, z1 - z0)).toBeGreaterThanOrEqual(0.2 - 1e-6);
        expect(y1 - dock.top).toBeCloseTo(0.4, 6);
        expect(x0 >= dock.x0 && x1 <= dock.x1, `${name} bollard along the deck`).toBe(true);
        expect(z1 <= dock.y0 && z1 > dock.y0 - 0.1 || z0 >= dock.y1 && z0 < dock.y1 + 0.1, `${name} bollard against the deck's edge`).toBe(true);
        const floor = g.surfaceH(middle(b).x, middle(b).z);
        expect(floor, `${name}: the sea under a bollard`).toBeLessThan(0);
        expect(y0, `${name}: a bollard stands on the sea floor`).toBeCloseTo(floor, 6);
      }
      const lamp = near(ofKind(boxes, 'lamp'), seaEnd, (dock.y0 + dock.y1) / 2, 3);
      expect(lamp.length, name).toBeGreaterThan(1);
      expect(span(lamp, 'y')[0]).toBeLessThan(dock.top);
      expect(span(lamp, 'y')[1] - dock.top).toBeCloseTo(2.2, 6);
      expect(lamp.filter((p) => p.glow).every((p) => lo(p, 'y') >= dock.top + 1.8)).toBe(true);
      expect(lamp.some((p) => p.glow)).toBe(true);
      const post = middle(lamp.filter((p) => !p.glow && hi(p, 'y') - lo(p, 'y') > 1));
      expect(Math.abs(post.x - seaEnd)).toBeLessThan(0.3);
      expect(Math.min(Math.abs(post.z - dock.y0), Math.abs(post.z - dock.y1))).toBeLessThan(0.3);
      const crates = ofKind(boxes, 'crate').sort((a, b) => a.y - b.y);
      expect(crates.length, name).toBe(2);
      expect(lo(crates[0], 'y')).toBeCloseTo(dock.top, 6);
      expect(lo(crates[1], 'y')).toBeCloseTo(hi(crates[0], 'y'), 6);
      for (const c of crates) expect(Math.abs(c.x - landEnd)).toBeLessThan(1);
      expect(Math.min(Math.abs(lo(crates[0], 'z') - dock.y0), Math.abs(hi(crates[0], 'z') - dock.y1)), `${name} crates against the edge`).toBeLessThan(0.01);
    }
  });

  it('the Big town hall gets a bell cupola on its ridge, the shop a sign over its door', () => {
    const gen = island('big');
    const g = gen.grid;
    const buildings = buildingsOf(gen.objects);
    const { boxes } = placeProps(gen, buildings);
    // The town hall: four posts, a cap and a bell standing on its ridge, over its middle, fading with its own roof.
    const hall = buildingAt(gen, 'town hall');
    let ridgeTop = -Infinity;
    for (let y = hall.area.y0 + CELL / 2; y < hall.area.y1; y += CELL) {
      for (let x = hall.area.x0 + CELL / 2; x < hall.area.x1; x += CELL) {
        const [i, j] = g.cellOf(x, y, 0);
        const k = g.topSolid(i, j);
        if (g.get(i, j, k) === B.Roof) ridgeTop = Math.max(ridgeTop, g.dims.h0 + (k + 1) * CELL);
      }
    }
    const cupola = ofKind(boxes, 'cupola', 'bell');
    expect(cupola.length).toBeGreaterThan(6);
    const m = middle(cupola);
    expect(m.x).toBeCloseTo((hall.area.x0 + hall.area.x1) / 2, 6);
    expect(m.z).toBeCloseTo((hall.area.y0 + hall.area.y1) / 2, 6);                  // the ridge runs east-west along its middle
    expect(span(cupola, 'y')[0]).toBeLessThanOrEqual(ridgeTop);
    expect(span(cupola, 'y')[1]).toBeGreaterThan(ridgeTop + 0.8);
    const posts = ofKind(boxes, 'cupola').filter((p) => p.sx <= 0.15 && p.sz <= 0.15 && p.sy >= 0.5);
    expect(posts).toHaveLength(4);
    const bell = ofKind(boxes, 'bell');
    expect(bell.length).toBeGreaterThan(0);
    const [px0, px1] = span(posts, 'x'), [pz0, pz1] = span(posts, 'z');
    for (const b of bell) expect(lo(b, 'x') > px0 && hi(b, 'x') < px1 && lo(b, 'z') > pz0 && hi(b, 'z') < pz1, 'the bell hangs between the posts').toBe(true);
    const zones = zoneOf(buildings, g.dims);
    const hallZone = buildings.findIndex((b) => b.id === hall.id);
    expect(hallZone).toBeGreaterThanOrEqual(0);
    for (const p of cupola) expect(zones.at(p.x, p.y, p.z), 'the cupola fades with the hall roof').toBe(hallZone);
    // The shop: a sign board over its door, above 2.4 m, under the eaves, outside its wall, over the door's middle.
    const shop = buildingAt(gen, 'shop');
    const sign = ofKind(atDoor(boxes, shop), 'board');
    expect(sign.length).toBeGreaterThan(1);
    expect(span(sign, 'y')[0]).toBeGreaterThanOrEqual(shop.floorH + 2.4);
    expect(span(sign, 'y')[1]).toBeLessThanOrEqual(shop.floorH + 2.75);
    expect(middle(sign).x).toBeCloseTo(shop.door.x, 6);
    // The library: a board of books over its door; the police station: a lamp by its door that glows at night.
    const library = buildingAt(gen, 'library');
    const books = ofKind(atDoor(boxes, library), 'board');
    expect(books.length).toBeGreaterThan(5);
    expect(span(books, 'y')[0]).toBeGreaterThanOrEqual(library.floorH + 2.4);
    expect(new Set(books.map((p) => p.colour)).size).toBeGreaterThanOrEqual(6);
    for (const [island_, place] of [[gen, 'police station'], [island('full'), 'house']] as const) {
      const b = buildingAt(island_, place);
      const props = place === 'house' ? propsOf(island_).boxes : boxes;
      const lamp = ofKind(atDoor(props, b), 'lamp');
      expect(lamp.some((p) => p.glow), `${place}: a lamp`).toBe(true);
      expect(span(lamp, 'y')[0]).toBeGreaterThanOrEqual(b.floorH + 2.2);
      const along = b.door.side === 'north' || b.door.side === 'south' ? middle(lamp).x - b.door.x : middle(lamp).z - b.door.y;
      expect(Math.abs(along), `${place}: beside the door`).toBeGreaterThan(0.5);
      expect(Math.abs(along)).toBeLessThan(1.5);
    }
    // None of it meets the building's own pieces (footings, posts, the band, shutters) or its frames and eaves. The
    // cupola stands astride the ridge, over its cap: the cap's pieces there are inside its base, no face of one on the
    // other's (the cap's sides lie on the 0.25 m grid, the base's do not; the base's top is 0.14 m over the cap's).
    for (const b of buildings.filter((x) => x.home === null)) {
      const pieces = [...buildingDecor(g, b, null), ...decorNear(g, b, 1)];
      for (const p of boxes.filter((q) => q.x > b.area.x0 - 1 && q.x < b.area.x1 + 1 && q.z > b.area.y0 - 1 && q.z < b.area.y1 + 1)) {
        for (const q of pieces) {
          if (!overlap(boxOf(p), boxOf(q))) continue;
          if (p.kind === 'cupola' && q.kind === 'ridge') {
            for (const a of ['x', 'y', 'z'] as const) for (const e of [lo(p, a), hi(p, a)]) for (const f of [lo(q, a), hi(q, a)]) expect(Math.abs(e - f)).toBeGreaterThan(1e-3);
            continue;
          }
          throw new Error(`a ${p.kind} at ${p.x},${p.y},${p.z} meets a ${q.kind} at ${q.x},${q.y},${q.z}`);
        }
      }
    }
  });

  it('nobody walks or swims through a prop: a body at any walk-map cell, dry or swimmable, meets none (Rulings PD and PE: but for the few named)', () => {
    const exempt: Record<string, Record<string, number>> = {};
    for (const name of ['full', 'big'] as const) {
      const cfg = ISLANDS[name];
      const gen = generateWorld(cfg);
      const { boxes } = placeProps(gen, buildingsOf(gen.objects));
      const world = new World(cfg, gen, 3600);
      const nav = new NavGrid(world);
      const port = placeNamed(gen, 'port');
      const { x0, y0 } = gen.grid.dims;
      const first = (v: number, o: number) => o + NAV_CELL / 2 + NAV_CELL * Math.ceil((v - o - NAV_CELL / 2 - 1e-9) / NAV_CELL);
      const counts: Record<string, number> = (exempt[name] = {});
      let walkers = 0, swimmers = 0;
      for (const p of boxes) {
        // A body (BODY.half round a walk-map cell's middle, BODY.tall up from where it stands; a swimmer's from SWIMMER_UNDER
        // under the water's top) meets no prop. One of the few named holds no walk-map cell's middle, dry for those on
        // walkable ground, swimmable for those beside the dock (one on its edge counts as inside it).
        const point = { walk: standsOnWalkableGround(name, p), swim: besideTheDock(name, p, port) };
        for (const who of ['walk', 'swim'] as const) if (point[who]) counts[`${who} ${p.kind}`] = (counts[`${who} ${p.kind}`] ?? 0) + 1;
        for (let y = first(lo(p, 'z') - BODY.half, y0); y <= hi(p, 'z') + BODY.half + 1e-9; y += NAV_CELL) {
          for (let x = first(lo(p, 'x') - BODY.half, x0); x <= hi(p, 'x') + BODY.half + 1e-9; x += NAV_CELL) {
            const c = navCellAt(world, x, y);
            const dry = nav.walkable(c);
            if (!dry && !nav.passable(c, c)) continue;                   // neither dry ground nor water a body can swim
            const who = dry ? 'walk' : 'swim';
            const grow = point[who] ? 0 : BODY.half;
            const h = nav.heightAt(x, y)!;
            const from = grow && !dry ? h - SWIMMER_UNDER : h, to = h + (grow ? BODY.tall : 1.8);
            if (dry) walkers++; else swimmers++;
            const across = (a: 'x' | 'z', m: number) => Math.min(hi(p, a), m + grow) - Math.max(lo(p, a), m - grow) > (grow ? 1e-6 : -1e-9);
            if (across('x', x) && across('z', y) && Math.min(hi(p, 'y'), to) - Math.max(lo(p, 'y'), from) > 1e-6) {
              throw new Error(`${name}: a ${p.kind} at ${p.x},${p.y},${p.z} meets ${grow ? `a ${dry ? 'walker' : 'swimmer'}'s body` : `the ${who}`} at ${x},${y} (${h} m)`);
            }
          }
        }
      }
      // The check reaches walkable ground (under the awning, on the dock, at the town's doors) and the water by the dock,
      // and the props on walkable ground really stand on it: each has a walk-map cell's middle within half a metre.
      expect(walkers, name).toBeGreaterThan(100);
      expect(swimmers, name).toBeGreaterThan(20);
      for (const p of boxes.filter((q) => standsOnWalkableGround(name, q))) {
        let walk = false;
        for (const [dx, dy] of [[-0.5, 0], [0.5, 0], [0, -0.5], [0, 0.5]]) walk ||= nav.walkable(navCellAt(world, p.x + dx, p.z + dy));
        expect(walk, `${name}: the ${p.kind} at ${p.x},${p.z} stands on walkable ground`).toBe(true);
      }
    }
    // Task 5.11's review, minor 4: how many boxes each list lets off the body check, by name, so a new crate, lantern, lamp
    // or bollard elsewhere can't join a list unseen (a lantern is 8 boxes, a crate stack 2, a bollard 1).
    expect(exempt).toEqual({
      full: { 'walk lantern': 16, 'walk fence': 38, 'walk crate': 2, 'swim bollard': 12 },
      big: { 'walk lantern': 16, 'walk fence': 45, 'walk crate': 2, 'walk goods': 18, 'swim bollard': 16, 'swim lamp': 4 },
    });
  }, 60_000);

  it('no prop stands in a doorway', () => {
    for (const name of ['full', 'big'] as const) {
      const gen = island(name);
      const buildings = buildingsOf(gen.objects);
      const { boxes } = placeProps(gen, buildings);
      expect(boxes.length).toBeGreaterThan(50);
      for (const b of buildings) {
        const door = doorway(b);
        for (const p of boxes) if (overlap(boxOf(p), door)) throw new Error(`${name}: a ${p.kind} at ${p.x},${p.y},${p.z} in ${b.id}'s doorway`);
      }
    }
  });

  it('a version-1 island still gets its market, onsen and port props, and no town props', () => {
    for (const name of ['fullV1', 'bigV1'] as const) {
      const gen = island(name);
      expect(buildingsOf(gen.objects), name).toEqual([]);
      const { boxes, hidden } = placeProps(gen, []);
      const kinds = new Set(boxes.map((p) => p.kind));
      for (const k of ['goods', 'lantern', 'fence', 'bollard', 'lamp', 'crate'] as const) expect(kinds.has(k), `${name} ${k}`).toBe(true);
      expect(kinds.has('cupola') || kinds.has('bell'), name).toBe(false);
      const port = placeNamed(gen, 'port');
      for (const p of ofKind(boxes, 'lamp')) expect(Math.hypot(p.x - port.center.x, p.z - port.center.y), `${name}: only the port's lamp`).toBeLessThan(port.radius + 2);
      if (name === 'fullV1') {
        expect(kinds.has('awning')).toBe(true);
        expect(hidden.length).toBeGreaterThan(100);
        const market = placeNamed(gen, 'market');
        for (const p of ofKind(boxes, 'board')) expect(Math.hypot(p.x - market.center.x, p.z - market.center.y), "only the market's sign").toBeLessThan(market.radius + 1);
      } else {
        expect(kinds.has('awning') || kinds.has('board')).toBe(false);                 // Big's market is the shop: no stall
        expect(hidden).toEqual([]);
      }
    }
  });

  it('the props follow the grid: an awning cell built over is no longer hidden, a mined awning goes, and a lantern needs its stone', () => {
    const gen = generateWorld(ISLANDS.full);
    const g = gen.grid;
    const before = propsOf(gen);
    const [built, ...rest] = before.hidden;
    g.data[built] = B.Planks;                                                       // someone builds into the awning's layer
    expect(propsOf(gen).hidden).toEqual(rest);
    // Cloth someone lays lower by the counter, off the stall's posts, is never hidden.
    const counter = objectOf(gen, 'market_counter');
    const [ci, cj] = g.cellOf(counter.pos.x - 1, counter.pos.y, 0);
    const low = Math.round((counter.pos.h - g.dims.h0) / CELL) + 5;
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) g.set(ci + di, cj + dj, low, B.Cloth);
    expect(propsOf(gen).hidden).toEqual(rest);
    for (const c of before.hidden) g.data[c] = B.Air;                               // the whole awning is mined
    const mined = propsOf(gen);
    expect(mined.hidden).toEqual([]);
    expect(ofKind(mined.boxes, 'awning', 'stall')).toEqual([]);
    // A lantern's rim block is mined: it no longer stands there.
    const lantern = groups(ofKind(before.boxes, 'lantern'))[0];
    const m = middle(lantern);
    const pool = objectOf(gen, 'onsen_pool');
    const [i, j] = g.cellOf(m.x, m.z, 0);
    g.set(i, j, Math.round((pool.pos.h + CELL - g.dims.h0) / CELL) - 1, B.Air);
    const after = groups(ofKind(propsOf(gen).boxes, 'lantern'));
    expect(after).toHaveLength(2);                                                  // it stands on the stone beside it instead
    const [ni, nj] = g.cellOf(m.x, m.z, 0);
    for (const l of after) {
      const [li, lj] = g.cellOf(middle(l).x, middle(l).z, 0);
      expect(li === ni && lj === nj, 'no lantern over the mined block').toBe(false);
    }
  });

  // Task 5.12 (Task 5.11's review, minor 2): a prop that went (the hall's cupola when the ridge under it is swapped) comes
  // back when its support is mended, though nothing is drawn near the mend: the island was made with a prop there.
  it('a prop that went comes back when its support is rebuilt: an edit near where the island had one asks for the props again', () => {
    const gen = generateWorld(ISLANDS.big);
    const g = gen.grid;
    const made = propsOf(gen).boxes;
    const hall = buildingAt(gen, 'town hall');
    const cx = (hall.area.x0 + hall.area.x1) / 2, cz = (hall.area.y0 + hall.area.y1) / 2;
    const [i, j] = g.cellOf(cx, cz, 0);
    const k = Math.round((g.surfaceH(cx, cz) - g.dims.h0) / CELL) - 1;
    expect(g.get(i, j, k)).toBe(B.Roof);
    g.set(i, j, k, B.Planks);                                                       // the ridge block under the cupola swapped
    const gone = propsOf(gen).boxes;
    expect(ofKind(gone, 'cupola', 'bell')).toEqual([]);
    expect(nearProps(gone, cx, cz)).toBe(false);                                    // nothing is drawn near it now,
    expect(propsTouched(gone, made, cx, cz)).toBe(true);                            // but the island was made with one there
    expect(propsTouched(gone, made, 0, 0)).toBe(false);
    g.set(i, j, k, B.Roof);                                                         // the ridge mended
    expect(ofKind(propsOf(gen).boxes, 'cupola', 'bell')).toEqual(ofKind(made, 'cupola', 'bell'));
  });

  it('an edit near a prop asks for the props again; one far away does not', () => {
    const gen = island('full');
    const { boxes } = propsOf(gen);
    const market = placeNamed(gen, 'market');
    const lantern = middle(groups(ofKind(boxes, 'lantern'))[0]);
    expect(nearProps(boxes, market.center.x, market.center.y)).toBe(true);            // the awning's cloth, the counter
    expect(nearProps(boxes, lantern.x + 0.9, lantern.z)).toBe(true);                  // the rim beside a lantern
    expect(nearProps(boxes, 0, 0)).toBe(false);
    expect(nearProps([], market.center.x, market.center.y)).toBe(false);
  });
});
