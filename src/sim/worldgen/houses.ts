import { AGENT_LIMIT } from '../../shared/agentLimit';
import { B } from '../../shared/blocks';
import type { WorldConfig } from '../../shared/config';
import type { GeneratedWorld, Place, WorldObject } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { CELL, type VoxelGrid } from '../voxels';
import { BIG } from './bigLayout';
import { FULL } from './layout';
import { addObject, centre, clearNature, lineFootprint, place, rectFootprint, unionFootprint } from './places';
import { StructureGrid, groundH, groundK, layPath, levelGround, stampBuilding, type ObjectSpec, type Side } from './structures';
import { PATH_HALF, type Rect } from './terrain';
import { BIG_DOORS, NAMEPLATE_PLACEHOLDER } from './village';

// World version 2 (Task 3.2, R-OF2, Ruling LH P1–P4): version 1's island, untouched, plus a village of small houses, one
// per agent, stamped last without drawing on the seed's random numbers (Ruling EJ's pattern). Each house has a door, a
// bed, a table and a private chest; common chests stand round the village square. Every generated building gets a door
// object. Task 3.3 adds the Big island (homes 6 to 10 behind its five) and the Classic island (a house per agent).

/** A small house's spot: its square footprint, walls included, and the wall its door is in. */
export interface HouseSlot { rect: Rect; door: Side }

/** How many houses an island with `count` asked for has: a whole number from 1 to AGENT_LIMIT. */
const houseCount = (count: number): number => Math.min(AGENT_LIMIT, Math.max(1, Math.round(count) || 1));
/** Metres between two houses side by side, and between two back to back. */
const ROW_GAP = 0.25;
const BACK_GAP = 0.75;

/**
 * The side of every small house, in metres, by how many houses the island has (Ruling MM, the owner: "Keep houses smaller
 * if high number"): roomy (6 m) for up to 4, medium (5 m) for 5 to 7 and small (4 m) for 8 to 10, so a ten-agent village
 * stays compact. Even the small one holds a bed with room to stand beside it, a chest, a table, a door and two windows.
 */
export function houseSize(count: number): 6 | 5 | 4 {
  return count <= 4 ? 6 : count <= 7 ? 5 : 4;
}

/**
 * The Full island's houses for `count` agents (clamped to 1..10), in home order, each houseSize(count) m square (Ruling
 * MM). They stand round the village square, in rows that fill from the east:
 * - homes 1, 4 and 8 in a row north of it, from x 8 westwards, doors south on y 10, which keeps them and their door
 *   objects and nameplates clear of the police post's first spot (POST_SPOTS[0], `postFits`' radius + 1 m rule);
 * - homes 2, 5 and 9 in a row south of it, from x 7.5 westwards, doors north on y 19.5;
 * - homes 6, 7 and 10 back to back with that row, 0.75 m behind it, doors south;
 * - home 3 east of it, from y 18.5 southwards, its door west on x 13.5, facing the path to the south beach.
 * A bigger house keeps its door wall where it is and grows away from the square. Ten small houses stand on the plan's
 * ten spots; homes 6 and 7 go behind the south row rather than west of the others, so medium houses never reach the
 * forest. Every size was checked against the bare version-1 island (police runs, every place on) on seeds 1–30 and the
 * owner's 918679849, 742526634 and 770706548: no water, sand, track, path or structure within 0.5 m, no loose item within
 * 1 m, no nature for `clearNature` to take, ground slope ≤ 1 m.
 */
export function fullHouses(count: number): HouseSlot[] {
  const n = houseCount(count);
  const s = houseSize(n);
  const westwards = (east: number, i: number) => ({ x0: east - i * (s + ROW_GAP) - s, x1: east - i * (s + ROW_GAP) });
  const north = (i: number): HouseSlot => ({ rect: { ...westwards(8, i), y0: 10 - s, y1: 10 }, door: 'south' });
  const south = (i: number): HouseSlot => ({ rect: { ...westwards(7.5, i), y0: 19.5, y1: 19.5 + s }, door: 'north' });
  const back = (i: number): HouseSlot => ({ rect: { ...westwards(7.5, i), y0: 19.5 + s + BACK_GAP, y1: 19.5 + 2 * s + BACK_GAP }, door: 'south' });
  const east: HouseSlot = { rect: { x0: 13.5, x1: 13.5 + s, y0: 18.5, y1: 18.5 + s }, door: 'west' };
  return [north(0), south(0), east, north(1), south(1), back(0), back(1), north(2), south(2), back(2)].slice(0, n);
}

/**
 * The Big island's lots for homes 6 to 10, in home order (Task 3.3): 7 m squares in a second row behind homes 1 to 5,
 * across a back lane on y 55.5. Each lot holds a small house (`bigMoreHomes`).
 */
export const BIG_MORE_HOMES: readonly Rect[] = [-2, 17, -11.5, 26.5, -21].map((x0) => ({ x0, x1: x0 + 7, y0: 57, y1: 64 }));

/**
 * Homes 6 to `count` on the Big island (none for five or fewer: its first five are version 1's 7 m homes). Each is
 * houseSize(count) m square (Ruling MM), centred along its lot, its door north in the middle of the wall on the lot's
 * north edge, facing the back lane. The lots were checked against the bare version-1 island (Big seeds 1–12 and the
 * owner's 909146722); a smaller house only keeps farther from what is round its lot.
 */
export function bigMoreHomes(count: number): HouseSlot[] {
  const n = houseCount(count);
  const s = houseSize(n);
  return BIG_MORE_HOMES.slice(0, Math.max(0, n - BIG.homes.length)).map((lot) => {
    const x0 = (lot.x0 + lot.x1 - s) / 2;
    return { rect: { x0, x1: x0 + s, y0: lot.y0, y1: lot.y0 + s }, door: 'north' };
  });
}

const square = (x0: number, y0: number, s: number, door: Side): HouseSlot => ({ rect: { x0, x1: x0 + s, y0, y1: y0 + s }, door });

/**
 * The Classic island's houses for each size (Ruling MM), in home order, their doors facing the meadow in the middle (but
 * the small house 10's). The island is small: a hill in its north-east quarter, its eight items (the big rock, four
 * blocks and three stones) and two palms on the south beach whose fronds reach about 2.5 m. Each house stands more than
 * 1 m from every item (so `clearNature` takes none: Classic keeps all eight), 0.75 m or more from every spawn, on dry
 * ground with less than 1 m of slope.
 * - 4 roomy (6 m): west, south-east, north-west and south. There is no room for a fifth, and these four have little to
 *   spare: checked against the bare version-1 island on seeds 1–200, with no palm frond within 0.25 m of them.
 * - 7 medium (5 m): west, east, north-west, south-east, south-west, then two side by side south of the spawns, last, so
 *   the presets' five leave the ground in front of the spawns open. Checked the same way.
 * - 10 small (4 m): the plan's ten (checked by the plan on seeds 1–60).
 * The world-generation sweep builds all three on 150 seeds (`npm run sweep`).
 */
export const CLASSIC_HOUSES: Readonly<Record<6 | 5 | 4, readonly HouseSlot[]>> = {
  6: [square(-14, -1, 6, 'east'), square(3.5, 4.5, 6, 'west'), square(-10.25, -11.25, 6, 'south'), square(-5.75, 6.75, 6, 'north')],
  5: [
    square(-14, -2.5, 5, 'east'), square(9.5, -3.5, 5, 'west'), square(-10.25, -11, 5, 'south'), square(7, 4.5, 5, 'west'),
    square(-13, 3, 5, 'east'), square(-5.5, 6.75, 5, 'north'), square(0.5, 6.75, 5, 'north'),
  ],
  4: [
    square(-2, 8, 4, 'north'), square(-12.5, -2, 4, 'east'), square(8.5, -2.5, 4, 'west'), square(-6.5, -12.5, 4, 'south'),
    square(-6.5, 8, 4, 'north'), square(2.5, 8, 4, 'north'), square(-12.5, 2.25, 4, 'east'), square(8, 4.25, 4, 'west'),
    square(0.25, -12.5, 4, 'south'), square(-11, 6.5, 4, 'south'),
  ],
};

/** The Classic island's houses for `count` agents (clamped to 1..10), in home order: the table for its size (Ruling MM). */
export function classicHouses(count: number): HouseSlot[] {
  const n = houseCount(count);
  return CLASSIC_HOUSES[houseSize(n)].slice(0, n);
}

/** How many common chests a village of `homes` houses has: one for every three houses, at least one. */
export const commonChestCount = (homes: number): number => Math.max(1, Math.ceil(homes / 3));

/**
 * Where an island's common chests stand, used in this order (`commonChestCount`): round the Full village square, round
 * the Big island's square, and in the Classic meadow (more than 1 m from each of its items).
 */
export const COMMON_CHESTS: Record<WorldConfig['island'], readonly XY[]> = {
  full: [{ x: 8, y: 15 }, { x: 17.5, y: 13.25 }, { x: 4.5, y: 15.5 }, { x: 19.5, y: 19.5 }],
  big: [{ x: 24.5, y: 28.5 }, { x: 25, y: 32.5 }, { x: 31.5, y: 28.5 }, { x: 31.5, y: 32.5 }],
  classic: [{ x: -3.5, y: 0.5 }, { x: 3, y: 0.5 }, { x: 0, y: -4.5 }, { x: 0, y: -1 }],
};

/** Where agents start on a version-2 island, in slot order: ten spots, the first five version 1's (`spawnSpots`). */
export const SPAWNS_V2: Record<WorldConfig['island'], readonly XY[]> = {
  full: [
    { x: 13, y: 7.5 }, { x: 14, y: 7.5 }, { x: 15, y: 7.5 }, { x: 12, y: 7.5 }, { x: 17, y: 7.5 },
    { x: 10.5, y: 7.5 }, { x: 18.5, y: 7.5 }, { x: 12, y: 14 }, { x: 14, y: 14 }, { x: 16, y: 14 },
  ],
  big: [
    { x: 22, y: 18 }, { x: 26, y: 18 }, { x: 30, y: 18 }, { x: 34, y: 18 }, { x: 28, y: 26 },
    { x: 20, y: 22 }, { x: 24, y: 22 }, { x: 32, y: 22 }, { x: 36, y: 22 }, { x: 36, y: 26 },
  ],
  classic: [
    { x: 0, y: 6 }, { x: -1, y: 6 }, { x: 1, y: 6 }, { x: -2, y: 6 }, { x: 2, y: 6 },
    { x: -2, y: 4 }, { x: -1, y: 4 }, { x: 0, y: 4 }, { x: 1, y: 4 }, { x: 2, y: 4 },
  ],
};

/** A common chest's footprint round its spot: 1 m east-west and 0.5 m north-south (four by two cells on a grid corner). */
export const chestRect = (at: XY): Rect => ({ x0: at.x - 0.5, x1: at.x + 0.5, y0: at.y - 0.25, y1: at.y + 0.25 });

/**
 * A point of a house `s` m square, in metres from its north-west corner, given in the house's own frame: u along the door
 * wall, v from the back wall towards the door (the frame of a house whose door is south, turned for the other sides).
 */
function toMap(side: Side, s: number, u: number, v: number): XY {
  switch (side) {
    case 'south': return { x: u, y: v };
    case 'north': return { x: s - u, y: s - v };
    case 'east': return { x: v, y: s - u };
    case 'west': return { x: s - v, y: u };
  }
}

/** The box [u0, u1) × [v0, v1) of a house's own frame, as x0, x1, y0, y1 from its north-west corner. */
function boxOf(side: Side, s: number, u0: number, u1: number, v0: number, v1: number): [number, number, number, number] {
  const [a, b] = [toMap(side, s, u0, v0), toMap(side, s, u1, v1)];
  return [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
}

/** Where along its wall a house's door is: its middle (x on a north or south wall, y on a west or east one). */
export const doorAlong = (slot: HouseSlot): number =>
  (slot.door === 'north' || slot.door === 'south' ? (slot.rect.x0 + slot.rect.x1) / 2 : (slot.rect.y0 + slot.rect.y1) / 2);

/**
 * Home `k`, a small house on `slot` (Task 3.2): the ground levelled through `ground` (it stays nature), then through
 * `built` a building with its door in the middle of its door wall and a window in the middle of each wall beside it.
 * Inside, in the house's own frame (door south): a bed in the back-left corner, with room beside it; a chest by the back
 * wall on the right; a table with a stool in front of it; and a cloth nameplate in the door wall right of the door. Returns
 * the home (its area in its state), the bed, the table, the private chest and the nameplate, each with its cells. The door
 * object comes later (`addHouseDoors`).
 */
export function stampSmallHome(ground: VoxelGrid, built: StructureGrid, slot: HouseSlot, k: number): ObjectSpec[] {
  const r = slot.rect;
  const s = r.x1 - r.x0;
  levelGround(ground, r);
  const across = slot.door === 'north' || slot.door === 'south';
  const h = stampBuilding(built, {
    rect: r, door: { side: slot.door, at: doorAlong(slot) },
    windows: (across ? (['west', 'east'] as const) : (['north', 'south'] as const)).map((side) => ({ side, from: (s - 1) / 2 })),
  });
  const box = (u0: number, u1: number, v0: number, v1: number) => boxOf(slot.door, s, u0, u1, v0, v1);
  const put = (u0: number, u1: number, v0: number, v1: number, l0: number, l1: number, b: number) => h.put(...box(u0, u1, v0, v1), l0, l1, b);
  const cells = (u0: number, u1: number, v0: number, v1: number, l0: number, l1: number) => h.cells(...box(u0, u1, v0, v1), l0, l1);
  const at = (u: number, v: number) => { const p = toMap(slot.door, s, u, v); return h.at(p.x, p.y); };
  const [chestU, tableU, plateU] = [s - 1.25, s - 1.5, s / 2 + 0.75];

  put(0.25, 1.25, 0.25, 2.25, 1, 1, B.Planks);                  // bed: frame,
  put(0.25, 1.25, 0.25, 2.25, 2, 2, B.Cloth);                   // mattress,
  put(0.25, 1.25, 0.25, 0.5, 2, 3, B.Planks);                   // headboard,
  put(0.25, 1.25, 0.5, 1, 3, 3, B.Cloth);                       // and pillow
  put(chestU, chestU + 0.75, 0.25, 0.75, 1, 1, B.Planks);       // chest, with a darker lid
  put(chestU, chestU + 0.75, 0.25, 0.75, 2, 2, B.Log);
  h.table(...box(tableU, tableU + 0.75, 1.5, 2.25));
  put(s - 1.25, s - 1, 2.5, 2.75, 1, 2, B.Planks);              // the table's stool
  put(plateU, plateU + 0.75, s - CELL, s, 6, 7, B.Cloth);       // the nameplate, at eye height in the door wall

  return [
    { kind: 'home', name: `home ${k}`, pos: { ...centre(r), h: h.floorH }, radius: s / 2, state: { slot: k, owner: null, area: { x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1 } } },
    { kind: 'bed', name: 'bed', pos: at(0.75, 1.25), radius: 1, state: { cells: cells(0.25, 1.25, 0.25, 2.25, 1, 3) } },
    { kind: 'table', name: 'table', pos: at(tableU + 0.375, 1.875), radius: 0.75, state: { cells: cells(tableU, tableU + 0.75, 1.5, 2.25, 1, 3) } },
    { kind: 'chest', name: 'chest', pos: at(chestU + 0.375, 0.5), radius: 0.5, state: { items: [], cells: cells(chestU, chestU + 0.75, 0.25, 0.75, 1, 2) } },
    {
      kind: 'nameplate', name: 'nameplate', pos: at(plateU + 0.375, s + CELL), radius: 0.5,         // one voxel outside the wall
      state: { text: NAMEPLATE_PLACEHOLDER, slot: k, cells: cells(plateU, plateU + 0.75, s - CELL, s, 6, 7) },
    },
  ];
}

/**
 * Where a door object stands (Task 3.2): in the doorway, on its wall line one voxel in, `at` metres along the wall (x on a
 * north or south wall, y on a west or east one).
 */
export function doorPoint(area: Rect, side: Side, at: number): XY {
  return side === 'north' ? { x: at, y: area.y0 + CELL / 2 } : side === 'south' ? { x: at, y: area.y1 - CELL / 2 }
    : side === 'west' ? { x: area.x0 + CELL / 2, y: at } : { x: area.x1 - CELL / 2, y: at };
}

/** A door's inward normal, by the wall it is in: a north door's points south (+y), into the building. */
export const INWARD: Readonly<Record<Side, XY>> = { north: { x: 0, y: 1 }, south: { x: 0, y: -1 }, west: { x: 1, y: 0 }, east: { x: -1, y: 0 } };
/**
 * How far in from its door an owner comes back to life (Task 3.4) and starts a life after a reset (Ruling MV): beyond Task
 * 3.5's 1 m opening distance, so it doesn't hold its own door open. `comebackPlace` (shelter.ts) steps it from the door.
 */
export const COMEBACK_IN_M = 1.5;

/** Where a house's owner comes back to life and starts a life after a reset: 1.5 m straight in from its door. */
export function comebackSpot(slot: HouseSlot): XY {
  const door = doorPoint(slot.rect, slot.door, doorAlong(slot));
  const n = INWARD[slot.door];
  return { x: door.x + n.x * COMEBACK_IN_M, y: door.y + n.y * COMEBACK_IN_M };
}

/**
 * Every house of a version-2 island, in home order, without building it: the Full and Classic islands' `homes` houses; the
 * Big island's five 7 m homes (doors north, in the middle) and then its homes 6 to `homes`.
 */
export function houseSlots(island: WorldConfig['island'], homes: number): HouseSlot[] {
  if (island === 'full') return fullHouses(homes);
  if (island === 'classic') return classicHouses(homes);
  return [...BIG.homes.map((rect): HouseSlot => ({ rect: { ...rect }, door: 'north' })), ...bigMoreHomes(homes)];
}

/**
 * A building's door object (Task 3.2, P4): it stands in the doorway (`doorPoint`), on the floor at `floorH`. Shut until
 * Task 3.5 opens it; `slot` only on a home's door.
 */
export function doorSpec(area: Rect, side: Side, at: number, floorH: number, slot?: number): ObjectSpec {
  return {
    kind: 'door', name: 'door', pos: { ...doorPoint(area, side, at), h: floorH }, radius: 0.5,
    state: { open: false, closed: true, side, area: { x0: area.x0, x1: area.x1, y0: area.y0, y1: area.y1 }, ...(slot === undefined ? {} : { slot }) },
  };
}

/**
 * The floor height of the object a door is hung by (a home, the cabin's bed, the post's desk). Version 2 always has it; a
 * missing one is a bug in the generator, so it throws rather than put a door at height 0.
 */
function floorOf(o: WorldObject | undefined, what: string): number {
  if (!o) throw new Error(`World version 2: no ${what} to hang its door by.`);
  return o.pos.h;
}

/** Each house's door object, in home order from home 1, on the floor of its home. */
function addHouseDoors(gen: GeneratedWorld, slots: readonly HouseSlot[]): void {
  for (const [n, slot] of slots.entries()) {
    const k = n + 1;
    const home = gen.objects.find((o) => o.kind === 'home' && o.state.slot === k);
    addObject(gen, doorSpec(slot.rect, slot.door, doorAlong(slot), floorOf(home, `home ${k}`), k));
  }
}

/** A common chest standing on the ground at `at` (a grid corner, Task 3.2): planks with a log lid, everyone's, empty. */
export function stampChest(built: StructureGrid, at: XY): ObjectSpec {
  const r = chestRect(at);
  const [i0, j0] = built.cellOf(r.x0 + CELL / 2, r.y0 + CELL / 2, 0);
  const [i1, j1] = built.cellOf(r.x1 - CELL / 2, r.y1 - CELL / 2, 0);
  const h = groundH(built, at.x, at.y);
  const cells: number[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const g = groundK(built, i, j);
      built.set(i, j, g + 1, B.Planks);
      built.set(i, j, g + 2, B.Log);
      cells.push(built.index(i, j, g + 1), built.index(i, j, g + 2));
    }
  }
  return { kind: 'chest', name: 'chest', pos: { x: at.x, y: at.y, h }, radius: 0.5, state: { items: [], common: true, cells } };
}

/**
 * The Full island's village places for `homes` houses, as fresh objects: `home 1` to `home N`, each round its house, then
 * the village square, the open green they stand round. Fixed per house count, so the setup can read them without
 * building the island.
 */
export function fullVillagePlaces(homes: number): Place[] {
  const slots = fullHouses(homes);
  const s = houseSize(slots.length);
  return [
    ...slots.map((slot, n) => place(`home ${n + 1}`, [], centre(slot.rect), s / 2,
      `A small wooden home in the village, with a bed, a table and a chest. Its door faces ${slot.door}.`)),
    place('village square', ['square', 'village'], { x: 3.5, y: 15 }, 6, 'An open green in the middle of the village, between the small houses.'),
  ];
}

/**
 * Adds the Full island's village to a generated version-1 island (world version 2), after its optional places and before
 * a police run's post, so the post's fit check sees it. It draws no random numbers. In order: each house, after clearing
 * any nature or loose item within 1 m of it (none on any island checked); the common chests, the same way; the places
 * (`home 1`..`home N` and the village square); the cabin's changes (its place is no longer "home", and its chest is
 * everyone's); and the ten spawn spots. Objects are numbered after every version-1 object of their kind. The doors come
 * after the post (`addFullDoors`).
 */
export function addFullVillage(gen: GeneratedWorld, homes: number): void {
  const built = new StructureGrid(gen.grid, (gen.structures ??= new Set()));
  const slots = fullHouses(homes);
  for (const [n, slot] of slots.entries()) {
    clearNature(gen, rectFootprint(slot.rect));
    for (const o of stampSmallHome(gen.grid, built, slot, n + 1)) addObject(gen, o);
  }
  for (const at of COMMON_CHESTS.full.slice(0, commonChestCount(slots.length))) {
    clearNature(gen, rectFootprint(chestRect(at)));
    addObject(gen, stampChest(built, at));
  }
  gen.places.push(...fullVillagePlaces(slots.length));
  const cabin = gen.places.find((p) => p.name === 'house');
  if (cabin) cabin.aliases = cabin.aliases.filter((a) => a !== 'home');
  const chest = gen.objects.find((o) => o.id === 'chest#1');
  if (chest) chest.state = { ...chest.state, items: [], common: true };
  gen.spawns = SPAWNS_V2.full.map((p) => ({ x: p.x, y: p.y, h: gen.grid.surfaceH(p.x, p.y) }));
}

/**
 * The door objects of a version-2 Full island (P4), last of all: the cabin's (its south wall, at x 14), every house's, and
 * the police post's (its north wall, 1.5 m in from its west corner) when there is one.
 */
export function addFullDoors(gen: GeneratedWorld, homes: number, post: Rect | null): void {
  addObject(gen, doorSpec(FULL.house, 'south', FULL.house.door.x, floorOf(gen.objects.find((o) => o.id === 'bed#1'), "the cabin's bed")));
  addHouseDoors(gen, fullHouses(homes));
  if (post) addObject(gen, doorSpec(post, 'north', post.x0 + 1.5, floorOf(gen.objects.find((o) => o.kind === 'police_desk'), 'police desk')));
}

/** What every Big home's place says on version 2 (Task 3.3): there are now two rows of them. */
const BIG_HOME_WORDS = 'A home on the village lanes, with a bed, a table and a chest.';
/** The back lane behind the first row of Big homes (y), and where the path from the square to the pier crosses it (x). */
const BACK_LANE_Y = 55.5;
const PIER_PATH_X = 15.75;

/**
 * The Big island's back lane (Task 3.3): from the path to the pier to the farthest door of homes 6 to `homes`, along the
 * back of the first row; null with five homes or fewer.
 */
export function bigBackLane(homes: number): XY[] | null {
  const doors = bigMoreHomes(homes).map(doorAlong);
  if (!doors.length) return null;
  return [{ x: Math.min(...doors, PIER_PATH_X), y: BACK_LANE_Y }, { x: Math.max(...doors, PIER_PATH_X), y: BACK_LANE_Y }];
}

/** The Big island's places for homes 6 to `homes` (Task 3.3), as fresh objects; homes 1 to 5 are among its own places. */
export function bigVillagePlaces(homes: number): Place[] {
  const slots = bigMoreHomes(homes);
  return slots.map((slot, n) => place(`home ${n + 6}`, [], centre(slot.rect), (slot.rect.x1 - slot.rect.x0) / 2, BIG_HOME_WORDS));
}

/**
 * Adds the Big island's version-2 village to a generated version-1 Big island (Task 3.3), after its optional places,
 * without drawing random numbers. Its five homes stay as they are, each gaining its area in its state. Homes 6 to
 * `homes` (`bigMoreHomes`) are small houses in a second row, after clearing nature and loose items within 1 m (none on
 * any island checked), with a back lane from the path to the pier to the farthest of their doors and a short path to each
 * door. Then the common chests by the square, the home places (every home on the village lanes), the ten spawn spots, and
 * the door objects: the town hall's, the police station's, the library's and the shop's (`BIG_DOORS`), then every home's.
 */
export function addBigVillage(gen: GeneratedWorld, homes: number): void {
  const built = new StructureGrid(gen.grid, (gen.structures ??= new Set()));
  const n = houseCount(homes);
  for (const o of gen.objects) if (o.kind === 'home') o.state = { ...o.state, area: { ...BIG.homes[Number(o.state.slot) - 1] } };
  const more = bigMoreHomes(n);
  for (const [i, slot] of more.entries()) {
    clearNature(gen, rectFootprint(slot.rect));
    for (const o of stampSmallHome(gen.grid, built, slot, BIG.homes.length + 1 + i)) addObject(gen, o);
  }
  const lane = bigBackLane(n);
  if (lane) {
    const doors = more.map(doorAlong);
    const paths = [lane, ...more.map((slot, i) => [{ x: doors[i], y: BACK_LANE_Y }, { x: doors[i], y: slot.rect.y0 }])];
    clearNature(gen, unionFootprint(...paths.map((p) => lineFootprint(p, PATH_HALF))));
    for (const p of paths) layPath(gen.grid, p, PATH_HALF);
  }
  for (const at of COMMON_CHESTS.big.slice(0, commonChestCount(n))) {
    clearNature(gen, rectFootprint(chestRect(at)));
    addObject(gen, stampChest(built, at));
  }
  for (const p of gen.places) if (/^home \d+$/.test(p.name)) p.description = BIG_HOME_WORDS;
  gen.places.push(...bigVillagePlaces(n));
  gen.spawns = SPAWNS_V2.big.map((p) => ({ x: p.x, y: p.y, h: gen.grid.surfaceH(p.x, p.y) }));
  for (const d of BIG_DOORS) {
    const at = doorPoint(d.area, d.side, d.at);
    addObject(gen, doorSpec(d.area, d.side, d.at, groundH(gen.grid, at.x, at.y)));          // the doorway's floor
  }
  addHouseDoors(gen, houseSlots('big', n));
}

/** The Classic island's house places for `homes` houses (Task 3.3), as fresh objects: `home 1` to `home N`. */
export function classicVillagePlaces(homes: number): Place[] {
  const slots = classicHouses(homes);
  return slots.map((slot, n) => place(`home ${n + 1}`, [], centre(slot.rect), (slot.rect.x1 - slot.rect.x0) / 2,
    `A small wooden home on the island, with a bed, a table and a chest. Its door faces ${slot.door}.`));
}

/**
 * Adds the Classic island's version-2 village to a generated version-1 Classic island (Task 3.3), without drawing random
 * numbers: a small house per agent (`classicHouses`) round the meadow, each after clearing nature and loose items within
 * 1 m (there are none: the island keeps its eight items and two palms); the common chests in the meadow; the house
 * places; the ten spawn spots; and each house's door object. No square of its own: the meadow is the middle.
 */
export function addClassicVillage(gen: GeneratedWorld, homes: number): void {
  const built = new StructureGrid(gen.grid, (gen.structures ??= new Set()));
  const slots = classicHouses(homes);
  for (const [n, slot] of slots.entries()) {
    clearNature(gen, rectFootprint(slot.rect));
    for (const o of stampSmallHome(gen.grid, built, slot, n + 1)) addObject(gen, o);
  }
  for (const at of COMMON_CHESTS.classic.slice(0, commonChestCount(slots.length))) {
    clearNature(gen, rectFootprint(chestRect(at)));
    addObject(gen, stampChest(built, at));
  }
  gen.places.push(...classicVillagePlaces(slots.length));
  gen.spawns = SPAWNS_V2.classic.map((p) => ({ x: p.x, y: p.y, h: gen.grid.standH(p.x, p.y) }));
  addHouseDoors(gen, slots);
}
