import { B, isLiquid, isOverhead, isSolid } from '../../shared/blocks';
import type { AgentId, RunConfig } from '../../shared/config';
import type { Item, ItemKind, WorldObject } from '../../shared/entities';
import { dist2, type Pos, type XY } from '../../shared/geometry';
import { ITEM_DEFS, itemPhrase, matchesKind } from '../../shared/items';
import { bagFull } from '../bag';
import { JAILED_DIG, bigRockIn, chipBigRock } from '../itemUse';
import { ownerOfCell } from '../law/crimes';
import { hostOf } from '../law/homes';
import { BODY_H } from '../movement';
import { RECIPES, gatherMaterials, noun, recipeNamed, type Gathered, type Recipe } from '../recipes';
import { CELL } from '../voxels';
import { REACH, type World } from '../world';
import { TREE_BLOCKS, TREE_KINDS } from '../worldgen/structures';
import { TORCH_RAIN, lightTorchFrom, raining } from './fire';
import { grab, itemLabel, timed, walkThen, walkUpTo } from './hands';
import { objectLabel } from './look';
import {
  CHOP, DIG, LOWEST_K, MINE, REACH_H, SEA_FLOOR, TRACK, WORK_REACH, blockName, blockRefusal, leaveItBe, neededBy, slabOf, standingOn,
  type Outcome, type Way,
} from './gatherRules';
import { BUILD_BLOCKS } from './materials';
import { NO_BARE_ROCK, mineableNear, openSide, standFor, underWater } from './mineTarget';
import { pitRefusal } from './pits';
import { hasTool, type ToolContext, type ToolDef, type ToolResult } from './registry';
import { litFireNear, receive } from './survival';
import { SPOT, cellAt, cellsOf, centreOf, comeDown, vandalised, xyz } from './vandal';

// Stage 6 (spec §4.4): gathering (Task 6.1: chop, mine and dig), crafting (Task 6.2) and building (Task 6.3). Gathering
// takes one block (or a whole tree) away and building puts one, through World.setBlock, so the live view, the replay and
// the saved island follow; the walk map is rebuilt round each edited column at once (`edit`). Whatever stood on a block
// taken away comes down (World.settleAround).

/** How long each takes, in island seconds (Ruling I); mining with only a wooden pickaxe in hand, twice as long (Task 3.9, P14). */
export const GATHER_SECONDS = { chopWithAxe: 20, chopByHand: 60, mine: 15, mineWooden: 30, dig: 10 } as const;
const EPS = 1e-6;
/** How near the stand `mine` walks to for a block (Task 1.5) the walk counts as arrived, in metres. */
const AT_STAND = 0.3;
/** How far round a spot as x,y `mine` looks for a bare block when its top is none (Task 1.5), in metres. */
const NEAR_SPOT = 2;

const OUTSIDE: Outcome = { ok: false, message: "That spot is outside the island's waters." };
const OUT_OF_REACH: Outcome = { ok: false, message: 'That block is out of your reach.' };
const GONE: Outcome = { ok: false, message: 'That block was gone before you finished.' };
const NO_WOOD: Outcome = { ok: false, message: "There's no wood there to chop." };
const JAILED_CHOP: Outcome = { ok: false, message: "You can't chop while you're in jail." };
const BURIED: Outcome = { ok: false, message: 'That block is buried, with no open side to work it from.' };
const NO_STAND: Outcome = { ok: false, message: "There's nowhere you can stand to reach that block." };
const CHOP_GUIDE = 'Say what to chop: a tree like tree#12, palm#2 or tree for the nearest one, or a block of planks or logs as x,y or x,y,h.';
const SPOT_GUIDE = 'Say where: a spot as x,y (metres), or a place.';

/** How far across any block of a tree lies from where it stands, at most (a forest tree's crown 1.75 m, a leaning palm's fronds about 3 m). */
const TREE_SPAN = 4;
/** What one tree gives. */
const TREE_GIVES: ItemKind[] = ['log', 'log', 'log', 'stick', 'stick'];
const holds = (ctx: ToolContext, kind: ItemKind): boolean => ctx.agent.inventory.some((id) => ctx.world.items.get(id)?.kind === kind);
/** The pickaxe check (Task 3.9, P14): a stone pickaxe or a wooden one in hand. */
const hasPickaxe = (ctx: ToolContext): boolean => holds(ctx, 'pickaxe') || holds(ctx, 'wooden_pickaxe');
/** How long mining a block takes: the stone pickaxe's time, or the wooden one's when that is the only one held. */
const mineSeconds = (ctx: ToolContext): number => (holds(ctx, 'pickaxe') ? GATHER_SECONDS.mine : GATHER_SECONDS.mineWooden);
/** No pickaxe in hand: with craft on, the words name both recipes (Task 3.9); else the plain words (Ruling GB). */
const noPickaxe = (ctx: ToolContext): Outcome => ({
  ok: false,
  message: hasTool(ctx, 'craft')
    ? 'You need a pickaxe to break rock: a wooden one (2 planks and 2 sticks) or a stone one (2 sticks and 2 stones).'
    : 'You need a pickaxe to break rock.',
});
/** The centre of the voxel column holding (x, y), at the ground's datum. */
const columnAt = (w: World, p: XY): XY => { const c = w.grid.centerOf(...w.grid.cellOf(p.x, p.y, 0)); return { x: c.x, y: c.y }; };
/** "a, b and c". */
const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Within the agent's reach: the block's centre `across` metres away at most, and between well below its feet and above its head. */
function inReach(ctx: ToolContext, cell: number, across = WORK_REACH): boolean {
  const c = centreOf(ctx.world, cell);
  const feet = ctx.agent.pos.h;
  return dist2(ctx.agent.pos, c) <= across + EPS && c.h >= feet - REACH_H.down && c.h <= feet + REACH_H.up;
}

/**
 * Sets the cells to `b` through World.setBlock (`owner`: the agent that built them; otherwise they are nobody's), and
 * rebuilds the walk map round each of their columns at once (Ruling FJ), so a walk planned straight after already goes
 * round a new wall or through a dug-out gap (Stage 6 Review Focus 3).
 */
export function edit(ctx: ToolContext, cells: number[], b: number, owner?: AgentId): void {
  const { world, nav } = ctx;
  for (const c of cells) world.setBlock(...world.grid.fromIndex(c), b, owner);
  for (const col of new Set(cells.map((c) => c % slabOf(world)))) {
    const p = centreOf(world, col);
    nav.rebuildAround(p.x, p.y);
  }
}

/** A sapling (Task 7.3) standing on this floor cell: one of the four columns round its spot, the cell's top its ground. */
function saplingOn(w: World, cell: number): WorldObject | undefined {
  const c = centreOf(w, cell);
  return [...w.objects.values()].find((o) => o.kind === 'sapling'
    && Math.abs(o.pos.x - c.x) < CELL && Math.abs(o.pos.y - c.y) < CELL && Math.abs(o.pos.h - (c.h + CELL / 2)) < CELL / 2);
}

/**
 * Takes the block away and gives what it yields to the agent (into its bag, or at its feet when it is full). A
 * flower on it goes with it, and whatever stood on it comes down. Taking what isn't nature and isn't the agent's own is
 * vandalism, by the law's one rule for whose a cell is (ownerOfCell, Ruling AV). A sapling growing on it (Task 7.3) is
 * dug out with it: its planter's, so digging out another's is vandalism too (Ruling GD).
 */
function take(ctx: ToolContext, cell: number, way: Way): Outcome {
  const { world } = ctx;
  const b = world.grid.data[cell];
  const owner = ownerOfCell(world, cell);
  const block = `${blockName(b)} block at ${xyz(centreOf(world, cell))}`;
  const above = cell + slabOf(world);
  const on = world.grid.data[above];
  const flower = on !== undefined && on !== B.Air && !isSolid(on) && !isLiquid(on);
  const sapling = saplingOn(world, cell);
  edit(ctx, flower ? [cell, above] : [cell], B.Air);
  const fell = comeDown(ctx, [cell]);
  const got = gotWords(ctx, [way.gives[b]!]);
  const said = owner === 'nature'
    ? `You ${way.verb[1]} a ${block}.`
    : vandalised(ctx, owner, block, (whose) => (whose ? `${whose} ${block}` : `a public ${block}`), way.verb);
  let gone = '';
  if (sapling) {
    world.removeObject(sapling.id);
    const planter = typeof sapling.state.planter === 'string' && world.agents.has(sapling.state.planter as AgentId) ? (sapling.state.planter as AgentId) : 'public';
    gone = ` ${vandalised(ctx, planter, sapling.id, (whose) => `${whose ?? 'the'} sapling (${sapling.id})`, way.verb)}`;
  }
  return { ok: true, message: `${said} ${got}${fell}${gone}` };
}

/** Gives the agent these items, each its own, and says what it got and what had to go at its feet. */
function gotWords(ctx: ToolContext, kinds: ItemKind[]): string {
  const got = kinds.map((k) => receive(ctx, k));
  const name = (it: Item) => `${itemPhrase(it.kind)} (${it.id})`;
  const down = got.filter((g) => !g.held).map((g) => name(g.item));
  const feet = down.length ? ` Your bag is full, so ${list(down)} ${down.length === 1 ? 'lies' : 'lie'} at your feet.` : '';
  return `You got ${list(got.map((g) => name(g.item)))}.${feet}`;
}

// ---------- dig and mine: the floor block at a spot ----------

/**
 * The floor block at (x, y), what x,y with no height names (build's "on top", dig's and mine's floor): the highest solid
 * one that isn't overhead (under any canopy or roof), read as the walk map and floorH read it (World.floorUnder: a doorway's
 * threshold under its lintel), or null. A roof an agent built (a ceiling, Task 3.9) counts only when it is over `feet` (the
 * one at work, housekeeping part 2, H1 item 44): from inside the room it is the room's floor; from on top of the roof, or on
 * a tower beside a deck of one's own at its height, it is the roof's or the deck's top. With no `feet`, its floor.
 */
export function floorCell(w: World, x: number, y: number, feet = -Infinity): number | null {
  const g = w.grid;
  const [i, j] = g.cellOf(x, y, 0);
  for (let k = g.dims.nh - 1; k >= 0; k--) {
    const b = g.get(i, j, k);
    if (!isSolid(b) || isOverhead(b)) continue;
    const floor = w.floorUnder(i, j, k);
    if (floor === k || !w.cellOwner.has(g.index(i, j, k))) return g.index(i, j, floor);
    let under = k;                                                           // the roof's underside: its lowest built block
    while (under > 0 && w.cellOwner.has(g.index(i, j, under - 1)) && isSolid(g.get(i, j, under - 1))) under--;
    return g.index(i, j, feet < g.dims.h0 + under * CELL - EPS ? floor : k);
  }
  return null;
}

/**
 * Why `way` can't take the floor block at (x, y) (floorCell, for `feet`): there is none, it is the sea floor, it is under
 * water (or the sea), or blockRefusal (`ofKind` as there).
 */
function floorRefusal(w: World, x: number, y: number, way: Way, ofKind = true, feet = -Infinity): Outcome | null {
  const cell = floorCell(w, x, y, feet);
  if (cell === null) return { ok: false, message: `There's nothing there to ${way.tool}.` };
  if (w.grid.fromIndex(cell)[2] <= LOWEST_K) return SEA_FLOOR;
  if (w.isSea(x, y) || isLiquid(w.grid.data[cell + slabOf(w)])) return { ok: false, message: `You can't ${way.tool} under water.` };
  return blockRefusal(w, cell, way, ofKind);
}

/**
 * The work on one block the agent reaches now, `seconds` of it: dig's and mine's (one timed activity). At its end
 * everything is checked again: `still` (the block is the one it was, and may still be taken), whoever stepped onto it, a
 * trap (someone may have built round the hole), the reach and, to mine, the pickaxe.
 */
function workOn(ctx: ToolContext, way: Way, cell: number, seconds: number, still: () => Outcome | null): ToolResult {
  return timed(ctx, seconds, way.label, () => {
    const again = still() ?? standingOn(ctx, cell) ?? pitRefusal(ctx, cell) ?? (inReach(ctx, cell) ? null : OUT_OF_REACH);
    if (again) return again;
    if (way === MINE && !hasPickaxe(ctx)) return noPickaxe(ctx);
    return take(ctx, cell, way);
  }, 'idle', { work: way.tool });
}

/** Digs the floor block at `at` (floorCell): after a walk to within 2 m of it if need be, workOn. (Mine has mineCell.) */
function work(ctx: ToolContext, way: Way, at: XY, seconds: number): ToolResult {
  const { world } = ctx;
  const feet = ctx.agent.pos.h;
  if (!world.inBounds(at.x, at.y)) return OUTSIDE;
  const col = columnAt(world, at);
  const no = floorRefusal(world, col.x, col.y, way, true, feet);
  if (no) return no;
  const spot = `${col.x},${col.y}`;
  if (dist2(ctx.agent.pos, col) > WORK_REACH + EPS) return walkThen(ctx, col, `the spot ${spot}`, WORK_REACH, { tool: way.tool, args: { at: spot } });
  const cell = floorCell(world, col.x, col.y, feet)!;
  const there = standingOn(ctx, cell) ?? pitRefusal(ctx, cell);
  if (there) return there;
  if (!inReach(ctx, cell)) return OUT_OF_REACH;
  return workOn(ctx, way, cell, seconds, () => (floorCell(world, col.x, col.y, feet) !== cell ? GONE : floorRefusal(world, col.x, col.y, way, true, feet)));
}

/** Why `mine` can't take this very block (x,y,h): nothing solid there, the sea floor, under water, blockRefusal, or no open side. */
function cellRefusal(w: World, cell: number): Outcome | null {
  if (!isSolid(w.grid.data[cell])) return { ok: false, message: `There's nothing there to ${MINE.tool}.` };
  if (w.grid.fromIndex(cell)[2] <= LOWEST_K) return SEA_FLOOR;
  if (underWater(w, cell)) return { ok: false, message: `You can't ${MINE.tool} under water.` };
  return blockRefusal(w, cell, MINE) ?? (openSide(w, cell) ? null : BURIED);
}

/**
 * Mines this block (Task 1.5: given as x,y,h, or the one mineableNear found): at once when the agent reaches it, else
 * after a walk to `stand` (by default the nearest place to stand, standFor), then `mine` at its x,y,h again. An agent
 * already at the stand that still can't reach it is told so; it never walks again.
 */
function mineCell(ctx: ToolContext, cell: number, stand?: Pos): ToolResult {
  const { world } = ctx;
  const no = cellRefusal(world, cell) ?? standingOn(ctx, cell) ?? pitRefusal(ctx, cell);
  if (no) return no;
  const b = world.grid.data[cell];
  if (!inReach(ctx, cell)) {
    const to = stand ?? standFor(ctx, cell);
    if (!to) return NO_STAND;
    if (dist2(ctx.agent.pos, to) <= AT_STAND + EPS) return OUT_OF_REACH;
    const at = xyz(centreOf(world, cell));
    return walkThen(ctx, to, `the ${blockName(b)} at ${at}`, AT_STAND, { tool: MINE.tool, args: { at } });
  }
  return workOn(ctx, MINE, cell, mineSeconds(ctx), () => (world.grid.data[cell] !== b ? GONE : cellRefusal(world, cell)));
}

/** The nearest bare block mineableNear finds round `near`, mined; or the words that there is none (NO_BARE_ROCK). */
function mineNear(ctx: ToolContext, near: XY, r: number, natureOnly: boolean, where: string): ToolResult {
  const found = mineableNear(ctx, near, r, natureOnly);
  return found ? mineCell(ctx, found.cell, found.stand) : { ok: false, message: NO_BARE_ROCK(r, where) };
}

/** Where a spot named in words is: x,y, a place or an id (never a person). */
function spotOf(ctx: ToolContext, raw: string): XY | Outcome {
  const text = raw.trim();
  if (!text) return { ok: false, message: SPOT_GUIDE };
  const t = ctx.world.resolveTarget(text, ctx.agent.pos, ctx.agent.id, hostOf(ctx.world, ctx.sys.homes, ctx.agent.id));
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind === 'agent') return { ok: false, message: SPOT_GUIDE };
  return t.at;
}

/**
 * A spot `mine` works at or near. `named`: the agent gave it as x,y itself, so its top block is taken whoever's it is;
 * a spot found from a place, a thing or a person isn't (Ruling LP, fix round 2).
 */
export type MineSpot = XY & { named?: boolean };

/**
 * Mines at or near the spot x,y with a held pickaxe (15 s; 30 s with only a wooden one): its floor block (floorCell, for
 * the miner's feet) when that is stone, rock, cave rock or stone brick (a stone, or a stone block from stone brick), as
 * mineCell mines it, after a walk to where it is in reach (fix
 * round 1, MINOR 1), when the spot was `named` or the block is nature's or the agent's own; else the nearest bare one
 * within 2 m of it that is nature's or the agent's own (Ruling LP: only a block named is taken from someone). The track,
 * the sea floor, water and what something needs are refused as before. `use pickaxe` on a spot runs this too (Ruling
 * AR: one code path; ToolSystems.mine). A prisoner can't.
 */
export function mineAt(ctx: ToolContext, at: MineSpot): ToolResult {
  const { world } = ctx;
  if (ctx.sys.jailed?.(ctx.agent.id)) return { ok: false, message: JAILED_DIG };
  if (!hasPickaxe(ctx)) return noPickaxe(ctx);
  if (!world.inBounds(at.x, at.y)) return OUTSIDE;
  const col = columnAt(world, at);
  const no = floorRefusal(world, col.x, col.y, MINE, false, ctx.agent.pos.h);
  if (no) return no;
  const top = floorCell(world, col.x, col.y, ctx.agent.pos.h)!;
  const owner = ownerOfCell(world, top);
  const mayTake = at.named === true || owner === 'nature' || owner === ctx.agent.id;
  if (MINE.gives[world.grid.data[top]] && mayTake) return mineCell(ctx, top);
  return mineNear(ctx, at, NEAR_SPOT, false, `the spot ${col.x},${col.y}`);
}

/** Chips the big rock as `use pickaxe` on it does, after a walk up to it if need be (Task 1.5). */
function chipRock(ctx: ToolContext, rock: Item): ToolResult {
  if (!hasPickaxe(ctx)) return noPickaxe(ctx);
  const chip = () => (hasPickaxe(ctx) ? chipBigRock(ctx, rock) : noPickaxe(ctx));
  if (rock.heldBy === ctx.agent.id || dist2(ctx.agent.pos, rock.pos) <= REACH) return chip();
  return walkUpTo(ctx, rock.pos, `the ${itemLabel(rock)}`, REACH, chip);
}

/** How far round a place or a thing `mine` looks: its own radius, but at least 3 m and at most 15 m (Task 1.5). */
const searchRadius = (r: number): number => Math.min(15, Math.max(3, r));

/**
 * mine, by what `at` says (Task 1.5): x,y,h is that block (mineCell); x,y is at or near the spot (mineAt); a place or a
 * thing (an object, or an item lying about) is the nearest bare block of nature's in it or round it (mineableNear), so no
 * one's block is taken by accident; a loose stone is to be picked up; the big rock chips, named by its id or by a place it
 * lies in (Ruling LQ: "mine at big rock").
 */
function mine(ctx: ToolContext, raw: string): ToolResult {
  const { world, agent } = ctx;
  if (ctx.sys.jailed?.(agent.id)) return { ok: false, message: JAILED_DIG };
  const text = raw.trim();
  if (!text) return { ok: false, message: SPOT_GUIDE };
  const m = SPOT.exec(text);
  if (m?.[3] !== undefined) {
    if (!hasPickaxe(ctx)) return noPickaxe(ctx);
    const [x, y, h] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!world.inBounds(x, y)) return OUTSIDE;
    const cell = cellAt(world, x, y, h);
    return cell === null ? { ok: false, message: `There's nothing there to ${MINE.tool}.` } : mineCell(ctx, cell);
  }
  const t = world.resolveTarget(text, agent.pos);
  switch (t.kind) {
    case 'error': return { ok: false, message: t.message };
    case 'agent': return { ok: false, message: SPOT_GUIDE };
    case 'item': {
      if (t.item.kind === 'stone') return { ok: false, message: `${t.item.id} is a loose stone: pick it up instead.` };
      if (t.item.kind === 'big_rock') return chipRock(ctx, t.item);
      if (!hasPickaxe(ctx)) return noPickaxe(ctx);
      return mineNear(ctx, t.at, searchRadius(0), true, `the ${itemLabel(t.item)}`);   // a thing lying about, of no size
    }
    case 'place': {
      if (!hasPickaxe(ctx)) return noPickaxe(ctx);
      const rock = bigRockIn(world, t.place, agent.pos);                 // "the big rock" names the rock (Ruling LQ)
      const chipped = rock ? chipRock(ctx, rock) : null;
      if (chipped?.ok) return chipped;
      // A rock that sheds nothing (no room round it, or no way to it): the place's stone instead, or the rock's words.
      const r = searchRadius(t.place.radius);
      const mined = mineNear(ctx, t.place.center, r, true, `the ${t.place.name}`);
      return !mined.ok && chipped ? chipped : mined;
    }
    case 'object': {
      if (!hasPickaxe(ctx)) return noPickaxe(ctx);
      const r = searchRadius(t.obj.radius);
      return mineNear(ctx, t.obj.pos, r, true, `the ${objectLabel(t.obj)}`);
    }
    default: return mineAt(ctx, { ...t.at, named: true });              // a spot as x,y: named
  }
}

function dig(ctx: ToolContext, raw: string): ToolResult {
  if (ctx.sys.jailed?.(ctx.agent.id)) return { ok: false, message: JAILED_DIG };
  const at = spotOf(ctx, raw);
  return 'ok' in at ? at : work(ctx, DIG, at, GATHER_SECONDS.dig);
}

// ---------- chop: a tree, or a block of planks or logs ----------

const chopSeconds = (ctx: ToolContext): number => (holds(ctx, 'axe') ? GATHER_SECONDS.chopWithAxe : GATHER_SECONDS.chopByHand);

/** The tree or palm a cell is part of, if any (only trees standing within TREE_SPAN of it can be). A built block never is. */
function treeOf(w: World, cell: number): WorldObject | undefined {
  if (!TREE_BLOCKS.has(w.grid.data[cell]) || w.cellOwner.has(cell)) return undefined;
  const c = centreOf(w, cell);
  for (const o of w.objects.values()) if (TREE_KINDS.has(o.kind) && dist2(o.pos, c) <= TREE_SPAN && cellsOf(o).includes(cell)) return o;
  return undefined;
}

/**
 * What felling the tree takes: the cells it was made of that still hold a tree block and are still nature (a block
 * something else put there since stays).
 */
function treeCells(w: World, tree: WorldObject): number[] {
  return cellsOf(tree).filter((c) => TREE_BLOCKS.has(w.grid.data[c]) && !w.isTrackCell(c) && ownerOfCell(w, c) === 'nature');
}

/**
 * Someone up in the tree (Task 7.3's climb_tree): it can't be chopped down under them (Ruling GE, like Ruling FL's agent
 * standing on a block), nor under the chopper itself.
 */
function climbedBy(ctx: ToolContext, tree: WorldObject): Outcome | null {
  for (const a of ctx.world.agents.values()) {
    if (a.alive && a.upIn === tree.id) return { ok: false, message: a.id === ctx.agent.id ? "You're up in that tree." : `${a.name} is up in that tree.` };
  }
  return null;
}

/**
 * The tree comes down: its cells go, and so does the tree; the agent gets 3 logs and 2 sticks. Never a crime: trees are
 * nature, a tree grown from a sapling too (Ruling GD).
 */
function fellTree(ctx: ToolContext, tree: WorldObject): Outcome {
  const { world } = ctx;
  if (world.objects.get(tree.id) !== tree) return { ok: false, message: `The ${objectLabel(tree)} is gone.` };
  const up = climbedBy(ctx, tree);
  if (up) return up;
  if (dist2(ctx.agent.pos, tree.pos) > WORK_REACH + EPS) return { ok: false, message: `The ${objectLabel(tree)} is out of your reach.` };
  const cells = treeCells(world, tree);
  edit(ctx, cells, B.Air);
  world.removeObject(tree.id);
  const fell = comeDown(ctx, cells);
  return { ok: true, message: `You chopped down the ${objectLabel(tree)}. ${gotWords(ctx, TREE_GIVES)}${fell}` };
}

/** Chops a tree down, after a walk to within 2 m of its trunk if need be: 20 s with an axe in hand, 60 s without. */
function chopTree(ctx: ToolContext, tree: WorldObject): ToolResult {
  const { world, agent } = ctx;
  if (world.objects.get(tree.id) !== tree) return { ok: false, message: `The ${objectLabel(tree)} is gone.` };
  const up = climbedBy(ctx, tree);
  if (up) return up;
  if (dist2(agent.pos, tree.pos) > WORK_REACH + EPS) {
    return walkThen(ctx, tree.pos, `the ${objectLabel(tree)}`, WORK_REACH, { tool: 'chop', args: { target: tree.id } });
  }
  return timed(ctx, chopSeconds(ctx), 'chopping down a tree', () => fellTree(ctx, tree), 'idle', { work: 'chop' });
}

/** Why the cell can't be chopped: a tree's cell always can (the tree comes down whole); otherwise as blockRefusal says. */
const woodRefusal = (w: World, cell: number): Outcome | null => (treeOf(w, cell) ? null : blockRefusal(w, cell, CHOP));
const isWood = (w: World, cell: number): boolean => CHOP.gives[w.grid.data[cell]] !== undefined || treeOf(w, cell) !== undefined;

/** Why nothing in the column at (x, y) can be chopped, checked before walking there: the top wood block's reason, or NO_WOOD. */
function columnRefusal(w: World, x: number, y: number): Outcome | null {
  const [i, j] = w.grid.cellOf(x, y, 0);
  let top: Outcome | null = null;
  for (let k = w.grid.dims.nh - 1; k >= 0; k--) {
    const cell = w.grid.index(i, j, k);
    if (!isSolid(w.grid.data[cell]) || !isWood(w, cell)) continue;
    const no = woodRefusal(w, cell);
    if (!no) return null;
    top ??= no;
  }
  return top ?? NO_WOOD;
}

/** The highest block of wood in the column at (x, y) within the agent's reach, or null. */
function highestWood(ctx: ToolContext, x: number, y: number): number | null {
  const { world: w } = ctx;
  const [i, j] = w.grid.cellOf(x, y, 0);
  for (let k = w.grid.dims.nh - 1; k >= 0; k--) {
    const cell = w.grid.index(i, j, k);
    if (isSolid(w.grid.data[cell]) && isWood(w, cell) && inReach(ctx, cell)) return cell;
  }
  return null;
}

/** Chops at x,y (the highest wood there within reach) or x,y,h (that block); a tree's block fells the whole tree. */
function chopSpot(ctx: ToolContext, text: string, s: { x: number; y: number; h: number | null }): ToolResult {
  const { world, agent } = ctx;
  if (!world.inBounds(s.x, s.y)) return OUTSIDE;
  const named = s.h === null ? null : cellAt(world, s.x, s.y, s.h);
  if (s.h !== null && (named === null || !isSolid(world.grid.data[named]))) return NO_WOOD;
  const col = columnAt(world, s);
  if (dist2(agent.pos, col) > WORK_REACH + EPS) {
    const before = named === null ? columnRefusal(world, s.x, s.y) : woodRefusal(world, named);
    if (before) return before;
    return walkThen(ctx, col, `the spot ${s.x},${s.y}`, WORK_REACH, { tool: 'chop', args: { target: text } });
  }
  const cell = named ?? highestWood(ctx, s.x, s.y);
  if (cell === null) return columnRefusal(world, s.x, s.y) ?? { ok: false, message: "There's no wood there within your reach." };
  const tree = treeOf(world, cell);
  if (tree) return chopTree(ctx, tree);
  const no = woodRefusal(world, cell);
  if (no) return no;
  if (!inReach(ctx, cell)) return OUT_OF_REACH;
  const b = world.grid.data[cell];
  return timed(ctx, chopSeconds(ctx), CHOP.label, () => {
    if (world.grid.data[cell] !== b) return GONE;
    return woodRefusal(world, cell) ?? (inReach(ctx, cell) ? take(ctx, cell, CHOP) : OUT_OF_REACH);
  }, 'idle', { work: 'chop' });
}

function chop(ctx: ToolContext, raw: string): ToolResult {
  const { world, agent } = ctx;
  if (ctx.sys.jailed?.(agent.id)) return JAILED_CHOP;
  const text = raw.trim();
  if (!text) return { ok: false, message: CHOP_GUIDE };
  const m = SPOT.exec(text);
  if (m) return chopSpot(ctx, text, { x: Number(m[1]), y: Number(m[2]), h: m[3] === undefined ? null : Number(m[3]) });
  const t = world.resolveTarget(text, agent.pos);
  switch (t.kind) {
    case 'error': return { ok: false, message: t.message };
    case 'agent': return { ok: false, message: "You can't chop people." };
    case 'item': return { ok: false, message: `You can't chop the ${itemLabel(t.item)}.` };
    case 'object': return TREE_KINDS.has(t.obj.kind) ? chopTree(ctx, t.obj) : chopObjectRefusal(world, t.obj);
    default: return { ok: false, message: CHOP_GUIDE };
  }
}

/**
 * chop on a thing that isn't a tree, by its name: it takes a block as x,y or x,y,h. When the thing's own spot holds a block of
 * nature's wood that isn't a standing tree's (a fallen log's), the words give that block as x,y,h, since an agent sees things
 * only by direction (7.10B). A tree's cells over the spot are passed over, so the block named is never the tree's.
 */
function chopObjectRefusal(w: World, o: WorldObject): Outcome {
  const at = w.inBounds(o.pos.x, o.pos.y) ? w.grid.cellOf(o.pos.x, o.pos.y, 0) : null;
  let block: number | null = null;
  for (let k = w.grid.dims.nh - 1; at && k >= 0 && block === null; k--) {
    const cell = w.grid.index(at[0], at[1], k);
    const own = isSolid(w.grid.data[cell]) && CHOP.gives[w.grid.data[cell]] !== undefined && !treeOf(w, cell);
    if (own && !blockRefusal(w, cell, CHOP) && ownerOfCell(w, cell) === 'nature') block = cell;
  }
  const like = block === null ? '' : `, like ${xyz(centreOf(w, block))}`;
  return { ok: false, message: `To chop a block of the ${objectLabel(o)}, give the block as x,y or x,y,h${like}.` };
}

// ---------- craft ----------

const NEAR_FIRE: Outcome = { ok: false, message: 'You need to be near a lit fire for that.' };
const RECIPE_GUIDE = `Say what to craft: ${RECIPES.map((r) => ITEM_DEFS[r.name].name).join(', ')}.`;
type Missing = Extract<Gathered, { ok: false }>;

/** " (the stick nearby is Blue's)" when items of that kind in reach are another agent's, which don't count (Ruling FK); else ''. */
function theirsWords(g: Missing, kind: ItemKind): string {
  const theirs = g.others[kind];
  if (!theirs) return '';
  const names = list(theirs.owners.map((o) => `${o.name}'s`));
  return theirs.count === 1 ? ` (the ${noun(kind, 1)} nearby is ${names})` : ` (the ${noun(kind, 2)} nearby are ${names})`;
}

/** "1 stick (the stick nearby is Blue's)": what is missing, as "You're missing: …" goes on. */
export function missingParts(g: Missing): string {
  return (Object.entries(g.missing) as [ItemKind, number][]).map(([kind, n]) => `${n} ${noun(kind, n)}${theirsWords(g, kind)}`).join(', ');
}

/** "You're missing: 1 stick (the stick nearby is Blue's)." */
const missingWords = (g: Missing): string => `You're missing: ${missingParts(g)}.`;

/** Why the recipe can't be made right now, or the items it would use, in the order they are taken. */
function craftCheck(ctx: ToolContext, r: Recipe): Outcome | { ids: string[] } {
  const { world, agent } = ctx;
  const got = gatherMaterials(world, agent, r.needs, ctx.sys.homes);
  if (!got.ok) return { ok: false, message: missingWords(got) };
  if (r.name === 'torch' && raining(ctx)) return { ok: false, message: TORCH_RAIN };
  if (r.nearLitFire && !litFireNear(world, agent.pos)) return NEAR_FIRE;
  return { ids: got.itemIds };
}

/** Takes the items, makes the products (the torch exactly as light_torch does, Note D6) and says what was made. */
function make(ctx: ToolContext, r: Recipe, ids: string[]): Outcome {
  const { world, agent } = ctx;
  const made: { item: Item; held: boolean }[] = [];
  if (r.name === 'torch') {
    const stick = world.items.get(ids[0])!;
    if (stick.heldBy !== agent.id && !bagFull(world, agent, 'torch')) grab(world, agent, stick);
    const torch = lightTorchFrom(world, agent, stick, ctx.sys.homes);
    made.push({ item: torch, held: torch.heldBy === agent.id });
  } else {
    for (const id of ids) {
      agent.inventory = agent.inventory.filter((h) => h !== id);
      world.removeItem(id);
    }
    for (let i = 0; i < r.makes; i++) made.push(receive(ctx, r.name));
  }
  const down = made.filter((m) => !m.held).length;
  // One thing made and left at the feet is named by its id (Task 3.9's review): a made chest or door reads like the objects.
  const named = made.length === 1 ? ` (${made[0].item.id})` : '';
  const feet = down === 0 ? ''
    : ` Your bag is full, so ${down === made.length ? (down === 1 ? 'it lies' : 'they lie') : `${down} of them ${down === 1 ? 'lies' : 'lie'}`} at your feet${named}.`;
  return { ok: true, message: `You made ${r.makes} ${noun(r.name, r.makes)}.${feet}` };
}

/** Crafts a recipe from what is held and what lies within 2 m: checked now, taken up for its seconds, and checked again at the end. */
function craft(ctx: ToolContext, raw: string): ToolResult {
  const text = raw.trim();
  if (!text) return { ok: false, message: RECIPE_GUIDE };
  const r = recipeNamed(text);
  if (!r) return { ok: false, message: `You can't craft "${text}". ${RECIPE_GUIDE}` };
  const first = craftCheck(ctx, r);
  if ('ok' in first) return first;
  return timed(ctx, r.seconds, `crafting ${itemPhrase(r.name)}`, () => {
    const again = craftCheck(ctx, r);
    return 'ok' in again ? again : make(ctx, r, again.ids);
  }, 'idle', { work: 'craft' });
}

// ---------- build ----------

const MATERIALS = Object.keys(BUILD_BLOCKS) as ItemKind[];
/** Island seconds to place one block. */
const BUILD_SECONDS = 3;
/** How near (across, metres) the agent builds: the walk there stops this close. */
const BUILD_REACH = 3;
/** Nothing is built above this height, in metres (Stage 6 Global Constraints). */
const BUILD_TOP = 20;
/** The cell under a block, then the four beside it: one of them must be solid. */
const SUPPORT: [di: number, dj: number, dk: number][] = [[0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];

const NO_SUPPORT: Outcome = { ok: false, message: 'Blocks need something solid below or beside them.' };
const TOO_HIGH: Outcome = { ok: false, message: `Nothing can be built above ${BUILD_TOP} m.` };
const FILLED: Outcome = { ok: false, message: "There's already a block there." };
const UNDER_WATER: Outcome = { ok: false, message: "You can't build under water." };
const SPOT_OUT_OF_REACH: Outcome = { ok: false, message: 'That spot is out of your reach.' };
const TOO_HIGH_TO_REACH: Outcome = { ok: false, message: 'That spot is too high to reach; build steps up to it.' };
const MATERIAL_GUIDE = `Say what to build with: ${MATERIALS.map((k) => ITEM_DEFS[k].name).join(', ')}.`;

export const materialNamed = (word: string): ItemKind | undefined => MATERIALS.find((k) => matchesKind(k, word));

/**
 * The cell a block goes in: the one at `height` (metres) in the column, or the one on its floor (floorCell, for the builder's
 * `feet`). Null outside the grid.
 */
function siteOf(w: World, col: XY, height: number | null, feet: number): number | null {
  if (height !== null) return cellAt(w, col.x, col.y, height);
  const floor = floorCell(w, col.x, col.y, feet);
  if (floor === null) return cellAt(w, col.x, col.y, w.grid.dims.h0);
  const on = floor + slabOf(w);
  return on < w.grid.data.length ? on : null;
}

/** Whoever's body is in the cell (its column, from its feet up to its head), or whatever lies there. */
function inTheWay(ctx: ToolContext, cell: number): Outcome | null {
  const { world: w } = ctx;
  const [ci, cj, k] = w.grid.fromIndex(cell);
  const bottom = w.grid.dims.h0 + k * CELL;
  for (const a of w.agents.values()) {
    const [i, j] = w.grid.cellOf(a.pos.x, a.pos.y, 0);
    if (!a.alive || i !== ci || j !== cj || bottom >= a.pos.h + BODY_H - EPS || bottom + CELL <= a.pos.h + EPS) continue;
    return { ok: false, message: a.id === ctx.agent.id ? 'You are standing there.' : `${a.name} is standing there.` };
  }
  for (const it of w.items.values()) {
    if (it.heldBy === null && it.vel === null && cellAt(w, it.pos.x, it.pos.y, it.pos.h) === cell) {
      return { ok: false, message: `The ${itemLabel(it)} is lying there.` };
    }
  }
  return null;
}

/**
 * Why no block can go in this cell, or null (Stage 6 Review Focus 1, Ruling FM): above 20 m; on or over the running
 * track; a block there already; under water; part of, right under or on something a world object needs (Ruling EX, as for
 * dig); in another agent's home, its walls, doorway and windows too (unless `shared` and the agent lives there, a partner
 * who moved in: a chest it sets down, Task 3.9); with nothing solid below or beside it (unless `supported`: Task 7.4's
 * sandcastle goes up from the floor whole); or someone or something in the way.
 */
export function buildRefusal(ctx: ToolContext, cell: number, supported = false, shared = false): Outcome | null {
  const { world: w, agent } = ctx;
  const c = centreOf(w, cell);
  if (c.h + CELL / 2 > BUILD_TOP + EPS) return TOO_HIGH;
  const floor = floorCell(w, c.x, c.y);
  if (floor !== null && w.isTrackCell(floor)) return TRACK;
  const b = w.grid.data[cell];
  if (isSolid(b)) return FILLED;
  if (isLiquid(b) || (c.h < 0 && w.isSea(c.x, c.y))) return UNDER_WATER;
  const o = neededBy(w, cell) ?? (cell >= slabOf(w) ? neededBy(w, cell - slabOf(w)) : undefined);
  if (o) return leaveItBe(o);
  const home = ctx.sys.homes?.lotOwnerAt(c.x, c.y) ?? null;
  const livesThere = home === agent.id || (shared && ctx.sys.homes?.livesIn(home, agent.id) === true);
  if (home !== null && !livesThere) return { ok: false, message: `That's ${w.agents.get(home)?.name ?? 'someone else'}'s home.` };
  const [i, j, k] = w.grid.fromIndex(cell);
  if (!supported && !SUPPORT.some(([di, dj, dk]) => isSolid(w.grid.get(i + di, j + dj, k + dk)))) return NO_SUPPORT;
  return inTheWay(ctx, cell);
}

/**
 * Why a body with its feet at `feet` can't reach the cell up or down, or null (Ruling FQ: as gathering reaches, about
 * 2.25 m above the feet and 2 m below them).
 */
function heightRefusal(w: World, cell: number, feet: number): Outcome | null {
  const h = centreOf(w, cell).h;
  if (h > feet + REACH_H.up + EPS) return TOO_HIGH_TO_REACH;
  return h < feet - REACH_H.down - EPS ? SPOT_OUT_OF_REACH : null;
}

/** The item a block is made of: held first, then lying within 2 m; the agent's own or nobody's (Ruling FK). */
function materialFor(ctx: ToolContext, kind: ItemKind): Item | Outcome {
  const got = gatherMaterials(ctx.world, ctx.agent, { [kind]: 1 }, ctx.sys.homes);
  if (got.ok) return ctx.world.items.get(got.itemIds[0])!;
  return { ok: false, message: `You have no ${ITEM_DEFS[kind].name}${theirsWords(got, kind)}.` };
}

/** How tall the build through this cell is, in metres: the run of built cells in its column, on whatever is under it. */
function builtHeight(w: World, cell: number): number {
  const slab = slabOf(w);
  let n = 1;
  for (let c = cell - slab; c >= 0 && w.cellOwner.has(c); c -= slab) n++;
  for (let c = cell + slab; c < w.grid.data.length && w.cellOwner.has(c); c += slab) n++;
  return n * CELL;
}

/** Uses up the material and puts the block, the builder's own; the record book hears how tall the build there is now. */
function place(ctx: ToolContext, kind: ItemKind, cell: number, item: Item): Outcome {
  const { world, agent } = ctx;
  agent.inventory = agent.inventory.filter((id) => id !== item.id);
  world.removeItem(item.id);
  const b = BUILD_BLOCKS[kind]!;
  edit(ctx, [cell], b, agent.id);
  ctx.records.check(agent.id, 'tallest build', builtHeight(world, cell), 'm', ctx.emit);
  ctx.sys.built?.(cell);                                    // the tower goal counts this life's own cells (Task 8.0i)
  const c = centreOf(world, cell);
  return { ok: true, message: `You placed a ${blockName(b)} block at (${c.x.toFixed(2)}, ${c.y.toFixed(2)}), ${Number((c.h - CELL / 2).toFixed(2))} m up.` };
}

/**
 * Builds one block at a spot (Task 6.3): on top of what is there (on its floor under a roof above the builder: floorCell),
 * or at `height` (metres; also as x,y,h) when something solid is below or beside it. After a walk to within 3 m if need
 * be, it takes 3 s, and at the end everything is checked
 * again (someone may have stepped in, or the material gone). The height it can reach is checked before any walk, from
 * where the walk would end (Ruling FQ).
 */
function build(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const word = String(args.material).trim();
  const kind = materialNamed(word);
  if (!kind) return { ok: false, message: word ? `You can't build with "${word}". ${MATERIAL_GUIDE}` : MATERIAL_GUIDE };
  return buildAt(ctx, kind, String(args.at), typeof args.height === 'number' ? args.height : null);
}

/**
 * Everything `build` does once it has its material, spot and height: place_block with a building material runs this too
 * (Task 1.7), so there is one way to build. `height` null takes the height from an "x,y,h" spot, else the floor of the column (floorCell).
 */
export function buildAt(ctx: ToolContext, kind: ItemKind, at: string, heightArg: number | null): ToolResult {
  const { world, agent } = ctx;
  const text = at.trim();
  const m = SPOT.exec(text);
  const where = m ? { x: Number(m[1]), y: Number(m[2]) } : spotOf(ctx, text);
  if ('ok' in where) return where;
  if (!world.inBounds(where.x, where.y)) return OUTSIDE;
  const height = heightArg ?? (m?.[3] !== undefined ? Number(m[3]) : null);
  const col = columnAt(world, where);
  const cell = siteOf(world, col, height, agent.pos.h);
  if (cell === null) return height !== null && height < 0 ? FILLED : TOO_HIGH;
  const no = buildRefusal(ctx, cell);
  // A height given in the wrong place says where the top is (2026-11-22 run: about 100 such refusals, mostly mistaken heights).
  const top = height !== null && (no === NO_SUPPORT || no === FILLED) ? siteOf(world, col, null, agent.pos.h) : null;
  if (no) return top === null ? no : { ok: false, message: `${no.message} Without a height it goes on top there, ${Number((centreOf(world, top).h - CELL / 2).toFixed(2))} m up.` };
  const spot = `${col.x},${col.y}`;
  if (dist2(agent.pos, col) > BUILD_REACH + EPS) {
    const then = { tool: 'build', args: { material: kind, at: spot, ...(height === null ? {} : { height }) } };
    return walkThen(ctx, col, `the spot ${spot}`, BUILD_REACH, then, (end) => {
      const no = heightRefusal(world, cell, end.h);
      return no ? { ok: false, message: no.message } : null;
    });
  }
  const ready = (): Outcome | Item => buildRefusal(ctx, cell) ?? heightRefusal(world, cell, agent.pos.h)
    ?? (dist2(agent.pos, centreOf(world, cell)) <= BUILD_REACH + EPS ? materialFor(ctx, kind) : SPOT_OUT_OF_REACH);
  const first = ready();
  if ('ok' in first) return first;
  return timed(ctx, BUILD_SECONDS, 'building', () => {
    const again = ready();
    return 'ok' in again ? again : place(ctx, kind, cell, again);
  }, 'idle', { work: 'build' });
}

// ---------- the tools ----------

/** Every Stage 6 tool comes with building and crafting on, for a lone agent too (Ruling EW keeps its acts off the crime book). */
const buildCraft = (run: RunConfig): boolean => run.world.abilities.buildCraft;
const TAIL = 'Into your bag, or at your feet if full; what stood on the block falls. '
  + "If the block is someone else's or a building's, its owner and everyone in sight learn of it.";

/** craft's manual line; it points at check_map's recipe list only while the run has check_map (Ruling GB). */
const craftText = (map: boolean): string =>
  "From materials you hold or that lie within 2 m (held first; only yours or nobody's). A torch is a stick lit at a campfire or fireplace. "
  + `${map ? 'check_map lists each recipe with what it needs. ' : ''}5 to 15 s. Into your bag, or at your feet if full.`;

/**
 * build's manual line. `track`: it says the running track is not built on, as runs on islands of world versions 1 and 2 were
 * told; a version-3 island has no track (Task TR), so its runs' line leaves that out.
 */
function buildText(track: boolean): string {
  return "A block from a material you hold or that lies within 2 m (held first; only yours or nobody's): "
    + 'a plank makes planks, a stone block or a block makes stone brick, a log, dirt or sand a block of its own. '
    + 'It goes on top (under a roof above you, on its floor), or at the height you give when the block below or beside it is solid. '
    + `From within ${BUILD_REACH} m; ${BUILD_SECONDS} s. The block is yours. `
    + `Not ${track ? 'on the running track, ' : ''}in someone else's home or above ${BUILD_TOP} m.`;
}

export const GATHER_TOOLS: ToolDef[] = [
  {
    name: 'chop', stage: 6, kind: 'activity', category: 'working', available: buildCraft,
    params: {
      target: {
        type: 'string', required: true,
        description: 'A tree or palm (an id, or tree for the nearest), or a block of planks or logs as x,y or x,y,h (metres).',
      },
    },
    description: 'A felled tree gives 3 logs and 2 sticks; a block of planks or logs, a plank or a log. '
      + `${GATHER_SECONDS.chopWithAxe} s with an axe in your bag, ${GATHER_SECONDS.chopByHand} without; from within 2 m. ${TAIL}`,
    run: (ctx, args) => chop(ctx, String(args.target)),
  },
  {
    name: 'mine', stage: 6, kind: 'activity', category: 'working', available: buildCraft,
    params: { at: { type: 'string', required: true, description: 'x,y or x,y,h (metres), or a place.' } },
    description: 'With a pickaxe you hold, break stone, rock or cave rock (for a stone) or stone brick (for a stone block): '
      + 'at x,y,h, the floor at x,y or the nearest bare block beside it, or the nearest bare one in a place. '
      + `${GATHER_SECONDS.mine} s, or ${GATHER_SECONDS.mineWooden} with a wooden pickaxe. ${TAIL}`,
    run: (ctx, args) => mine(ctx, String(args.at)),
  },
  {
    name: 'dig', stage: 6, kind: 'activity', category: 'working', available: buildCraft,
    params: { at: { type: 'string', required: true, description: 'x,y (metres), or a place.' } },
    description: 'Dig up the floor block of grass, dirt or sand: grass or dirt gives dirt, sand gives sand. '
      + `${GATHER_SECONDS.dig} s, from within 2 m. ${TAIL}`,
    run: (ctx, args) => dig(ctx, String(args.at)),
  },
  {
    name: 'craft', stage: 6, kind: 'activity', category: 'working', available: buildCraft,
    params: { recipe: { type: 'string', required: true, description: `${RECIPES.map((r) => ITEM_DEFS[r.name].name).join(', ')}.` } },
    description: craftText(true),
    describe: (has) => craftText(has('check_map')),
    run: (ctx, args) => craft(ctx, String(args.recipe)),
  },
  {
    name: 'build', stage: 6, kind: 'activity', category: 'building', available: buildCraft,
    params: {
      // Its line names every material and what each makes, so the param has no words of its own (Task 4.12).
      material: { type: 'string', required: true, description: '' },
      at: { type: 'string', required: true, description: 'x,y (metres), or a place.' },
      height: { type: 'number', description: 'Metres (the h of x,y,h).' },
    },
    description: buildText(true),
    trackless: buildText(false),
    run: build,
  },
];
