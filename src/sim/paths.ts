import type { Place } from '../shared/entities';
import { bearingDeg, compass8, describeOffset, dist2, type Pos, type XY } from '../shared/geometry';
import type { World } from './world';
import { BIG } from './worldgen/bigLayout';
import { MARKET_PATH } from './worldgen/full';
import { bigBackLane, bigMoreHomes } from './worldgen/houses';
import { FULL } from './worldgen/layout';
import { TRAIL_HALF_M, trailCentreline } from './worldgen/terrain';

/**
 * Task PV (the owner: agents should see the paths, the mountain trail above all, the way the owner does): from these
 * rules on, an observation shows the island's paths, how high the agent stands and which side a building's door is on,
 * and check_map and examine say how the lookout is reached. An older run's observations and tool replies stay as they
 * were (R-OF8). Walking is unchanged: this is only what agents are told.
 */
export const PATHS_SINCE_RULES = 4;

/** What the trail is, on its YOU SEE line and in check_map. */
export const TRAIL_WORDS = 'a gravel path winding up to the lookout';
/** How the lookout is reached, in check_map and examine (said there once, never in every observation). */
export const LOOKOUT_WORDS = 'reached by the mountain trail';
/** The most path lines YOU SEE shows, the nearest, so the village's lanes never crowd out the rest. */
export const MAX_PATH_LINES = 3;

/** One laid path as agents are told of it: its line's opening words and its centreline. */
interface NamedPath { label: string; points: readonly XY[] }

/**
 * The names of the island layouts' dirt paths (FULL.paths, BIG.paths), by index: by their two ends, or by where they lead.
 * A door's short stub (Big's 2–3 m paths from the square or a lane to a door) has none: the building's line says where
 * its door is.
 */
const FULL_PATH_NAMES: Readonly<Record<number, string>> = {
  0: 'house to the south beach', 1: 'house to the mountain trail', 2: 'house to the pond', 3: 'pond to the forest', 4: 'house to the meadow',
};
const bigPathNames = (port: boolean): Readonly<Record<number, string>> => ({
  0: 'square to the lake', 1: 'lake to the forest', 2: 'lake to the mountain trail', 3: 'square to the meadow', 5: 'square to the pier',
  6: port ? 'square to the port' : 'square to the east beach', 7: 'the home lane, along homes 1 to 5',
});

/**
 * The island's paths from its layout, never from its blocks (so a path an agent lays is never named): the mountain trail
 * first, then the named dirt paths. None on the Classic island.
 */
function layoutPaths(world: World): NamedPath[] {
  const { island, places, homes, worldgenVersion } = world.cfg;
  if (island === 'classic') return [];
  const L = island === 'full' ? FULL : BIG;
  const names = island === 'full' ? FULL_PATH_NAMES : bigPathNames(places.port);
  const out: NamedPath[] = [{ label: `mountain trail: ${TRAIL_WORDS}`, points: trailOf(world) }];
  L.paths.forEach((points, i) => { if (names[i]) out.push({ label: `path: ${names[i]}`, points }); });
  if (island === 'full' && places.market) out.push({ label: 'path: to the market', points: MARKET_PATH });
  const lane = island === 'big' && worldgenVersion >= 2 ? bigBackLane(homes) : null;
  if (lane) out.push({ label: `path: the back lane, along homes 6 to ${BIG.homes.length + bigMoreHomes(homes).length}`, points: lane });
  return out;
}

const trails = new WeakMap<World, Pos[]>();
const paths = new WeakMap<World, NamedPath[]>();

/** The island's mountain trail, foot to lookout, with its height at each point (none on the Classic island). */
function trailOf(world: World): Pos[] {
  let t = trails.get(world);
  if (!t) trails.set(world, (t = world.cfg.island === 'classic' ? [] : trailCentreline(world.cfg.island === 'full' ? FULL.mountain : BIG.mountain)));
  return t;
}

/** The point of a path nearest p, how far it is across, and the index of the path's point nearest it. */
function nearestOn(points: readonly XY[], p: XY): { d: number; at: XY; i: number } {
  let best = { d: Infinity, at: points[0], i: 0 };
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    const at = { x: a.x + t * dx, y: a.y + t * dy };
    const d = dist2(p, at);
    if (d < best.d) best = { d, at, i: t < 0.5 ? i : i + 1 };
  }
  return best;
}

/** How far up or down the trail the next point is that it names a direction by (metres across). */
const AHEAD_M = 1.5;
/** How far off the trail's centreline, across and up or down, still counts as on it (inside the cave below it does not). */
const ON_TRAIL_M = TRAIL_HALF_M + 0.25;
const ON_TRAIL_DH = 1;

/** The compass direction from point i of the trail to the first point at least AHEAD_M away, going by `step`; null at its end. */
function along(trail: readonly Pos[], i: number, step: 1 | -1): string | null {
  for (let j = i + step; j >= 0 && j < trail.length; j += step) {
    if (dist2(trail[i], trail[j]) >= AHEAD_M) return compass8(bearingDeg(trail[i], trail[j]));
  }
  return null;
}

/** Which way the trail goes up and down from where the agent stands on it, or null when it is not on the trail. */
export function trailHere(world: World, pos: Pos): { up: string | null; down: string | null } | null {
  const trail = trailOf(world);
  if (!trail.length) return null;
  const n = nearestOn(trail, pos);
  if (n.d > ON_TRAIL_M || Math.abs(pos.h - trail[n.i].h) > ON_TRAIL_DH) return null;
  return { up: along(trail, n.i, 1), down: along(trail, n.i, -1) };
}

/** The YOU SEE lines of the paths in sight (`range` metres), nearest first, at most MAX_PATH_LINES; `d` is how far. */
export function pathLines(world: World, pos: Pos, range: number): { d: number; text: string; trail: boolean }[] {
  let list = paths.get(world);
  if (!list) paths.set(world, (list = layoutPaths(world)));
  const out: { d: number; text: string; trail: boolean }[] = [];
  for (const p of list) {
    const near = nearestOn(p.points, pos);
    if (near.d > range) continue;
    const trail = p.points === trailOf(world);
    const on = trail ? trailHere(world, pos) : null;
    const ways = on ? [on.up && `uphill ${on.up}`, on.down && `downhill ${on.down}`].filter(Boolean).join(', ') : '';
    const where = on ? `right here${ways ? ` (${ways})` : ''}` : near.d < 1 ? 'right here' : `nearest ${describeOffset(pos, near.at)}`;
    out.push({ d: near.d, text: `${p.label}, ${where}`, trail });
  }
  return out.sort((a, b) => a.d - b.d).slice(0, MAX_PATH_LINES);
}

/** What check_map's line of a place adds (Task PV): what the trail is, and how the lookout is reached. */
export function wayNote(p: Place): string {
  return p.name === 'mountain trail' ? ` (${TRAIL_WORDS})` : p.name === 'lookout' ? ` (${LOOKOUT_WORDS})` : '';
}
