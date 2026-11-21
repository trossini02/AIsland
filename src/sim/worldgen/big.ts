import type { WorldConfig } from '../../shared/config';
import type { GeneratedWorld, Place } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { Rng } from '../rng';
import { BIG } from './bigLayout';
import { generateBigTerrain } from './bigTerrain';
import { Placer, Registry } from './features';
import { addBigVillage } from './houses';
import { addCounter, addOnsen, addPort, addSign, centre, place } from './places';
import { StructureGrid, groundH, stampCampfire, stampFlag, stampFlowers, stampPier } from './structures';
import { withoutTrack, type Rect } from './terrain';
import { stampVillage } from './village';

const SEED_SALT = 0x5eedb16;      // so feature draws don't reuse the terrain's noise seeds

// Laid out by hand on the south beach, clear of the path to the pier (x ≈ 3–9 there) and of the pier.
const UMBRELLAS: XY[] = [{ x: -36, y: 90 }, { x: -24, y: 94 }, { x: -12, y: 96 }, { x: 14, y: 96 }, { x: 26, y: 94 }, { x: 38, y: 90 }];
const PALMS: XY[] = [
  { x: -44, y: 86 }, { x: -40, y: 93 }, { x: -30, y: 97 }, { x: -18, y: 92 }, { x: -8, y: 99 },
  { x: 10, y: 99 }, { x: 20, y: 91 }, { x: 32, y: 97 }, { x: 46, y: 86 },
];
const FLAG_AT: XY = { x: BIG.mountain.c.x + 1.125, y: BIG.mountain.c.y - 1.125 };   // the lookout's north-east corner
const BALLS: XY[] = [{ x: 22, y: 26 }, { x: 34, y: 21 }];
export const SPAWNS: XY[] = [{ x: 22, y: 18 }, { x: 26, y: 18 }, { x: 30, y: 18 }, { x: 34, y: 18 }, { x: 28, y: 26 }];
const SEEDS_AT: XY = { x: -4, y: 40.75 };       // the first of the farm's seeds, just south of its ripe beds; the rest follow east
const SEED_COUNT = 5;
const TRACK_SPOT: XY = { x: 8.46, y: 76.55 };   // where the path to the pier crosses the track
// The optional places (Task 5.1, spec §11.2 and Ruling BF): the market is the shop, the onsen and the port at BIG's spots.
const COUNTER: Rect = { x0: 27, x1: 29, y0: 37.75, y1: 38.25 };   // centred on (28,38) in the shop, facing its north door
const MARKET_SIGN: XY = { x: 30, y: 33.25 };                      // beside the shop door, east of the path to it
const ONSEN_R = 3;
/** Where the port's two boats are moored, either side of the dock near its end (Task 5.3 moors a boat coming back to the port at a free one). */
export const BOATS: readonly XY[] = [{ x: 106, y: 7.5 }, { x: 106, y: 15.5 }];

/** The big rock and the balls, then shells on the beaches, stones round the mountain's foot, sticks in the forest and the farm's seeds. */
function scatterItems(at: Placer, rng: Rng): void {
  at.item('big_rock', BIG.bigRock);
  for (const b of BALLS) at.item('ball', b);
  at.scatterNature(rng, { shells: 20, stones: 16, sticks: 20 }, {
    box: { c: BIG.shore.c, half: BIG.shore.r }, port: BIG.port, mountain: BIG.mountain, onsen: BIG.onsen, cave: BIG.cave,
  });
  for (let n = 0; n < SEED_COUNT; n++) at.item('seed', { x: SEEDS_AT.x + n * 0.75, y: SEEDS_AT.y });
}

/**
 * Every named place on the Big island, as fresh objects. `track`: the island has its running track (world versions 1 and 2);
 * version 3's has none (Task TR, Ruling PF).
 */
export function bigPlaces(track = true): Place[] {
  const P = BIG.pier;
  return [
    place('square', ['plaza', 'village square'], centre(BIG.square), 10,
      'The paved village square, with the notice board in the middle and a well.'),
    place('town hall', [], centre(BIG.townHall), 4.5,
      'A big wooden hall north of the square, with benches and a lectern, where people can meet. Its door faces the square.'),
    place('police station', ['police'], centre(BIG.police), 5,
      'A stone building east of the square, with the police desk and a jail cell. Its door faces the square.'),
    place('library', [], centre(BIG.library), 5,
      'A wooden building west of the square, with shelves of books about the island: its map, its plants and fish, and its laws.'),
    place('shop', ['store'], centre(BIG.shop), 5, 'A wooden shop south of the square, empty for now.'),
    ...BIG.homes.map((r, k) => place(`home ${k + 1}`, [], centre(r), 3.5,
      'One of five homes in a row on the lane south of the village, with a bed, a table and a chest. Its door faces the lane.')),
    place('farm', ['fields'], centre(BIG.farm), 7, 'Twelve raised vegetable beds at the west end of the village, north of the home lane.'),
    place('lake', ['pond'], BIG.lake.c, 6, 'A freshwater lake west of the village, fed by the spring.'),
    place('spring', [], BIG.spring, 1.5, 'Where fresh water bubbles up at the foot of the mountain.'),
    place('stream', ['river'], BIG.stream[2], 10,
      'A shallow freshwater stream that runs from the spring through the lake and along the forest to the western sea.'),
    place('forest', ['woods'], BIG.forest.c, 22, 'A big wood of oak, pine and birch trees in the west, with berry bushes, mushrooms and fallen logs.'),
    place('mountain', [], BIG.mountain.c, BIG.mountain.baseR, 'The rocky mountain in the north, about 26 m high, with snow on top.'),
    place('mountain trail', ['trail'], BIG.mountain.trailStart, 2, 'A gravel trail that spirals up the mountain to the lookout.'),
    place('lookout', ['summit', 'peak', 'top', 'mountain top'], BIG.mountain.c, 1.5,
      'The flat, snowy top of the mountain, with a flag and a view over the whole island.'),
    place('cave', [], BIG.cave.mouth, 2.5, 'A tunnel into the west side of the mountain.'),
    place('meadow', [], BIG.meadow.c, BIG.meadow.r, 'An open field full of flowers, north-east of the village.'),
    place('big rock', [], BIG.bigRock, 1.5, 'A huge rock in the meadow.'),
    ...(track ? [place('running track', ['track'], TRACK_SPOT, 2,
      'A running track 1.5 m wide with a lane line: an open curve about 126 m long from the east of the island round to the south, between the village and the beach. This spot is where the path to the pier crosses it.')] : []),
    // Each beach is centred midway between the grass edge and the shore.
    place('south beach', [], { x: 0, y: 95 }, 10, 'The widest beach, with umbrellas, loungers, palm trees and the pier.'),
    place('north beach', [], { x: 0, y: -94 }, 3, 'A narrow strip of sand below the mountain.'),
    place('east beach', [], { x: 94, y: 0 }, 6, 'The sandy east shore of the island.'),
    place('west beach', [], { x: -94, y: 0 }, 6, 'The sandy west shore of the island.'),
    place('pier', ['jetty'], { x: (P.from.x + P.to.x) / 2, y: (P.from.y + P.to.y) / 2 }, 6.5,
      'A wooden pier that runs 13 m out to sea from the south beach.'),
    place('campfire', [], BIG.campfire, 2, 'A fire in a ring of stones, with two log seats, on the south-west beach.'),
    place('tide pools', ['rock pools'], BIG.tidePools, 3.5, 'Rocks and shallow pools of sea water on the north-east beach.'),
  ];
}

/**
 * Adds the optional places that are on to a generated Big island (Task 5.1, Ruling BF): the market is the village shop,
 * which gets its counter at (28,38), a "Market" sign by its door and the alias `market`; the onsen at the mountain's
 * east foot, where the trail keeps its gravel (Ruling CC); and the port, a dock with two boats. It draws no random
 * numbers, so the rest of the island is exactly a places-off one (Ruling EJ).
 */
export function addBigPlaces(gen: GeneratedWorld, on: WorldConfig['places']): void {
  const built = new StructureGrid(gen.grid, (gen.structures ??= new Set()));
  if (on.market) {
    addCounter(gen, built, COUNTER);
    addSign(gen, MARKET_SIGN, 'Market');
    const shop = gen.places.find((p) => p.name === 'shop')!;
    shop.aliases.push('market');
    shop.description = 'The village shop south of the square, now the market, with a counter where things are bought and sold. Its door faces the square.';
  }
  if (on.onsen) {
    addOnsen(gen, built, BIG.onsen.c, ONSEN_R,
      'A hot spring at the east foot of the mountain, beside the trail: a round pool of steaming hot water in a stone rim.');
  }
  if (on.port) addPort(gen, built, BIG.port, BOATS, 'A wooden dock on the east beach, with two boats moored near its end.');
}

/**
 * The Big island (spec §11.2): the terrain, the village and every other feature, object, loose
 * item, named place and spawn point. Deterministic per seed. The village, the beach furniture, the pier, the campfire
 * and the flag are stamped through a StructureGrid, so their cells are public property or, in a home, its owner's
 * (Ruling AV), and each structure object knows its own cells; trees, rocks and pools are nature. The optional `places`
 * (Task 5.1) are added last (addBigPlaces). `v2` (world version 2, Task 3.3): then the village grows to `v2.homes` homes
 * (five at least), each building gets its door object, and common chests stand by the square (`addBigVillage`). Without
 * it, the island is version 1's, byte for byte. `track` false (world version 3, Task TR, Ruling PF): no running track, so
 * no levelling or keeping clear for it, and no place of it.
 */
export function generateBig(seed: number, places: WorldConfig['places'], v2?: { homes: number }, track = true): GeneratedWorld {
  const grid = generateBigTerrain(seed, track);
  const master = new Rng(seed ^ SEED_SALT);
  const [forestRng, beachRng, poolRng, itemRng, flowerRng] = [0, 1, 2, 3, 4].map(() => new Rng(master.int(0, 0x7fffffff)));
  const reg = new Registry();
  const at = new Placer(grid, track ? BIG : withoutTrack(BIG), reg);
  const structures = new Set<number>();
  const built = new StructureGrid(grid, structures);

  at.plantForest(forestRng, { bushes: 30, mushroomPatches: 15, fallenLogs: 10 });
  for (const o of stampVillage(built)) reg.object(o);
  at.furnishBeach(beachRng, UMBRELLAS, PALMS, built);
  reg.object(built.own(() => stampPier(built, BIG.pier)));
  reg.object(built.own(() => stampCampfire(built, BIG.campfire, beachRng)));
  at.addTidePools(BIG.tidePools, poolRng);
  reg.object(built.own(() => stampFlag(built, FLAG_AT)));
  reg.object({ kind: 'cave', name: 'cave', pos: { ...BIG.cave.mouth, h: groundH(grid, BIG.cave.mouth.x, BIG.cave.mouth.y) }, radius: 1.5, state: {} });
  scatterItems(at, itemRng);
  stampFlowers(grid, (x, y) => {
    const p = { x, y };
    if (dist2(p, BIG.bigRock) <= 1.25) return 0;            // nothing poking through the big rock
    return dist2(p, BIG.meadow.c) <= BIG.meadow.r ? 0.25 : 0.02;
  }, flowerRng);

  const spawns = SPAWNS.map((s) => ({ x: s.x, y: s.y, h: grid.surfaceH(s.x, s.y) }));
  const gen: GeneratedWorld = {
    grid, objects: reg.objects, items: reg.items, places: bigPlaces(track), spawns, boundaryR: BIG.boundaryR, structures, skipped: reg.skipped,
  };
  addBigPlaces(gen, places);
  if (v2) addBigVillage(gen, v2.homes);
  return gen;
}
