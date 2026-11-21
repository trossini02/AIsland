import { B, isSolid } from '../../shared/blocks';
import type { ToolCall } from '../../shared/agentTypes';
import type { Item, ItemKind, WorldObject } from '../../shared/entities';
import { describeOffset, dist2, type Pos, type XY } from '../../shared/geometry';
import { itemPhrase } from '../../shared/items';
import { walkFrom } from '../beds';
import { cutShort } from '../actionQueue';
import { FLOWER_BLOCKS, type FoundFlower, namesFlowers, nearestFlowers } from '../flowers';
import { hostOf } from '../law/homes';
import { firstUsable } from '../owned';
import { type Activity, CLIMB_DOWN_SECONDS, surfaceBelow, waterTop } from '../movement';
import { TREE_VIEW_BONUS, sightOf } from '../sight';
import { CELL } from '../voxels';
import { REACH, type World } from '../world';
import { TREE_BLOCKS, TREE_KINDS, snapCorner } from '../worldgen/structures';
import { stoppedShort, timed, walkThen } from './hands';
import { objectLabel } from './look';
import type { ToolContext, ToolDef, ToolResult } from './registry';
import { feetWords, receive } from './survival';
import { cellsOf } from './vandal';

// Task 7.3, batch B (spec §12.3): forage, pick_flowers, plant_tree, dive, climb_tree and listen. Durations are sim seconds
// (Ruling DF). What is found is the finder's, with an `item_spawned` event by it (spec §11.3).

/** Foraging: how long one search takes, and how many finds an agent may make in an island hour. */
export const FORAGE = { seconds: 30, findsPerIslandHour: 3 };
/** Diving: how long, the least depth of water (metres) within 3 m, and the chances of a shell and of a pearl. */
export const DIVE = { seconds: 15, minDepth: 1.5, shell: 0.5, pearl: 0.05 };
/** Metres of extra sight while up a tree; it lives with the one sight test (sight.ts). */
export { TREE_VIEW_BONUS };
/** How far listening reaches, in metres. */
export const LISTEN_RANGE = 40;

/** What a forage or a dive that found nothing says (the trackers' `found` leaves these out, Task 4.7). */
export const FOUND_NOTHING = 'You searched the ground and found nothing.';
export const DOVE_NOTHING = 'You dove and found nothing.';

const always = () => true;
type Outcome = { ok: boolean; message: string };
const EPS = 1e-6;
/** How near the flowers picked grow (metres, across), and how many at most are picked into one bunch. */
const FLOWER_REACH = 2;
const FLOWERS_PER_BUNCH = 3;
/** How far round a spot pick_flowers is sent to (x,y, a thing or someone) its flowers are looked for, in metres. */
const FLOWER_SPOT = 3;
const PICK_SECONDS = 5;
const PLANT_SECONDS = 10;
/** A tree needs this much room (metres): no object, tree or building within it. */
const TREE_ROOM = 3;
/** And no path, track or paving this near its trunk (metres). */
const PATH_ROOM = 1;
const PAVED = new Set<number>([B.Path, B.Track, B.TrackLine, B.Gravel, B.StoneBrick]);
const CLIMB_SECONDS = 10;
/** How far round the agent deep enough water is looked for, in metres. */
const DIVE_REACH = 3;
/** A voice is heard for this long after it spoke (sim seconds). */
const VOICE_SECONDS = 30;
const MAX_SOUNDS = 8;

/** The block under the agent's feet (the top of the floor it stands on), or Air. */
function blockUnder(w: World, p: Pos): number {
  const floor = w.grid.floorBelow(p.x, p.y, p.h);
  const [i, j] = w.grid.cellOf(p.x, p.y, 0);
  return w.grid.get(i, j, Math.round((floor - w.grid.dims.h0) / CELL) - 1);
}

/** A find (forage, dive): a new item of the finder's, in its hands or at its feet, logged as spawned by it; the words for where. */
function found(ctx: ToolContext, kind: ItemKind): string {
  const got = receive(ctx, kind);
  ctx.emit({ type: 'item_spawned', itemId: got.item.id, kind, pos: { ...got.item.pos }, by: ctx.agent.id });
  return feetWords(got.held);
}

// ---------- forage ----------

/** What the ground can give, with each kind's chance: the forest, other grass, or sand (spec §12.3). */
const FINDS: Record<'forest' | 'grass' | 'sand', [ItemKind, number][]> = {
  forest: [['mushroom', 0.3], ['stick', 0.3]],
  grass: [['seed', 0.2], ['berries', 0.2]],
  sand: [['shell', 0.5], ['stone', 0.2]],
};

/** What may be found where the agent stands: inside the forest place, on other grass, on sand; null anywhere else. */
function findsAt(w: World, p: Pos): [ItemKind, number][] | null {
  if (w.isWater(p.x, p.y)) return null;
  const forest = w.places.find((pl) => pl.name === 'forest');
  if (forest && dist2(p, forest.center) <= forest.radius) return FINDS.forest;
  const b = blockUnder(w, p);
  return b === B.Grass ? FINDS.grass : b === B.Sand ? FINDS.sand : null;
}

/** The kind one draw from the run's Rng gives, or null for nothing. */
function draw(ctx: ToolContext, table: [ItemKind, number][]): ItemKind | null {
  let r = ctx.rng.next();
  for (const [kind, chance] of table) {
    if (r < chance) return kind;
    r -= chance;
  }
  return null;
}

/** Ruling GO: forage and dive need the agent down from its tree. */
const COME_DOWN: Outcome = { ok: false, message: 'Come down from the tree first.' };

function forage(ctx: ToolContext): ToolResult {
  const { world, agent } = ctx;
  if (agent.upIn) return COME_DOWN;
  const hour = world.clock.dayLengthSec / 24;
  const enough = (): boolean => (ctx.sys.cooldowns?.findsAfter(agent.id, world.t - hour) ?? 0) >= FORAGE.findsPerIslandHour;
  if (enough()) return { ok: false, message: "You've found enough for now. Try again in an hour." };
  return timed(ctx, FORAGE.seconds, 'searching the ground', () => {
    const table = findsAt(world, agent.pos);
    const kind = table ? draw(ctx, table) : null;
    if (!kind) return { ok: true, message: FOUND_NOTHING };
    const feet = found(ctx, kind);
    ctx.sys.cooldowns?.found(agent.id, world.t, world.t - hour);
    return { ok: true, message: `You found ${itemPhrase(kind)}.${feet}` };
  }, 'idle', { work: 'gather' });
}

// ---------- pick_flowers ----------

/** The flower cells growing within FLOWER_REACH of feet at `p` (across, and near their height), nearest first. */
function flowersNear(w: World, p: Pos): number[] {
  const g = w.grid;
  const n = Math.ceil(FLOWER_REACH / CELL);
  const [ci, cj] = g.cellOf(p.x, p.y, 0);
  const k0 = Math.max(0, g.cellOf(p.x, p.y, p.h - 1)[2]);
  const k1 = Math.min(g.dims.nh - 1, g.cellOf(p.x, p.y, p.h + 1)[2]);
  const out: { cell: number; d: number }[] = [];
  for (let j = cj - n; j <= cj + n; j++) {
    for (let i = ci - n; i <= ci + n; i++) {
      const d = dist2(p, g.centerOf(i, j, 0));
      if (d > FLOWER_REACH) continue;
      for (let k = k0; k <= k1; k++) if (FLOWER_BLOCKS.has(g.get(i, j, k))) out.push({ cell: g.index(i, j, k), d });
    }
  }
  return out.sort((a, b) => a.d - b.d || a.cell - b.cell).map((f) => f.cell);
}

const NO_FLOWERS: Outcome = { ok: false, message: 'There are no flowers within 2 m.' };
/** walkThen's `fits` for a walk that would end with its flower out of reach (too far, or up or down a slope). */
const OUT_OF_REACH = { ok: false, message: 'out of reach' } as const;
/**
 * How far up or down from where a walk ends its flower may be (metres, to its cell's centre): pick's 1 m and half a cell
 * besides, less a cell to spare.
 */
const FLOWER_UP_DOWN = 1 + CELL / 2 - CELL;
/** How high above its feet a walker follows the floor (movement's step up): where it will stand at a walk's end. */
const STEP_UP = 1;
/** How many of the nearest flowers a walk is tried to before pick_flowers says it can't get to any (fix round 1). */
const FLOWER_TRIES = 3;

/** Where `at` sends pick_flowers: the area its flowers lie in, the walk's goal, and the words for none there. */
interface FlowerArea { center: XY; radius: number; goal: string; none: string }

/**
 * The area `at` names (Task 1.6): a place's radius, or within 3 m of a spot, thing or someone; null for the nearest flowers
 * in sight (no `at`, or one naming the flowers as YOU SEE lists them); or resolveTarget's words for a name of nowhere.
 */
function flowerArea(ctx: ToolContext, at: string): FlowerArea | null | Outcome {
  if (!at || namesFlowers(at)) return null;
  const t = ctx.world.resolveTarget(at, ctx.agent.pos, ctx.agent.id, hostOf(ctx.world, ctx.sys.homes, ctx.agent.id));
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind === 'place') return { center: t.at, radius: t.place.radius, goal: `the ${t.place.name}`, none: `There are no flowers at the ${t.place.name}.` };
  return { center: t.at, radius: FLOWER_SPOT, goal: 'the flowers', none: `There are no flowers within ${FLOWER_SPOT} m of ${at}.` };
}

/** The flower cells in the agent's reach (flowersNear) that lie in `area`, all of them without one, nearest first. */
function inReach(ctx: ToolContext, area: FlowerArea | null): number[] {
  const g = ctx.world.grid;
  const cells = flowersNear(ctx.world, ctx.agent.pos);
  return area ? cells.filter((c) => dist2(area.center, g.centerOf(...g.fromIndex(c))) <= area.radius + EPS) : cells;
}

/** Whether a walker whose walk ends at `end` has `flower` in reach there: within 2 m across, and not too far up or down from the floor it stands on. */
function reaches(w: World, end: Pos, flower: FoundFlower): boolean {
  const feet = surfaceBelow(w, end.x, end.y, end.h + STEP_UP);
  return dist2(end, flower.at) <= FLOWER_REACH && Math.abs(flower.at.h - feet) <= FLOWER_UP_DOWN;
}

/**
 * A walk to `flower`, then `then` on arrival, or OUT_OF_REACH when no walk ends with it in reach. The walk stops within
 * reach of it (FLOWER_REACH - 0.5); where that would leave it out of reach (up or down a slope) it goes onto the flower's
 * own spot.
 */
function walkToFlower(ctx: ToolContext, flower: FoundFlower, goal: string, then: ToolCall): ToolResult | typeof OUT_OF_REACH {
  const fits = (end: Pos): typeof OUT_OF_REACH | null => (reaches(ctx.world, end, flower) ? null : OUT_OF_REACH);
  for (const slack of [FLOWER_REACH - 0.5, 0]) {
    const walk = walkThen(ctx, flower.at, goal, slack, then, fits);
    if (walk !== OUT_OF_REACH) return walk;
  }
  return OUT_OF_REACH;
}

/**
 * With no flowers in reach (Task 1.6), a walk to some, then pick_flowers again on arrival: without an area, to the nearest
 * flower in sight (the one YOU SEE shows); with one, to the flower nearest its centre. When the walk to it can't end with
 * it in reach, the next-nearest is tried, up to FLOWER_TRIES (fix round 1). Just arrived, none in reach is NO_FLOWERS: it
 * never sets off again.
 */
function walkToFlowers(ctx: ToolContext, area: FlowerArea | null, at: string): ToolResult {
  const { world, agent } = ctx;
  if (ctx.afterWalk) return NO_FLOWERS;
  const flowers = area
    ? nearestFlowers(world, { ...area.center, h: agent.pos.h }, area.radius, FLOWER_TRIES)
    : nearestFlowers(world, agent.pos, sightOf(world, agent), FLOWER_TRIES);
  if (!flowers.length) return { ok: false, message: area ? area.none : "You can't see any flowers from here." };
  const then: ToolCall = { tool: 'pick_flowers', args: area ? { at } : {} };
  for (const flower of flowers) {
    const walk = walkToFlower(ctx, flower, area?.goal ?? 'the flowers', then);
    if (walk !== OUT_OF_REACH) return walk;
  }
  return { ok: false, message: "You can't find a way to the flowers from here." };
}

/**
 * Up to 3 flowers within 2 m (with `at`, only those in the place or spot it names) become Air (block edits: the live view
 * and the replay follow), each told to the run's regrowth, and the agent has a bunch. With none, it walks to some first.
 */
function pickFlowers(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world } = ctx;
  const at = typeof args.at === 'string' ? args.at.trim() : '';
  const area = flowerArea(ctx, at);
  if (area && 'ok' in area) return area;
  if (!inReach(ctx, area).length) return walkToFlowers(ctx, area, at);
  return timed(ctx, PICK_SECONDS, 'picking flowers', () => {
    const cells = inReach(ctx, area).slice(0, FLOWERS_PER_BUNCH);
    if (!cells.length) return NO_FLOWERS;
    for (const c of cells) {
      ctx.sys.flowers?.picked(c, world.grid.data[c], world.t);
      world.setBlock(...world.grid.fromIndex(c), B.Air);
    }
    return { ok: true, message: `You picked a bunch of flowers.${feetWords(receive(ctx, 'flowers').held)}` };
  }, 'idle', { work: 'pick' });
}

// ---------- plant_tree ----------

/** The held seed to plant: the agent's own or nobody's first; else why there is none (Ruling GQ; Rulings BU, EL, FK). */
function seedToPlant(ctx: ToolContext): Item | Outcome {
  const { world, agent } = ctx;
  const seeds = agent.inventory.map((id) => world.items.get(id)).filter((it): it is Item => it?.kind === 'seed');
  return firstUsable(world, agent.id, seeds, ctx.sys.homes) ?? { ok: false, message: 'You need a seed to plant.' };
}

/**
 * Whether a tree has room at `at` (its trunk's axis): no object (a tree, a palm, a sapling or any other) within 3 m of
 * its edge, no building cell (the island's or one an agent built) within 3 m, and no path, track or paving within 1 m.
 */
function roomFor(w: World, at: XY): boolean {
  for (const o of w.objects.values()) if (dist2(at, o.pos) - o.radius < TREE_ROOM) return false;
  const g = w.grid;
  const n = Math.ceil(TREE_ROOM / CELL);
  const [ci, cj] = g.cellOf(at.x, at.y, 0);
  for (let j = cj - n; j <= cj + n; j++) {
    for (let i = ci - n; i <= ci + n; i++) {
      const c = g.centerOf(i, j, 0);
      const d = dist2(at, c);
      if (d > TREE_ROOM) continue;
      for (let k = 0; k < g.dims.nh; k++) {
        const cell = g.index(i, j, k);
        if (isSolid(g.data[cell]) && (w.structures.has(cell) || w.cellOwner.has(cell))) return false;
      }
      if (d <= PATH_ROOM && PAVED.has(blockUnder(w, { x: c.x, y: c.y, h: g.standH(c.x, c.y) }))) return false;
    }
  }
  return true;
}

/** Why no tree can be planted here now, or the seed it would use and the spot (its trunk's axis, a grid corner). */
function plantingHere(ctx: ToolContext): Outcome | { seed: Item; at: Pos } {
  const { world, agent } = ctx;
  const seed = seedToPlant(ctx);
  if ('ok' in seed) return seed;
  const ground = blockUnder(world, agent.pos);
  if (world.isWater(agent.pos.x, agent.pos.y) || (ground !== B.Grass && ground !== B.Dirt)) return { ok: false, message: 'Trees only grow in grass or dirt.' };
  const c = snapCorner(world.grid, agent.pos);
  if (!roomFor(world, c)) return { ok: false, message: "There's no room for a tree here." };
  return { seed, at: { x: c.x, y: c.y, h: world.grid.standH(c.x, c.y) } };
}

/** The seed becomes a sapling of the planter's (state { plantedAt, planter }), which the growth step makes a tree in a day. */
function plantTree(ctx: ToolContext): ToolResult {
  const first = plantingHere(ctx);
  if ('ok' in first) return first;
  return timed(ctx, PLANT_SECONDS, 'planting a tree', () => {
    const now = plantingHere(ctx);
    if ('ok' in now) return now;
    const { world, agent } = ctx;
    agent.inventory = agent.inventory.filter((id) => id !== now.seed.id);
    world.removeItem(now.seed.id);
    world.addObject('sapling', 'sapling', now.at, CELL, { plantedAt: world.t, planter: agent.id });
    return { ok: true, message: 'You planted a sapling. It will be a tree in a day.' };
  }, 'idle', { work: 'dig' });
}

// ---------- dive ----------

/** How deep the water is at (x, y), in metres: from its surface (the sea's is 0) down to the floor under it; 0 on land. */
function depthAt(w: World, x: number, y: number): number {
  const floor = w.grid.standH(x, y);
  const top = waterTop(w, x, y, floor);
  return top === null ? 0 : top - floor;
}

/**
 * Whether water at least DIVE.minDepth deep lies within 3 m. The island's boundary is not asked: the Full pier's end
 * lies past it, over deep water (as for skip_stone).
 */
function deepWaterNear(w: World, p: XY): boolean {
  for (let dx = -DIVE_REACH; dx <= DIVE_REACH + EPS; dx += CELL) {
    for (let dy = -DIVE_REACH; dy <= DIVE_REACH + EPS; dy += CELL) {
      if (Math.hypot(dx, dy) <= DIVE_REACH && depthAt(w, p.x + dx, p.y + dy) >= DIVE.minDepth - EPS) return true;
    }
  }
  return false;
}

function dive(ctx: ToolContext): ToolResult {
  const { world, agent } = ctx;
  if (agent.upIn) return COME_DOWN;
  if (!deepWaterNear(world, agent.pos)) return { ok: false, message: "The water here isn't deep enough to dive." };
  const anim = world.isWater(agent.pos.x, agent.pos.y) ? 'swim' : 'idle';
  return timed(ctx, DIVE.seconds, 'diving', () => {
    const r = ctx.rng.next();
    const kind: ItemKind | null = r < DIVE.pearl ? 'pearl' : r < DIVE.pearl + DIVE.shell ? 'shell' : null;
    if (!kind) return { ok: true, message: DOVE_NOTHING };
    const feet = found(ctx, kind);
    return { ok: true, message: kind === 'pearl' ? `You dove and found a pearl!${feet}` : `You dove and found ${itemPhrase(kind)}.${feet}` };
  }, anim);
}

// ---------- climb_tree ----------

const NOT_A_TREE: Outcome = { ok: false, message: "That isn't a tree." };

/**
 * Where a climber stands on the tree (Task 7.3): on top of the crown, over a column of leaves with no trunk in it, so the
 * ground under it is a walkable spot under the canopy that walks can start from once it has climbed down. The highest
 * such column first, then the nearest the trunk (the same spot each time, wherever the climber came from); one over
 * water, or that no walk from the agent reaches, is passed over. Null when the tree has none.
 */
function crownSpot(ctx: ToolContext, tree: WorldObject): Pos | null {
  const g = ctx.world.grid;
  const cols = new Map<number, { i: number; j: number; top: number; bark: boolean }>();
  for (const cell of cellsOf(tree)) {
    const b = g.data[cell];
    if (!TREE_BLOCKS.has(b)) continue;
    const [i, j, k] = g.fromIndex(cell);
    const key = i + g.dims.nx * j;
    const col = cols.get(key) ?? { i, j, top: -1, bark: false };
    col.top = Math.max(col.top, k);
    if (b === B.Log || b === B.Cloth) col.bark = true;                // a trunk's column (a birch's bark is cloth-white)
    cols.set(key, col);
  }
  const fromTrunk = (c: { i: number; j: number }) => dist2(tree.pos, g.centerOf(c.i, c.j, 0));
  const order = [...cols.values()].filter((c) => !c.bark)
    .sort((p, q) => q.top - p.top || fromTrunk(p) - fromTrunk(q) || p.j - q.j || p.i - q.i);
  for (const c of order.slice(0, 16)) {
    const { x, y } = g.centerOf(c.i, c.j, 0);
    if (waterTop(ctx.world, x, y, g.standH(x, y)) !== null) continue;
    if (!ctx.nav.findPath(walkFrom(ctx.agent), { x, y })?.reached) continue;
    return { x, y, h: g.surfaceH(x, y) };
  }
  return null;
}

/** Ten seconds going up the trunk, then the climber stands on the crown, up in the tree (`upIn`): it sees TREE_VIEW_BONUS farther. */
function climb(ctx: ToolContext, tree: WorldObject, spot: Pos): ToolResult {
  const { agent } = ctx;
  agent.pos = { x: spot.x, y: spot.y, h: agent.pos.h };
  const fromH = agent.pos.h;
  const startT = ctx.world.t;
  const label = `climbing ${tree.id}`;
  let done: Outcome = { ok: false, message: '' };
  const activity: Activity = {
    kind: 'timed', untilT: startT + CLIMB_SECONDS, label, anim: 'climb',
    during: (w, a, dt) => { a.pos.h = fromH + (spot.h - fromH) * Math.min(1, (w.t + dt - startT) / CLIMB_SECONDS); },
    finish: (w, a) => {
      a.anim = 'idle';
      if (!w.objects.has(tree.id)) {
        a.upIn = null;
        a.pos.h = w.grid.standH(a.pos.x, a.pos.y);
        done = { ok: false, message: `The ${objectLabel(tree)} is gone.` };
      } else {
        a.upIn = tree.id;
        a.pos.h = w.grid.surfaceH(a.pos.x, a.pos.y);
        done = { ok: true, message: `You climbed ${tree.id}. You can see much farther from up here.` };
      }
      return done.message;
    },
    // Cut short (a walk, stop, a knock-down, an arrest), the climber is back on the ground at once.
    cut: (w, a) => {
      a.anim = 'idle';
      a.upIn = null;
      a.pos.h = w.grid.standH(a.pos.x, a.pos.y);
      return { ok: false, message: cutShort(label) };
    },
  };
  return { ok: true, message: `You start ${label}.`, activity, finish: () => done };
}

function climbTree(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const t = world.resolveTarget(String(args.target ?? ''), agent.pos);
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind !== 'object' || !TREE_KINDS.has(t.obj.kind)) return NOT_A_TREE;
  const tree = t.obj;
  if (agent.upIn === tree.id) return { ok: false, message: `You're already up in ${tree.id}.` };
  const spot = crownSpot(ctx, tree);
  if (!spot) return { ok: false, message: `There's no way up ${tree.id}.` };
  const left = dist2(agent.pos, spot);
  if (left > REACH) {
    if (ctx.afterWalk) return stoppedShort(left);
    return walkThen(ctx, spot, `the ${objectLabel(tree)}`, REACH, { tool: 'climb_tree', args: { target: tree.id } });
  }
  return climb(ctx, tree, spot);
}

/**
 * Keeps `upIn` true to the body (the run calls it every step): an agent whose tree is gone, that is dead, or that is no
 * longer up there (moved off, put in jail, come down to the ground) is out of the tree.
 */
export function settleClimbers(w: World): void {
  for (const a of w.agents.values()) {
    if (!a.upIn) continue;
    const tree = w.objects.get(a.upIn);
    if (a.alive && tree && dist2(a.pos, tree.pos) <= 4 && a.pos.h > w.grid.standH(a.pos.x, a.pos.y) + 1) continue;
    a.upIn = null;
  }
}

// ---------- listen ----------

/** The nearest point within `range` of `p` where `is` holds, searched ring by ring a metre apart; null when none is. */
function nearestWhere(p: XY, range: number, is: (x: number, y: number) => boolean): XY | null {
  for (let r = 0; r <= range; r++) {
    const n = Math.max(1, Math.ceil(2 * Math.PI * r));
    for (let s = 0; s < n; s++) {
      const a = (2 * Math.PI * s) / n;
      const q = { x: p.x + r * Math.sin(a), y: p.y - r * Math.cos(a) };
      if (is(q.x, q.y)) return q;
    }
  }
  return null;
}

/** Fresh water that flows: the top block is water, and it is not a tide pool (salt) or a pond or lake (still). */
function runningWater(w: World, x: number, y: number): boolean {
  const [i, j] = w.grid.cellOf(x, y, 0);
  const k = w.grid.topAny(i, j);
  if (k < 0 || w.grid.get(i, j, k) !== B.Water) return false;
  for (const o of w.objects.values()) if (o.kind === 'tide_pool' && dist2({ x, y }, o.pos) <= o.radius + 0.5) return false;
  return !w.places.some((pl) => /\b(pond|lake)\b/.test(pl.name) && dist2({ x, y }, pl.center) <= pl.radius + 1);
}

/** What the agent hears within LISTEN_RANGE (music only as far as it carries), nearest first, at most MAX_SOUNDS: never what anyone said. */
function listen(ctx: ToolContext): ToolResult {
  const { world: w, agent } = ctx;
  const sounds: { d: number; text: string }[] = [];
  const add = (at: XY, what: string) => {
    const d = dist2(agent.pos, at);
    if (d <= LISTEN_RANGE + EPS) sounds.push({ d, text: `${what} ${describeOffset(agent.pos, at)}` });
  };
  for (const a of w.agents.values()) {
    const t = a.id === agent.id || !a.alive ? null : ctx.sys.hearing?.spokeAt(a.id) ?? null;
    if (t !== null && w.t - t <= VOICE_SECONDS + EPS) add(a.pos, `voices (${a.name})`);
  }
  const fire = ctx.sys.fire?.nearest(w, agent.pos, LISTEN_RANGE);
  if (fire) add(fire.at, 'fire crackling');
  for (const { player, instrument } of ctx.sys.music?.playersFor(w, agent) ?? []) add(player.pos, `music (${player.name}'s ${instrument})`);
  for (const z of ctx.sys.zombies?.list() ?? []) add(z.pos, 'a zombie');
  for (const o of w.objects.values()) if (o.kind === 'boat' && o.state.voyage) add(o.pos, 'a boat');
  // A well's shaft reaches below the sea's level with no water at its top, which World.isSea would take for the sea.
  const wells = [...w.objects.values()].filter((o) => o.kind === 'well');
  const sea = nearestWhere(agent.pos, LISTEN_RANGE, (x, y) => w.isSea(x, y) && !wells.some((o) => dist2({ x, y }, o.pos) <= o.radius + CELL));
  if (sea) add(sea, 'waves');
  const stream = nearestWhere(agent.pos, LISTEN_RANGE, (x, y) => runningWater(w, x, y));
  if (stream) add(stream, 'running water');
  if (!sounds.length) return { ok: true, message: 'You listen. You hear only the wind.' };
  const heard = sounds.sort((p, q) => p.d - q.d).slice(0, MAX_SOUNDS).map((s) => s.text);
  return { ok: true, message: `You listen. You hear: ${heard.join('; ')}.` };
}

export const NATURE_TOOLS: ToolDef[] = [
  {
    name: 'forage', stage: 7, kind: 'activity', category: 'working', available: always, params: {},
    description: `Search the ground where you stand for ${FORAGE.seconds} s: in the forest a mushroom or a stick, on grass a seed `
      + `or berries, on sand a shell or a stone; often nothing. At most ${FORAGE.findsPerIslandHour} finds an island hour.`,
    run: forage,
  },
  {
    name: 'pick_flowers', stage: 7, kind: 'activity', category: 'working', available: always,
    params: { at: { type: 'string', description: 'A place or x,y. Default: the nearest flowers you can see.' } },
    description: `Gather up to ${FLOWERS_PER_BUNCH} flowers into a bunch in ${PICK_SECONDS} s. Picked flowers grow back after an island day.`,
    run: pickFlowers,
  },
  {
    name: 'plant_tree', stage: 7, kind: 'activity', category: 'working', available: always, params: {},
    description: `Put a seed you hold into the grass or dirt where you stand: a sapling, a tree one island day later. It needs `
      + `no tree, object or building within ${TREE_ROOM} m and no path right beside it. ${PLANT_SECONDS} s.`,
    run: plantTree,
  },
  {
    name: 'dive', stage: 7, kind: 'activity', category: 'exploring', available: always, params: {},
    description: `${DIVE.seconds} s into water at least ${DIVE.minDepth} m deep within ${DIVE_REACH} m; you may come up with a shell, `
      + 'rarely a pearl, or nothing.',
    run: dive,
  },
  {
    name: 'climb_tree', stage: 7, kind: 'activity', category: 'exploring', available: always,
    params: { target: { type: 'string', required: true, description: 'A tree or palm: an id, or tree for the nearest.' } },
    description: `${CLIMB_SECONDS} s; on top you see ${TREE_VIEW_BONUS} m farther. Anything that moves you climbs down first (${CLIMB_DOWN_SECONDS} s).`,
    run: climbTree,
  },
  {
    name: 'listen', stage: 7, kind: 'instant', category: 'exploring', available: always, params: {},
    description: `Sounds within ${LISTEN_RANGE} m, nearest first: voices, music, fire, zombies, boats, waves and running water.`,
    run: listen,
  },
];
