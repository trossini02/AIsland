import { B, BLOCKS } from '../../shared/blocks';
import type { ItemKind, ObjectKind, WorldObject } from '../../shared/entities';
import { footCell } from '../law/fire';
import { inRect } from '../law/homes';
import { CELL } from '../voxels';
import type { World } from '../world';
import type { Rect } from '../worldgen/terrain';
import { objectLabel } from './look';
import type { ToolContext } from './registry';
import { cellsOf, centreOf, type Verb } from './vandal';

// What chop, mine and dig may take, and how near they work (Stage 6, Task 6.1). craft.ts (the tools) and mineTarget.ts
// (which block `mine` looks for, Task 1.5) both read it, so neither imports the other.

export type Outcome = { ok: boolean; message: string };

/** How near (across, metres) the agent works a block or a tree: the walk there stops this close. */
export const WORK_REACH = 2;
/** How far below and above its feet an agent reaches a block (its centre), in metres. */
export const REACH_H = { down: 2, up: 2.25 };
/** The grid's lowest layers, the sea floor and what is under it: never taken (Stage 6 Global Constraints). */
export const LOWEST_K = 2;

export const TRACK: Outcome = { ok: false, message: "The running track can't be changed." };
export const SEA_FLOOR: Outcome = { ok: false, message: 'Nothing can be dug below the sea floor.' };

/**
 * What needs the cells it is made of and the ones right under it (Ruling EX): the garden plots, furniture, the police
 * desk and jail cell, the market counter, the onsen pool, the notice board and the well.
 */
const NEEDS_ITS_CELLS = new Set<ObjectKind>([
  'garden_plot', 'bed', 'table', 'chest', 'fireplace', 'desk', 'nameplate', 'library_shelf',
  'police_desk', 'jail_cell', 'market_counter', 'onsen_pool', 'notice_board', 'well',
]);

/** One way of taking a block: the tool, what each block it takes gives, its verb, what the agent is doing meanwhile, and what it can take. */
export interface Way { tool: 'chop' | 'mine' | 'dig'; gives: Partial<Record<number, ItemKind>>; verb: Verb; label: string; only: string }

export const DIG: Way = {
  tool: 'dig', gives: { [B.Grass]: 'dirt', [B.Dirt]: 'dirt', [B.Sand]: 'sand' }, verb: ['dig up', 'dug up'], label: 'digging',
  only: 'You can only dig grass, dirt or sand',
};
/** Cave rock too (Task 1.5): the roof of the cave's tunnel and the mountain over it (its walls and floor are stone). */
export const MINE: Way = {
  tool: 'mine', gives: { [B.Stone]: 'stone', [B.Rock]: 'stone', [B.CaveRock]: 'stone', [B.StoneBrick]: 'stone_block' }, verb: ['mine', 'mined'],
  label: 'mining', only: 'You can only mine stone, rock, cave rock or stone brick',
};
export const CHOP: Way = {
  tool: 'chop', gives: { [B.Planks]: 'plank', [B.Log]: 'log' }, verb: ['chop', 'chopped'], label: 'chopping wood',
  only: 'You can only chop planks or logs',
};

export const blockName = (b: number): string => BLOCKS[b].name.toLowerCase();
export const slabOf = (w: World): number => w.grid.dims.nx * w.grid.dims.ny;

/** The object that needs this cell (Ruling EX): one it is part of or lies right under, or the jail cell it is in. */
export function neededBy(w: World, cell: number): WorldObject | undefined {
  const above = cell + slabOf(w);
  for (const o of w.objects.values()) {
    if (!NEEDS_ITS_CELLS.has(o.kind)) continue;
    const own = cellsOf(o);
    const foot = own.length ? null : footCell(w, o);         // furniture saved before its cells were kept: where it stands
    const cells = own.length ? own : foot === null ? [] : [foot];
    if (cells.includes(cell) || cells.includes(above)) return o;
    const area = o.state.area as Rect | undefined;
    if (area && inRect(centreOf(w, cell), area)) return o;
  }
  return undefined;
}

/** The refusal for a cell an object needs (Ruling EX), the same words for gathering and building. */
export const leaveItBe = (o: WorldObject): Outcome => ({ ok: false, message: `That's part of the ${objectLabel(o)}. Leave it be.` });

/**
 * Why `way` can't take this block, or null: the running track, the sea floor, something that needs it, or (when `ofKind`)
 * another kind of block.
 */
export function blockRefusal(w: World, cell: number, way: Way, ofKind = true): Outcome | null {
  if (w.isTrackCell(cell)) return TRACK;
  if (w.grid.fromIndex(cell)[2] <= LOWEST_K) return SEA_FLOOR;
  const o = neededBy(w, cell);
  if (o) return leaveItBe(o);
  const b = w.grid.data[cell];
  return !ofKind || way.gives[b] ? null : { ok: false, message: `${way.only}; that block is ${blockName(b)}.` };
}

/**
 * Another agent standing on the block (Ruling FL): taking it would drop them. The agent's own block is refused too, by
 * pitRefusal (Ruling LB, plan decision P2), as is a block whose removal would leave a hole nobody could climb out of.
 */
export function standingOn(ctx: ToolContext, cell: number): Outcome | null {
  const { world } = ctx;
  const [ci, cj, k] = world.grid.fromIndex(cell);
  const top = world.grid.dims.h0 + (k + 1) * CELL;
  for (const a of world.agents.values()) {
    if (a.id === ctx.agent.id || !a.alive) continue;
    const [i, j] = world.grid.cellOf(a.pos.x, a.pos.y, 0);
    if (i === ci && j === cj && Math.abs(a.pos.h - top) < CELL) return { ok: false, message: `${a.name} is standing there.` };
  }
  return null;
}
