import { describe, expect, it } from 'vitest';
import { B, isLiquid } from '../../shared/blocks';
import { ALL_ILLEGAL, bigWorld, classicWorld, fullWorld, type WorldConfig } from '../../shared/config';
import type { GeneratedWorld, WorldObject } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { bedside } from '../beds';
import { NavGrid } from '../nav';
import { World } from '../world';
import { generateBig } from './big';
import { generateClassic } from './classic';
import { POST_SPOTS, POST_SPOTS_V2, generateFull, postFits } from './full';
import { commonChestCount } from './houses';
import { generateWorld } from './index';
import { BIG } from './bigLayout';
import { FULL } from './layout';
import { TREE_REACH, type Side, type TreeKind } from './structures';
import { TrackShape, type Rect } from './terrain';

const PLACES = { market: false, onsen: false, port: false };
const ALL_PLACES = { market: true, onsen: true, port: true };
const POLICE = { enforcement: 'police', officer: 'agent-1', illegal: { theft: true, violence: true, arson_vandalism: true, trespassing: true } };
type Kind = 'classic' | 'full' | 'big' | 'full-police' | 'full-places' | 'big-places';
/**
 * 'full-police': a Full island for a police run, which has the police post (Ruling DS). 'full-places' and 'big-places':
 * an island with the market, the onsen and the port (Task 5.1, Ruling EJ); the Full one is a police run's too, so the
 * sweep also covers the post's fit check seeing the places.
 */
const cfg = (kind: Kind, seed: number) => {
  const island = kind.startsWith('full') ? 'full' : kind.startsWith('big') ? 'big' : 'classic';
  const places = kind.endsWith('-places') ? ALL_PLACES : PLACES;
  const police = kind === 'full-police' || kind === 'full-places';
  return (police ? { island, seed, places, law: POLICE } : { island, seed, places }) as Parameters<typeof generateWorld>[0];
};
/** What a place may replace without cutting anything (Ruling EJ): air, the ground's own blocks and flowers. */
const TERRAIN: number[] = [B.Air, B.Grass, B.Dirt, B.Sand, B.Stone, B.Rock, B.FlowerRed, B.FlowerYellow, B.FlowerWhite];

function count(w: GeneratedWorld, kind: string): number {
  return w.objects.filter((o) => o.kind === kind).length;
}

/** What every island of that kind must have, cheap to check. Returns the first thing missing, or null. */
function missing(kind: Kind, w: GeneratedWorld): string | null {
  if (w.spawns.length !== 5) return 'spawns';
  if (kind === 'classic') return count(w, 'palm') === 2 ? null : 'palms';
  const island = kind.startsWith('full') ? 'full' : 'big';
  if ((kind === 'full-police' || kind === 'full-places') && (count(w, 'police_desk') !== 1 || count(w, 'jail_cell') !== 1)) return 'the police post';
  if (kind.endsWith('-places') && (count(w, 'market_counter') !== 1 || count(w, 'onsen_pool') !== 1 || count(w, 'boat') !== 2)) return 'a place';
  // Every count the generators ask for (see full.ts and big.ts): nothing may be skipped for lack of room.
  const want: [string, number][] = island === 'full'
    ? [['tree', 70], ['bush', 12], ['mushroom_patch', 6], ['fallen_log', 4], ['tide_pool', 3]]
    : [['tree', BIG.forest.trees], ['bush', 30], ['mushroom_patch', 15], ['fallen_log', 10], ['tide_pool', 3]];
  for (const [kind, n] of want) if (count(w, kind) < n) return `${kind} (${count(w, kind)} of ${n})`;
  const items: [string, number][] = island === 'full' ? [['shell', 10], ['stone', 8], ['stick', 10]] : [['shell', 20], ['stone', 16], ['stick', 20]];
  for (const [kind, n] of items) {
    const have = w.items.filter((i) => i.kind === kind).length;
    if (have < n) return `${kind} (${have} of ${n})`;
  }
  // Boulders are not registered objects, so the generator lists anything it had to leave out.
  if (!w.skipped || w.skipped.length) return `skipped ${JSON.stringify(w.skipped)}`;
  return null;
}

/**
 * Ruling EJ: the places cut nothing. Every object and item of the same seed's places-off island is still there as it
 * was, and every cell that differs held only terrain, air or a flower (never a structure, the track, a path or the
 * mountain trail). Returns the first thing cut, or null.
 */
function cut(off: GeneratedWorld, on: GeneratedWorld): string | null {
  const now = new Map([...on.objects, ...on.items].map((o) => [o.id, JSON.stringify(o)]));
  for (const o of [...off.objects, ...off.items]) if (now.get(o.id) !== JSON.stringify(o)) return o.id;
  if (on.items.length !== off.items.length) return 'an item';
  const [a, b] = [off.grid.data, on.grid.data];
  for (let c = 0; c < a.length; c++) {
    if (a[c] !== b[c] && (!TERRAIN.includes(a[c]) || off.structures?.has(c))) return `block ${a[c]} at cell ${c}`;
  }
  return null;
}

function sweep(kind: Kind, seeds: number[]): string[] {
  const bad: string[] = [];
  for (const seed of seeds) {
    try {
      const w = generateWorld(cfg(kind, seed));
      const m = missing(kind, w);
      if (m) bad.push(`${seed}: missing ${m}`);
      const c = kind.endsWith('-places') ? cut(generateWorld({ ...cfg(kind, seed), places: PLACES }), w) : null;
      if (c) bad.push(`${seed}: cut ${c}`);
    } catch (e) {
      bad.push(`${seed}: ${(e as Error).message}`);
    }
  }
  return bad;
}
// Generating an island costs ~0.35 s (Full, with or without the police post or the places), ~0.12 s (Classic) and
// ~1.3 s (Big), nearly all of it terrain; a places seed builds its island twice, with and without them (~0.8 s Full,
// ~2.9 s Big). A default run keeps to a sample (Full 20 and Full police runs 20, each plus the 15 seeds that used to
// throw; Full with places 10 plus 5 of those; Classic 30; Big 2; Big with places 1) that takes ~45 s; `npm run sweep`
// runs Full 500, Full police runs 500, Full with places 300 (all three plus the 15), Classic 500, Big 30 and Big with
// places 30 (~10 min; part of the final verification).
const FULL_SWEEP = process.env.SWEEP === 'full';
const [FULL_N, CLASSIC_N, BIG_N, POLICE_N, FULL_PLACES_N, BIG_PLACES_N] = FULL_SWEEP ? [500, 500, 30, 500, 300, 30] : [20, 30, 2, 20, 10, 1];
const seeds = (n: number) => Array.from({ length: n }, (_, k) => Math.imul(k + 1, 2654435761) >>> 1);
// Seeds that threw before Task CM.
const WAS_BROKEN = { full: [
  879813057,1827500113,1616401050,49832778,1331338725,197759303,1718615642,852637941,180298698,880889270,447900419,1535767908,1877332891,1637982499,698041536,
] as number[], classic: [] as number[], big: [] as number[] };

describe('world generation never throws', () => {
  it('Full: seeds that used to throw, and a sample', () => {
    expect(sweep('full', [...WAS_BROKEN.full, ...seeds(FULL_N)])).toEqual([]);
  }, 900_000);
  it('Full: what the fallbacks place still keeps off the track (Ruling D) and out of the sea', () => {
    const track = new TrackShape(FULL.track);
    for (const seed of WAS_BROKEN.full.slice(0, 4)) {
      const w = generateWorld(cfg('full', seed));
      for (const o of w.objects.filter((x) => ['tree', 'bush', 'mushroom_patch', 'fallen_log', 'tide_pool'].includes(x.kind))) {
        expect(track.dist(o.pos.x, o.pos.y) - o.radius, `${seed} ${o.id}`).toBeGreaterThan(FULL.track.width / 2 + 0.5);
      }
      for (const o of w.objects.filter((x) => x.kind === 'tide_pool')) expect(o.pos.h, `${seed} ${o.id}`).toBeGreaterThan(0);
    }
  }, 60_000);
  it('Full, police runs: the police post stands on every seed (Ruling DS), with the seeds that used to throw', () => {
    expect(sweep('full-police', [...WAS_BROKEN.full, ...seeds(POLICE_N)])).toEqual([]);
  }, 900_000);
  it('Full with every place on, police runs: the market, onsen, port and police post stand on every seed, and the places cut nothing (Ruling EJ)', () => {
    expect(sweep('full-places', [...WAS_BROKEN.full.slice(0, FULL_SWEEP ? undefined : 5), ...seeds(FULL_PLACES_N)])).toEqual([]);
  }, 900_000);
  it('Classic: a sample', () => {
    expect(sweep('classic', [...WAS_BROKEN.classic, ...seeds(CLASSIC_N)])).toEqual([]);
  }, 900_000);
  it('Big: a sample', () => {
    expect(sweep('big', [...WAS_BROKEN.big, ...seeds(BIG_N)])).toEqual([]);
  }, 900_000);
  it('Big with every place on: the market, onsen and port stand on every seed and cut nothing (Ruling EJ)', () => {
    expect(sweep('big-places', [...WAS_BROKEN.big, ...seeds(BIG_PLACES_N)])).toEqual([]);
  }, 900_000);
});

// Task 3.3: world version 2, each island with one house, the largest count of each size (4 roomy, 7 medium, 10 small, so
// every house spot is built) and the presets' five. Each seed's version 1 is built once; every count is checked against it.
type V2Kind = 'full-v2' | 'full-police-v2' | 'big-v2' | 'classic-v2';
const HOUSE_COUNTS = [1, 4, 5, 7, 10];
const NATURE: string[] = ['tree', 'bush', 'mushroom_patch', 'fallen_log', 'palm', 'tide_pool'];
const OUT: Record<Side, [number, number]> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const inRect = (p: XY, r: Rect): boolean => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
const middle = (r: Rect): XY => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

/**
 * A version-`worldgenVersion` island of that kind with `homes` houses. 'full-police-v2' (Review Focus 2) and 'big-v2' have
 * every place on, so the village is swept beside the market, the onsen and the port; the police run's post must keep its
 * first spot.
 */
function v2Config(kind: V2Kind, seed: number, homes: number, worldgenVersion: number): WorldConfig {
  const base = kind === 'big-v2' ? bigWorld(seed) : kind === 'classic-v2' ? classicWorld(seed) : fullWorld(seed);
  const police = kind === 'full-police-v2';
  return {
    ...base, homes, worldgenVersion, places: police || kind === 'big-v2' ? ALL_PLACES : PLACES,
    ...(police ? { law: { enforcement: 'police' as const, officer: 'agent-1' as const, illegal: { ...ALL_ILLEGAL } } } : {}),
  };
}

/**
 * What is wrong with a version-2 island, against its version 1 (`v1`; a version-3 island against `bareIsland`, Task TR):
 * anything skipped; not exactly the houses, doors and
 * chests asked for (one house per agent, five at least on Big, each with its own door, bed and private chest, and
 * commonChestCount common chests); not ten spawns; a door spawn 0 cannot walk to; anything cut but nature and loose items
 * (Ruling EJ); a police run without its post on the first spot, or with a spare spot not clear (final review M3). H1 (Task
 * 3.3 review): a bed with no spot beside it that a walk from spawn 0 gets to; water inside a house; nature or a loose item
 * gone far from every house and common chest. Empty when nothing is wrong.
 */
function villageProblems(cfg: WorldConfig, v1: GeneratedWorld, w: GeneratedWorld): string[] {
  const bad: string[] = [];
  const { island, homes } = cfg;
  const police = cfg.law.enforcement === 'police';
  if ((w.skipped ?? []).length) bad.push(`skipped ${JSON.stringify(w.skipped)}`);
  const houses = w.objects.filter((o) => o.kind === 'home');
  const want = island === 'big' ? Math.max(5, homes) : homes;
  if (houses.length !== want || houses.some((h, k) => h.name !== `home ${k + 1}`)) bad.push(`${houses.length} houses of ${want}`);
  const doors = w.objects.filter((o) => o.kind === 'door');
  const buildings = island === 'full' ? 1 + (police ? 1 : 0) : island === 'big' ? 4 : 0;   // the cabin and the post; Big's four
  if (doors.length !== want + buildings) bad.push(`${doors.length} doors`);
  for (const h of houses) {
    const area = h.state.area as Rect;
    const inside = (kind: string) => w.objects.filter((o) => o.kind === kind && inRect(o.pos, area));
    if (doors.filter((d) => d.state.slot === h.state.slot).length !== 1) bad.push(`${h.name}: its door`);
    if (inside('bed').length !== 1 || inside('chest').length !== 1 || inside('chest')[0].state.common !== undefined) bad.push(`${h.name}: bed or chest`);
  }
  const common = w.objects.filter((o) => o.kind === 'chest' && o.state.common === true && !(island === 'full' && o.id === 'chest#1'));
  if (common.length !== commonChestCount(homes)) bad.push(`${common.length} common chests`);
  if (w.spawns.length !== 10) bad.push(`${w.spawns.length} spawns`);
  if (police) {
    const post = w.places.find((p) => p.name === 'police post');
    if (!post || JSON.stringify(post.center) !== JSON.stringify(middle(POST_SPOTS[0]))) bad.push('no police post on its first spot');
    if (count(w, 'police_desk') !== 1 || count(w, 'jail_cell') !== 1) bad.push('the police post');
    // Final review (worldgen M3): its spare spots would fit too, should the first ever not (Ruling MN).
    for (const s of POST_SPOTS_V2.slice(1)) if (!postFits(w, s)) bad.push(`the post's spare spot at ${s.x0},${s.y0} is not clear`);
  }
  if (island === 'classic' && (count(w, 'palm') !== 2 || w.items.length !== 8)) bad.push('a palm or an item');
  // Ruling EJ: every object of version 1 stands as it was (but the Full cabin's chest, now common, and Big homes 1 to 5,
  // which gain their area); only nature and loose items may go, and only ground, air, flowers or what nature stood in change.
  const now = new Map(w.objects.map((o) => [o.id, JSON.stringify(o)]));
  const gone: WorldObject[] = [];
  const goneCells = new Set<number>();
  for (const o of v1.objects) {
    if (!now.has(o.id)) {
      if (!NATURE.includes(o.kind)) bad.push(`cut ${o.id}`);
      gone.push(o);
      for (const c of Array.isArray(o.state.cells) ? (o.state.cells as number[]) : []) goneCells.add(c);
      continue;
    }
    const was = island === 'full' && o.id === 'chest#1' ? { ...o, state: { ...o.state, items: [], common: true } }
      : island === 'big' && o.kind === 'home' ? { ...o, state: { ...o.state, area: { ...BIG.homes[Number(o.state.slot) - 1] } } } : o;
    if (now.get(o.id) !== JSON.stringify(was)) bad.push(`changed ${o.id}`);
  }
  const items = new Map(w.items.map((i) => [i.id, JSON.stringify(i)]));
  for (const i of v1.items) if (items.has(i.id) && items.get(i.id) !== JSON.stringify(i)) bad.push(`moved ${i.id}`);
  const [a, b] = [v1.grid.data, w.grid.data];
  for (let c = 0; c < a.length; c++) {
    if (a[c] === b[c] || goneCells.has(c)) continue;
    const p = v1.grid.centerOf(...v1.grid.fromIndex(c));
    const reach = (o: WorldObject) => (o.kind === 'tree' ? TREE_REACH[o.state.kind as TreeKind] : o.radius) + 0.5;
    const byGone = gone.some((o) => Math.hypot(p.x - o.pos.x, p.y - o.pos.y) <= reach(o));
    if (v1.structures?.has(c) || (!TERRAIN.includes(a[c]) && !byGone)) {
      bad.push(`cut block ${a[c]} at ${p.x},${p.y},${p.h}`);
      break;
    }
  }
  // Every door, a house's or another building's, can be walked to from spawn 0.
  const world = new World(cfg, w, 3600);
  const nav = new NavGrid(world);
  for (const d of doors) {
    const [dx, dy] = OUT[d.state.side as Side];
    if (!nav.findPath(w.spawns[0], { x: d.pos.x + dx, y: d.pos.y + dy })?.reached) bad.push(`${d.id} out of reach`);
  }
  // Each house's bed has a spot beside it a walk gets to, and its floor is dry (H1).
  for (const h of houses) {
    const area = h.state.area as Rect;
    const bed = w.objects.find((o) => o.kind === 'bed' && inRect(o.pos, area));
    if (bed && !bedside(world, nav, w.spawns[0], bed)) bad.push(`${h.name}: no spot beside its bed`);
    // On the floor, under the roof (isWater reads a column's top, which in a house is the roof): the block a body stands
    // on and the one its feet are in, by the walk's standing height, which walks under the roof (H1 fix round).
    for (let x = area.x0 + 0.125; x < area.x1; x += 0.25) {
      for (let y = area.y0 + 0.125; y < area.y1; y += 0.25) {
        const floor = w.grid.standH(x, y);
        if ([floor - 0.125, floor + 0.125].some((hh) => isLiquid(w.grid.get(...w.grid.cellOf(x, y, hh))))) {
          bad.push(`${h.name}: water at ${x},${y}`);
          x = Infinity;
          break;
        }
      }
    }
  }
  // What went (nature, loose items) went to make room for a house or a common chest: none far from every one (H1).
  const fromRect = (p: XY, r: Rect) => Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.y0 - p.y, 0, p.y - r.y1));
  const near = (p: XY, reach: number) => houses.some((h) => fromRect(p, h.state.area as Rect) <= reach + GONE_NEAR_M)
    || common.some((c) => Math.hypot(p.x - c.pos.x, p.y - c.pos.y) <= reach + GONE_NEAR_M);
  for (const o of gone) if (!near(o.pos, o.kind === 'tree' ? TREE_REACH[o.state.kind as TreeKind] : o.radius)) bad.push(`${o.id} gone far from every house`);
  const kept = new Set(w.items.map((i) => i.id));
  for (const i of v1.items) if (!kept.has(i.id) && !near(i.pos, 0)) bad.push(`${i.id} gone far from every house`);
  return bad;
}

/** How far from a house or a common chest (beyond its own reach) a thing that went may have stood (H1). */
const GONE_NEAR_M = 2;

/**
 * The island a world version's village is checked against (`villageProblems`): for version 2, the same seed's version 1;
 * for version 3 (Task TR), the same island without its running track and without a village, built straight from its
 * generator (no world version is that island), since leaving the track out changes the forest's and the items' draws.
 */
function bareIsland(kind: V2Kind, seed: number, version: 2 | 3): GeneratedWorld {
  const cfg = v2Config(kind, seed, 1, 1);
  if (version === 2) return generateWorld(cfg);
  switch (cfg.island) {
    case 'classic': return generateClassic(seed);
    case 'full': return generateFull(seed, cfg.places, cfg.law.enforcement === 'police', undefined, false);
    case 'big': return generateBig(seed, cfg.places, undefined, false);
  }
}

/** Task TR: a version-3 island has no running track, lane line or track bridge (`includes`: a Big grid is 134M cells). */
function trackLeft(w: GeneratedWorld): string[] {
  const left = w.grid.data.includes(B.Track) || w.grid.data.includes(B.TrackLine) || (w.trackBridge?.size ?? 0) > 0;
  return left || w.places.some((p) => p.name === 'running track') ? ['the running track'] : [];
}

function sweepV2(kind: V2Kind, seeds: number[], version: 2 | 3 = 2): string[] {
  const bad: string[] = [];
  // Big builds five homes for up to five agents: 4 houses is the very island 5 is (checked on seeds 1-3), so it is not
  // swept twice (H1, Task 3.3 review). 1 house differs (its common chests).
  const counts = kind === 'big-v2' ? HOUSE_COUNTS.filter((n) => n !== 4) : HOUSE_COUNTS;
  for (const seed of seeds) {
    try {
      const bare = bareIsland(kind, seed, version);
      for (const homes of counts) {
        const cfg = v2Config(kind, seed, homes, version);
        const w = generateWorld(cfg);
        const problems = [...villageProblems(cfg, bare, w), ...(version === 3 ? trackLeft(w) : [])];
        for (const p of problems) bad.push(`${seed}, ${homes} houses: ${p}`);
      }
    } catch (e) {
      bad.push(`${seed}: ${(e as Error).message}`);
    }
  }
  return bad;
}
// Each seed builds its version 1 once and its version 2 with 1, 4, 5, 7 and 10 houses (Big: 1, 5, 7 and 10), each with a
// walk map: ~3 s a seed on Full and Classic, ~10 s on Big. A default run takes Full 1, Full police runs 1, Classic 2 and Big 1
// (~30 s); `npm run sweep` takes Full 45 and Full police runs 45 (each plus the 15 seeds that used to throw), Classic 150 and
// Big 30 (H1: was 10; no Big seed has ever thrown, so Big has no seeds that used to) (~20 min). Version 3 (Task TR) sweeps
// the same seeds again, each against its island without the track and the village (`bareIsland`): as long again.
const [FULL_V2_N, POLICE_V2_N, CLASSIC_V2_N, BIG_V2_N] = FULL_SWEEP ? [45, 45, 150, 30] : [1, 1, 2, 1];

describe('world version 2: the village on every island, with 1, 4, 5, 7 and 10 houses (Task 3.3)', () => {
  it('Full: every house, door and chest asked for, every door in reach, nothing cut', () => {
    expect(sweepV2('full-v2', [...WAS_BROKEN.full.slice(0, FULL_SWEEP ? undefined : 0), ...seeds(FULL_V2_N)])).toEqual([]);
  }, 900_000);
  it('Full police runs with every place on: the post keeps its first spot on every seed (Review Focus 2, Ruling MN)', () => {
    expect(sweepV2('full-police-v2', [...WAS_BROKEN.full.slice(0, FULL_SWEEP ? undefined : 0), ...seeds(POLICE_V2_N)])).toEqual([]);
  }, 900_000);
  it('Classic: a house per agent round the meadow, keeping its eight items and two palms', () => {
    expect(sweepV2('classic-v2', seeds(CLASSIC_V2_N))).toEqual([]);
  }, 900_000);
  it('Big with every place on: homes 6 to 10 on the back lane, and five homes at least', () => {
    expect(sweepV2('big-v2', seeds(BIG_V2_N))).toEqual([]);
  }, 900_000);
});

// Task TR (Ruling PF): world version 3 is version 2 without the running track. The same village checks on the same seeds,
// each island against itself without the track and the village (`bareIsland`), and no track, lane line or track bridge
// left anywhere.
describe('world version 3: the village on every island without the running track (Task TR)', () => {
  it('Full: every house, door and chest asked for, every door in reach, nothing cut, no track', () => {
    expect(sweepV2('full-v2', [...WAS_BROKEN.full.slice(0, FULL_SWEEP ? undefined : 0), ...seeds(FULL_V2_N)], 3)).toEqual([]);
  }, 900_000);
  it('Full police runs with every place on: the post keeps its first spot on every seed, no track', () => {
    expect(sweepV2('full-police-v2', [...WAS_BROKEN.full.slice(0, FULL_SWEEP ? undefined : 0), ...seeds(POLICE_V2_N)], 3)).toEqual([]);
  }, 900_000);
  it('Classic: a house per agent round the meadow, keeping its eight items and two palms', () => {
    expect(sweepV2('classic-v2', seeds(CLASSIC_V2_N), 3)).toEqual([]);
  }, 900_000);
  it('Big with every place on: homes 6 to 10 on the back lane, five homes at least, no track', () => {
    expect(sweepV2('big-v2', seeds(BIG_V2_N), 3)).toEqual([]);
  }, 900_000);
});

// H1 fix round: the village check's newer parts can fail. Each takes a good island, spoils it the way the check names, and
// expects that very problem back (and nothing on the island as built).
describe('the village check sees what it says it checks (H1 fix round)', () => {
  const cfg = v2Config('full-v2', 1, 2, 2);
  const v1 = generateWorld(v2Config('full-v2', 1, 1, 1));
  const fresh = (): GeneratedWorld => generateWorld(cfg);
  const homeOne = (w: GeneratedWorld) => w.objects.find((o) => o.kind === 'home' && o.name === 'home 1')!;

  it('a good island has none of its problems', () => {
    expect(villageProblems(cfg, v1, fresh())).toEqual([]);
  }, 60_000);

  it('water on a house floor, under its roof', () => {
    const w = fresh();
    const area = homeOne(w).state.area as Rect;
    const [x, y] = [(area.x0 + area.x1) / 2 + 0.125, (area.y0 + area.y1) / 2 + 0.125];
    const [i, j, k] = w.grid.cellOf(x, y, w.grid.standH(x, y) + 0.125);   // the cell on the floor, under the roof
    w.grid.set(i, j, k, B.Water);
    expect(villageProblems(cfg, v1, w).filter((p) => p.startsWith('home 1: water'))).toHaveLength(1);
  }, 60_000);

  it('nature gone far from every house and common chest', () => {
    const w = fresh();
    const houses = w.objects.filter((o) => o.kind === 'home').map((h) => h.state.area as Rect);
    const far = v1.objects.find((o) => o.kind === 'tree' && houses.every((r) => Math.hypot(Math.max(r.x0 - o.pos.x, 0, o.pos.x - r.x1), Math.max(r.y0 - o.pos.y, 0, o.pos.y - r.y1)) > 20))!;
    expect(far).toBeDefined();
    w.objects = w.objects.filter((o) => o.id !== far.id);                 // as if building the village had cut it
    expect(villageProblems(cfg, v1, w)).toContain(`${far.id} gone far from every house`);
  }, 60_000);

  // Final review (worldgen M3): a police run's spare post spots (Ruling MN) are checked on every swept seed, at every house
  // count, so a seed whose first spot ever fails still has a spare clear of the village.
  it("a police run's spare post spot that is not clear", () => {
    const police = v2Config('full-police-v2', 1, 10, 2);
    const w = generateWorld(police);
    const bare = bareIsland('full-police-v2', 1, 2);
    expect(villageProblems(police, bare, w)).toEqual([]);
    const spare = POST_SPOTS_V2[2];
    w.items.push({ id: 'stone#99', kind: 'stone', pos: { ...middle(spare), h: w.grid.surfaceH(middle(spare).x, middle(spare).y) }, vel: null, heldBy: null, owner: null, meta: {} });
    expect(villageProblems(police, bare, w)).toEqual([`the post's spare spot at ${spare.x0},${spare.y0} is not clear`]);
  }, 60_000);
});
