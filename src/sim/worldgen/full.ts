import { B } from '../../shared/blocks';
import type { WorldConfig } from '../../shared/config';
import type { GeneratedWorld, Place } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { Rng } from '../rng';
import { CELL, type VoxelGrid } from '../voxels';
import { Placer, Registry } from './features';
import { addFullDoors, addFullVillage } from './houses';
import { FULL } from './layout';
import { addCounter, addOnsen, addPort, addSign, centre, clearNature, lineFootprint, place, rectFootprint, unionFootprint } from './places';
import {
  StructureGrid, groundH, groundK, layPath, stampCampfire, stampFlag, stampFlowers, stampFootbridge, stampGarden, stampHouse,
  stampMarketStall, stampNoticeBoard, stampPier, stampPolicePost, stampWell,
} from './structures';
import { FULL_TERRAIN, PATH_HALF, generateTerrain, withoutTrack, type Rect } from './terrain';

const SEED_SALT = 0x5eed1e55;     // so feature draws don't reuse the terrain's noise seeds
const FOOTBRIDGE_WIDTH = 1.5;     // Ruling N

// Laid out by hand on the south beach, clear of the pier and of the end of the house path at (8,44).
const UMBRELLAS: XY[] = [{ x: -14, y: 45 }, { x: -7, y: 46 }, { x: 5, y: 46 }, { x: 12, y: 45 }];
const PALMS: XY[] = [{ x: -20, y: 41 }, { x: -17, y: 46 }, { x: -10, y: 43 }, { x: 9, y: 48 }, { x: 17, y: 42 }, { x: 22, y: 43 }];
const FLAG_AT: XY = { x: FULL.mountain.c.x + 1.125, y: FULL.mountain.c.y - 1.125 };   // the lookout's north-east corner
const BALL_AT: XY = { x: 16, y: 7.5 };
export const SPAWNS: XY[] = [{ x: 13, y: 7.5 }, { x: 14, y: 7.5 }, { x: 15, y: 7.5 }, { x: 12, y: 7.5 }, { x: 17, y: 7.5 }];
const SEEDS_AT: XY = { x: 11.5, y: 12.75 };     // the first of the garden's seeds; the rest follow east in a row
const SEED_COUNT = 5;
const TRACK_SPOT: XY = { x: 10.1, y: 31.6 };    // where the south-beach path crosses the track
const TRACK_BRIDGE_REACH = 3;                   // m around FULL.bridge that hold the whole track-bridge deck
const POST_MARGIN = 1;                          // m of bare grass kept round the police post
const POST_SLOPE = 3;                           // cells the ground may rise across the post's footprint (it is levelled)
const FLOWERS: number[] = [B.FlowerRed, B.FlowerYellow, B.FlowerWhite];
// The optional places (Task 5.1), at the spec's spots (FULL.market, FULL.onsen, FULL.port).
const STALL: Rect = { x0: 20, x1: 24, y0: 13.5, y1: 17.5 };                 // the awning, inside the market
const COUNTER: Rect = { x0: 21.75, x1: 22.25, y0: 14.5, y1: 16.5 };         // centred on (22,15.5), facing the path from the west
export const MARKET_PATH: XY[] = [{ x: 12.67, y: 15.5 }, { x: 21, y: 15.5 }];      // off the house's path to the south beach, to the counter
const MARKET_SIGN: XY = { x: 19.25, y: 14.5 };                              // where the path comes into the market
const ONSEN_R = 2.5;
/** Where the port's two boats are moored, either side of the dock's end (Task 5.3 moors a boat coming back to the port at a free one). */
export const BOATS: readonly XY[] = [{ x: 55, y: 7 }, { x: 55, y: 11 }];

/** A police post's footprint and its jail cell. */
export type PostSpot = Rect & { cell: Rect };
/** The spot moved by (dx, dy) metres. */
const shifted = (r: PostSpot, dx: number, dy: number): PostSpot => ({
  x0: r.x0 + dx, x1: r.x1 + dx, y0: r.y0 + dy, y1: r.y1 + dy,
  cell: { x0: r.cell.x0 + dx, x1: r.cell.x1 + dx, y0: r.cell.y0 + dy, y1: r.cell.y1 + dy },
});
/**
 * Where a police run's post may stand, in order (Ruling DS): FULL.police, then two spare spots on the open grass near
 * it. The first that is clear is used; every seed swept so far takes the first.
 */
export const POST_SPOTS: readonly PostSpot[] = [FULL.police, shifted(FULL.police, 0, 7), shifted(FULL.police, 7, 3)];
/**
 * The post's spots on world version 2 (Ruling MN): version 1's spare spots lie under the village (homes 5 and 9; common
 * chest 1 and home 2), so its spares stand on the open grass east of the cabin, clear of the village at every house count
 * and of the market, the onsen and the port. The first is version 1's. The sweep checks that both spares fit on every seed
 * it sweeps for a police run with every place on, at every house count, on versions 2 and 3 (final review M3).
 */
export const POST_SPOTS_V2: readonly PostSpot[] = [FULL.police, shifted(FULL.police, 27, -8), shifted(FULL.police, 28, -17)];

/** The big rock and the ball, then shells on the beaches, stones round the mountain's foot, sticks in the forest and the garden's seeds. */
function scatterItems(at: Placer, rng: Rng): void {
  at.item('big_rock', FULL.bigRock);
  at.item('ball', BALL_AT);
  at.scatterNature(rng, { shells: 10, stones: 8, sticks: 10 }, {
    box: { c: { x: 0, y: 0 }, half: 52 }, port: FULL.port, mountain: FULL.mountain, onsen: FULL.onsen, cave: FULL.cave,
  });
  // Five seeds in a row just south of the garden beds, so a planter finds them without a search.
  for (let n = 0; n < SEED_COUNT; n++) at.item('seed', { x: SEEDS_AT.x + n * 0.75, y: SEEDS_AT.y });
}

/**
 * Every named place on the full island, as fresh objects. `track`: the island has its running track (world versions 1 and
 * 2), and the track's bridge over the stream; version 3's has neither (Task TR, Ruling PF).
 */
export function fullPlaces(track = true): Place[] {
  const H = FULL.house;
  const G = FULL.garden;
  const P = FULL.pier;
  return [
    place('house', ['home', 'cabin'], { x: (H.x0 + H.x1) / 2, y: (H.y0 + H.y1) / 2 }, 4.5,
      'A wooden cabin with a bed, a table, a chest, a fireplace and a desk. Its door faces south.'),
    place('garden', [], { x: (G.x0 + G.x1) / 2, y: (G.y0 + G.y1) / 2 }, 3, 'Four raised vegetable beds just south of the house.'),
    place('well', [], FULL.well, 1.5, 'A stone well with fresh water, east of the garden.'),
    place('pond', ['lake'], FULL.pond.c, 2.5, 'A small freshwater pond fed by the spring.'),
    place('spring', [], FULL.spring, 1.5, 'Where fresh water bubbles up at the foot of the mountain.'),
    place('stream', ['river'], FULL.stream[2], 10,
      'A shallow freshwater stream that runs from the spring through the pond and the forest to the western sea.'),
    place('forest', ['woods'], FULL.forest.c, 12, 'Oak, pine and birch trees, with berry bushes, mushrooms and fallen logs.'),
    place('mountain', [], FULL.mountain.c, FULL.mountain.baseR, 'The rocky mountain in the north, about 15 m high, with snow on top.'),
    place('mountain trail', ['trail'], FULL.mountain.trailStart, 2, 'A gravel trail that spirals up the mountain to the lookout.'),
    place('lookout', ['summit', 'peak', 'top', 'mountain top'], FULL.mountain.c, 1.5,
      'The flat, snowy top of the mountain, with a flag and a view over the whole island.'),
    place('cave', [], FULL.cave.mouth, 2.5, 'A short tunnel into the west side of the mountain.'),
    place('meadow', ['field'], FULL.meadow.c, FULL.meadow.r, 'An open field full of flowers, east of the mountain.'),
    place('big rock', [], FULL.bigRock, 1.5, 'A huge rock in the meadow.'),
    ...(track ? [
      place('running track', ['track'], TRACK_SPOT, 2,
        'A running loop 226 m round and 1.5 m wide, with a lane line, circling the middle of the island. This spot is where the path to the south beach crosses it.'),
      place('bridge', [], FULL.bridge, 1.5, 'A plank bridge in the west, where the running track crosses the stream.'),
    ] : []),
    // Each beach is centred midway between the grass edge and the shore.
    place('south beach', [], { x: 0, y: 45.5 }, 8, 'The widest beach, with umbrellas, loungers, palm trees and the pier.'),
    place('north beach', [], { x: 0, y: -47 }, 4, 'A narrow strip of sand below the mountain.'),
    place('east beach', [], { x: 46, y: 0 }, 5, 'The sandy east shore of the island.'),
    place('west beach', [], { x: -46, y: 0 }, 5, 'The sandy west shore of the island.'),
    place('pier', ['jetty'], { x: (P.from.x + P.to.x) / 2, y: (P.from.y + P.to.y) / 2 }, 5,
      'A wooden pier that runs 10 m out to sea from the south beach.'),
    place('campfire', [], FULL.campfire, 2, 'A fire in a ring of stones, with two log seats, on the south-west beach.'),
    place('tide pools', ['rock pools'], FULL.tidePools, 3.5, 'Rocks and shallow pools of sea water on the north-east beach.'),
  ];
}

/** The police post's place, named like the Big island's station so "police" finds either. */
function postPlace(r: Rect): Place {
  return {
    name: 'police post', aliases: ['police', 'police station'], center: { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 }, radius: 3,
    description: 'A small stone police post with a desk where crimes are reported, and a jail cell. Its door faces north.',
  };
}

/** How far (across, metres) p lies outside the rectangle; 0 inside. */
const outside = (p: XY, r: Rect): number => Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.y0 - p.y, 0, p.y - r.y1));

/**
 * True when the post fits on `r` without cutting anything (Ruling DS): no object or item within POST_MARGIN of it, and
 * every column in it and round it bare grass with nothing but flowers on it (no house, path, track, tree, bush, rock or
 * water), sloping no more than POST_SLOPE cells across the footprint.
 */
export function postFits(gen: GeneratedWorld, r: Rect): boolean {
  const { grid } = gen;
  if (gen.objects.some((o) => outside(o.pos, r) < o.radius + POST_MARGIN) || gen.items.some((it) => outside(it.pos, r) < POST_MARGIN)) return false;
  const [i0, j0] = grid.cellOf(r.x0 - POST_MARGIN + CELL / 2, r.y0 - POST_MARGIN + CELL / 2, 0);
  const [i1, j1] = grid.cellOf(r.x1 + POST_MARGIN - CELL / 2, r.y1 + POST_MARGIN - CELL / 2, 0);
  let [lo, hi] = [Infinity, -Infinity];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const g = groundK(grid, i, j);
      if (grid.get(i, j, g) !== B.Grass) return false;
      for (let k = g + 1; k < grid.dims.nh; k++) {
        const b = grid.get(i, j, k);
        if (b !== B.Air && !FLOWERS.includes(b)) return false;
      }
      const c = grid.centerOf(i, j, g);
      if (outside(c, r) === 0) [lo, hi] = [Math.min(lo, g), Math.max(hi, g)];
    }
  }
  return hi - lo <= POST_SLOPE;
}

/**
 * Adds the police post to a generated Full island (a police run's, Task 4.6), on the first of `spots` where it fits:
 * its desk and jail cell (numbered after any objects of their kind) and its place. It draws no random numbers, so the
 * rest of the island stays exactly as generated (Ruling DS). Where no spot fits, the island has no post and
 * `skipped` says so (Ruling CM: generation never throws). Returns the spot used, or null.
 */
export function addPolicePost(gen: GeneratedWorld, spots: readonly PostSpot[] = POST_SPOTS): PostSpot | null {
  const spot = spots.find((r) => postFits(gen, r)) ?? null;
  if (!spot) {
    (gen.skipped ??= []).push('the police post');
    return null;
  }
  const built = new StructureGrid(gen.grid, (gen.structures ??= new Set()));
  for (const o of stampPolicePost(gen.grid, built, spot, spot.cell)) {
    gen.objects.push({ id: `${o.kind}#${gen.objects.filter((x) => x.kind === o.kind).length + 1}`, ...o });
  }
  gen.places.push(postPlace(spot));
  return spot;
}

/**
 * Adds the optional places that are on to a generated Full island (Task 5.1): the market (a stall with its counter and a
 * "Market" sign, and a path from the house's path to it), the onsen and the port with its two boats, each with its
 * place. Like the police post it draws no random numbers, so the rest of the island is exactly a places-off one
 * (Ruling EJ); the places' spots are fixed, and any nature or loose item there is cleared first.
 */
export function addFullPlaces(gen: GeneratedWorld, on: WorldConfig['places']): void {
  const built = new StructureGrid(gen.grid, (gen.structures ??= new Set()));
  if (on.market) {
    clearNature(gen, unionFootprint(rectFootprint(FULL.market), lineFootprint(MARKET_PATH, PATH_HALF)));
    layPath(gen.grid, MARKET_PATH, PATH_HALF);
    stampMarketStall(gen.grid, built, FULL.market, STALL);
    addCounter(gen, built, COUNTER);
    addSign(gen, MARKET_SIGN, 'Market');
    gen.places.push(place('market', ['shop', 'stall'], centre(FULL.market), 3.5,
      'A market stall under a cloth awning south-east of the house, with a counter where things are bought and sold.'));
  }
  if (on.onsen) {
    addOnsen(gen, built, FULL.onsen.c, ONSEN_R,
      'A hot spring at the foot of the mountain, north of the cave: a round pool of steaming hot water in a stone rim.');
  }
  if (on.port) addPort(gen, built, FULL.port, BOATS, 'A wooden dock on the east beach, with two boats moored at its end.');
}

/**
 * The deck of the plank bridge the running track crosses the stream on (Ruling AV: a public structure, and part of the
 * track): the terrain generator lays it, and it lays Planks nowhere else, so it is every Planks cell near the bridge.
 */
function trackBridgeDeck(grid: VoxelGrid): Set<number> {
  const deck = new Set<number>();
  const r = TRACK_BRIDGE_REACH;
  const [i0, j0] = grid.cellOf(FULL.bridge.x - r, FULL.bridge.y - r, 0);
  const [i1, j1] = grid.cellOf(FULL.bridge.x + r, FULL.bridge.y + r, 0);
  for (let k = 0; k < grid.dims.nh; k++) {
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (grid.get(i, j, k) === B.Planks) deck.add(grid.index(i, j, k));
  }
  return deck;
}

/**
 * The full island: the terrain plus every feature, object, loose item, named place and spawn
 * point. Deterministic per seed.
 * The man-made structures (the track bridge, the footbridge, the house, the garden, the well, the
 * board, the beach furniture, the pier, the campfire and the flag) are the island's public property
 * (Ruling AV): stamped through a StructureGrid, each object with its own cells. Trees, rocks and pools
 * are nature. The optional `places` (the market, onsen and port, Task 5.1) and then, for a police run (`police`), the
 * police post (Task 4.6) are stamped after everything else without drawing on the seed's random numbers, so the rest
 * of the island is exactly a places-off, laws-only one (Rulings DS and EJ); the post's fit check sees the places.
 * `v2` (world version 2, Task 3.2): the village of `v2.homes` small houses is added after the places and before the post
 * (`addFullVillage`), so the post's fit check sees it too, and every building's door object after the post. Without it,
 * the island is version 1's, byte for byte. `track` false (world version 3, Task TR, Ruling PF): no running track, so no
 * levelling or keeping clear for it, no track bridge and no bridge object, and none of their places; nothing needs the
 * track's bridge to cross the stream (the pond-to-forest footbridge stays, and the stream starts at the spring).
 */
export function generateFull(seed: number, places: WorldConfig['places'], police = false, v2?: { homes: number }, track = true): GeneratedWorld {
  const grid = generateTerrain(seed, track ? FULL_TERRAIN : withoutTrack(FULL_TERRAIN));
  const master = new Rng(seed ^ SEED_SALT);
  const [forestRng, beachRng, poolRng, itemRng, flowerRng] = [0, 1, 2, 3, 4].map(() => new Rng(master.int(0, 0x7fffffff)));
  const reg = new Registry();
  const at = new Placer(grid, track ? FULL : withoutTrack(FULL), reg);
  const trackBridge = track ? trackBridgeDeck(grid) : new Set<number>();
  const structures = new Set<number>(trackBridge);
  const built = new StructureGrid(grid, structures);

  stampFootbridge(built, FULL.paths[3], FOOTBRIDGE_WIDTH, FULL.stream);
  at.plantForest(forestRng, { bushes: 12, mushroomPatches: 6, fallenLogs: 4 });
  for (const o of stampHouse(built, FULL.house)) reg.object(o);
  for (const o of stampGarden(built, FULL.garden)) reg.object(o);
  reg.object(built.own(() => stampWell(built, FULL.well)));
  reg.object(built.own(() => stampNoticeBoard(built, FULL.board)));
  at.furnishBeach(beachRng, UMBRELLAS, PALMS, built);
  reg.object(built.own(() => stampPier(built, FULL.pier)));
  reg.object(built.own(() => stampCampfire(built, FULL.campfire, beachRng)));
  at.addTidePools(FULL.tidePools, poolRng);
  reg.object(built.own(() => stampFlag(built, FLAG_AT)));
  if (track) {
    reg.object({
      kind: 'bridge', name: 'bridge', pos: { ...FULL.bridge, h: grid.surfaceH(FULL.bridge.x, FULL.bridge.y) }, radius: 1.25,
      state: { cells: [...trackBridge] },
    });
  }
  reg.object({ kind: 'cave', name: 'cave', pos: { ...FULL.cave.mouth, h: groundH(grid, FULL.cave.mouth.x, FULL.cave.mouth.y) }, radius: 1.5, state: {} });
  scatterItems(at, itemRng);
  stampFlowers(grid, (x, y) => {
    const p = { x, y };
    if (dist2(p, FULL.bigRock) <= 1.25) return 0;            // nothing poking through the big rock
    return dist2(p, FULL.meadow.c) <= FULL.meadow.r ? 0.25 : 0.02;
  }, flowerRng);

  const spawns = SPAWNS.map((s) => ({ x: s.x, y: s.y, h: grid.surfaceH(s.x, s.y) }));
  const gen: GeneratedWorld = {
    grid, objects: reg.objects, items: reg.items, places: fullPlaces(track), spawns, boundaryR: FULL.boundaryR, structures,
    ...(track ? { trackBridge } : {}), skipped: reg.skipped,
  };
  addFullPlaces(gen, places);
  if (v2) addFullVillage(gen, v2.homes);
  const post = police ? addPolicePost(gen, v2 ? POST_SPOTS_V2 : POST_SPOTS) : null;
  if (v2) addFullDoors(gen, v2.homes, post);
  return gen;
}
