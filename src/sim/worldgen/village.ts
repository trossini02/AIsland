import { B } from '../../shared/blocks';
import type { XY } from '../../shared/geometry';
import { CELL, type VoxelGrid } from '../voxels';
import { BIG } from './bigLayout';
import {
  groundK, stampBuilding, stampGardenBeds, stampJailCell, stampNoticeBoard, stampWell, type Building, type ObjectSpec, type Side, type StructureGrid,
} from './structures';
import type { Rect } from './terrain';

// The Big island's village (spec §11.2), in map metres. Furniture is placed in metres from each
// building's north-west corner, in levels (0.25 m) above its floor.

/** The books on every library shelf (Task 4.3 reads them). */
export const LIBRARY_BOOKS = ['Map of the island', 'Plants and fish of the island', 'The laws of the island'];
/** A home's nameplate until the run gives the home to its agent (Task 4.3). */
export const NAMEPLATE_PLACEHOLDER = 'A home';

const BOOK_BLOCKS = [B.Roof, B.Cloth, B.Log];
const FARM_BED = 2;                                  // farm beds are 2 m square
const FARM_RIPE = 2;                                 // Ruling CA: the first two start ripe
// North-west corners of the 12 farm beds, by columns from the east (nearest the village), each north to south.
const FARM_BEDS: XY[] = [-2.5, -6, -9.5, -13].flatMap((x) => [29, 33, 37].map((y) => ({ x, y })));

const centre = (r: Rect): XY => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

/** A building's door: its wall, and its centre along it in map metres (x on a north or south wall, y on a west or east one). */
export interface BuildingDoor { area: Rect; side: Side; at: number }
const HALL_DOOR: BuildingDoor = { area: BIG.townHall, side: 'south', at: 28 };
const POLICE_DOOR: BuildingDoor = { area: BIG.police, side: 'west', at: 21 };
const LIBRARY_DOOR: BuildingDoor = { area: BIG.library, side: 'east', at: 21 };
const SHOP_DOOR: BuildingDoor = { area: BIG.shop, side: 'north', at: 28 };
/** The doors of the village's buildings but the homes, each facing the square: world version 2 gives each a door object (Task 3.3). */
export const BIG_DOORS: readonly BuildingDoor[] = [HALL_DOOR, POLICE_DOOR, LIBRARY_DOOR, SHOP_DOOR];
const doorOf = (d: BuildingDoor) => ({ side: d.side, at: d.at });

/** Paves the square with stone brick, level with the ground. */
function paveSquare(grid: VoxelGrid): void {
  const S = BIG.square;
  const [i0, j0] = grid.cellOf(S.x0 + CELL / 2, S.y0 + CELL / 2, 0);
  const [i1, j1] = grid.cellOf(S.x1 - CELL / 2, S.y1 - CELL / 2, 0);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) grid.set(i, j, groundK(grid, i, j), B.StoneBrick);
}

/** A bench 0.5 m deep from x0 to x1 at dy y0: a seat at level 2 on legs at both ends. */
function bench(b: Building, x0: number, x1: number, y0: number): void {
  b.put(x0, x1, y0, y0 + 0.5, 2, 2, B.Planks);
  for (const x of [x0, x1 - CELL]) b.put(x, x + CELL, y0, y0 + 0.5, 1, 1, B.Planks);
}

/** The town hall: a meeting room with a lectern at the north wall and benches either side of a wide aisle from the south door. */
function townHall(grid: VoxelGrid): ObjectSpec[] {
  const r = BIG.townHall;
  const hall = stampBuilding(grid, {
    rect: r, door: doorOf(HALL_DOOR),
    windows: [
      ...[2, 5.5, 9.5, 13].map((from) => ({ side: 'north' as const, from })),
      ...[2, 5, 10, 13].map((from) => ({ side: 'south' as const, from })),
      { side: 'west', from: 4 }, { side: 'east', from: 4 },
    ],
  });
  for (const y of [4, 6]) for (const x of [1.5, 10.5]) bench(hall, x, x + 4, y);
  hall.put(7.75, 8.25, 0.75, 1.25, 1, 4, B.Planks);            // the lectern
  // The hall is too big to list its cells: its blocks are the structure cells in its rectangle (Task 4.4).
  return [{ kind: 'town_hall', name: 'town hall', pos: hall.at(8, 4.5), radius: 4.5, state: { area: { ...r } } }];
}

/**
 * The police station, built of stone brick, with its door in the west wall and a desk by the north
 * wall. The jail cell fills the south-east corner (stampJailCell: stone walls with a barred gap facing the room).
 */
function policeStation(grid: VoxelGrid): ObjectSpec[] {
  const r = BIG.police;
  const station = stampBuilding(grid, {
    rect: r, door: doorOf(POLICE_DOOR), wall: B.StoneBrick,
    windows: [
      { side: 'north', from: 2 }, { side: 'north', from: 6.5 }, { side: 'south', from: 2 },
      { side: 'west', from: 2 }, { side: 'west', from: 9 }, { side: 'east', from: 2 },
    ],
  });
  const cell = stampJailCell(station, r, r.cell);
  station.table(2, 3.5, 2, 2.75);                                         // the desk,
  station.put(2.5, 2.75, 3.25, 3.5, 1, 2, B.Planks);                      // and its stool
  return [
    { kind: 'police_desk', name: 'police desk', pos: station.at(2.75, 2.375), radius: 0.75, state: { cells: station.cells(2, 3.5, 2, 2.75, 1, 3) } },
    cell,
  ];
}

/**
 * The library, with its door in the east wall and three free-standing bookshelves running east-west
 * in the west half: plank frames 2.25 m tall (above the 2 m an agent can climb, so a walk to a shelf
 * ends beside it, not on top), with three rows of books on each side.
 */
function library(grid: VoxelGrid): ObjectSpec[] {
  const r = BIG.library;
  const lib = stampBuilding(grid, {
    rect: r, door: doorOf(LIBRARY_DOOR),
    windows: [
      { side: 'west', from: 2 }, { side: 'west', from: 9 }, { side: 'east', from: 2 }, { side: 'east', from: 9 },
      { side: 'north', from: 4 }, { side: 'south', from: 4 },
    ],
  });
  return [2.5, 5.75, 9].map((y) => {
    lib.put(1, 5, y, y + 0.5, 1, 9, B.Planks);
    for (const level of [2, 3, 5, 6, 8]) {
      for (let x = 1.25, n = level; x < 4.75; x += CELL, n++) lib.put(x, x + CELL, y, y + 0.5, level, level, BOOK_BLOCKS[n % BOOK_BLOCKS.length]);
    }
    return {
      kind: 'library_shelf', name: 'bookshelf', pos: lib.at(3, y + 0.25), radius: 2,
      state: { books: [...LIBRARY_BOOKS], cells: lib.cells(1, 5, y, y + 0.5, 1, 9) },
    };
  });
}

/** The shop, with its door in the north wall, facing the square. It stays empty until the market comes (Stage 5). */
function shop(grid: VoxelGrid): void {
  stampBuilding(grid, {
    rect: BIG.shop, door: doorOf(SHOP_DOOR),
    windows: [
      { side: 'north', from: 2 }, { side: 'north', from: 11 },
      { side: 'south', from: 3 }, { side: 'south', from: 6.5 }, { side: 'south', from: 10 },
      { side: 'west', from: 3.5 }, { side: 'east', from: 3.5 },
    ],
  });
}

/**
 * Home `slot` (1–5) on BIG.homes[slot − 1], 7 m square, with its door in the middle of the north wall
 * facing the lane, a cloth nameplate on the wall beside the door, a bed (south-west), a table with
 * two stools and a chest (south-east). The home and its nameplate have no owner until the run starts
 * (Homes.assign, Task 4.3, which also keeps the invitations). The bed, table, chest and nameplate carry their cells
 * (`state.cells`), which go when one is smashed (Task 4.4).
 */
function home(grid: VoxelGrid, slot: number): ObjectSpec[] {
  const r = BIG.homes[slot - 1];
  const door = (r.x0 + r.x1) / 2;
  const h = stampBuilding(grid, {
    rect: r, door: { side: 'north', at: door },
    windows: [{ side: 'north', from: 1 }, { side: 'south', from: 3 }, { side: 'west', from: 2.5 }, { side: 'east', from: 2.5 }],
  });
  h.put(4.5, 5.5, 0, CELL, 6, 7, B.Cloth);                    // the nameplate, at eye height
  h.put(0.25, 1.25, 4.75, 6.75, 1, 1, B.Planks);              // bed: frame,
  h.put(0.25, 1.25, 4.75, 6.75, 2, 2, B.Cloth);               // mattress,
  h.put(0.25, 1.25, 6.5, 6.75, 2, 3, B.Planks);               // headboard,
  h.put(0.25, 1.25, 6, 6.5, 3, 3, B.Cloth);                   // and pillow
  h.table(4.5, 5.5, 3, 4);
  h.put(4, 4.25, 3.25, 3.5, 1, 2, B.Planks);                  // stools either side
  h.put(5.75, 6, 3.5, 3.75, 1, 2, B.Planks);
  h.put(5.25, 6, 6.25, 6.75, 1, 1, B.Planks);                 // chest, with a darker lid
  h.put(5.25, 6, 6.25, 6.75, 2, 2, B.Log);
  return [
    { kind: 'home', name: `home ${slot}`, pos: { ...centre(r), h: h.floorH }, radius: 3.5, state: { slot, owner: null } },
    { kind: 'bed', name: 'bed', pos: h.at(0.75, 5.75), radius: 1, state: { cells: h.cells(0.25, 1.25, 4.75, 6.75, 1, 3) } },
    { kind: 'table', name: 'table', pos: h.at(5, 3.5), radius: 0.75, state: { cells: h.cells(4.5, 5.5, 3, 4, 1, 3) } },
    { kind: 'chest', name: 'chest', pos: h.at(5.625, 6.5), radius: 0.5, state: { items: [], cells: h.cells(5.25, 6, 6.25, 6.75, 1, 2) } },
    {
      kind: 'nameplate', name: 'nameplate', pos: { x: door + 1.5, y: r.y0 - CELL, h: h.floorH }, radius: 0.5,
      state: { text: NAMEPLATE_PLACEHOLDER, cells: h.cells(4.5, 5.5, 0, CELL, 6, 7) },
    },
  ];
}

/**
 * The village: the paved square with its notice board and well, the town hall, the police station,
 * the library, the shop, five homes and the farm. Returns its objects, homes in slot order. Stamped
 * through a StructureGrid: every structure object carries its own cells (`state.cells`), or, for the
 * town hall, its rectangle (`state.area`), so smash breaks it a block at a time (Task 4.4).
 */
export function stampVillage(grid: StructureGrid): ObjectSpec[] {
  paveSquare(grid);
  const objects: ObjectSpec[] = [grid.own(() => stampNoticeBoard(grid, BIG.board)), grid.own(() => stampWell(grid, BIG.well))];
  objects.push(...townHall(grid), ...policeStation(grid), ...library(grid));
  shop(grid);
  for (let slot = 1; slot <= BIG.homes.length; slot++) objects.push(...home(grid, slot));
  objects.push(...stampGardenBeds(grid, FARM_BEDS, FARM_BED, FARM_RIPE));
  return objects;
}
