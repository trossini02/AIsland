import { B } from '../shared/blocks';
import type { Item, ItemKind, Place } from '../shared/entities';
import { dist2, type XY } from '../shared/geometry';
import { ITEM_DEFS } from '../shared/items';
import { toolOn } from '../shared/toolCatalogue';
import { DROPPABLE } from './drops';
import { mayUse, notYours } from './owned';
import { breakBigRock } from './physics';
import { REACH, type World } from './world';
import { bagFull } from './bag';
import { plant } from './tools/survival';
import type { MineSpot } from './tools/craft';
import type { ToolContext, ToolResult } from './tools/registry';

/** A pickaxe blow counts as a 1 m fall for the big rock, enough (over 0.5 m) to shed 1-3 blocks. */
const PICKAXE_BLOW_M = 1;

export const NEEDS_BUILDING = 'Chipping rock needs building abilities.';
/** A pickaxe on rock in a run where the owner switched `mine` off (Task 7.1): `use` is no way round a switch. */
export const NO_MINING = "You can't chip rock on this island.";
/** A prisoner could dig its way out of the jail cell (Task 4.6); Stage 6's dig and mine refuse it in the same words. */
export const JAILED_DIG = "You can't dig or mine while you're in jail.";

const an = (name: string): string => (/^[aeiou]/i.test(name) ? 'an' : 'a');

function shoes(ctx: ToolContext, item: Item): ToolResult {
  const { agent } = ctx;
  if (agent.wearing.includes(item.id)) {
    if (bagFull(ctx.world, agent, item.kind)) return { ok: false, message: 'Your bag is full: put something down first.' };
    agent.wearing = agent.wearing.filter((id) => id !== item.id);
    agent.inventory.push(item.id);
    return { ok: true, message: 'You take off the running shoes and hold them.' };
  }
  agent.inventory = agent.inventory.filter((id) => id !== item.id);   // worn things are out of the bag (Ruling BX)
  agent.wearing.push(item.id);
  return { ok: true, message: 'You put on the running shoes. You run 50% faster.' };
}

/** A pickaxe blow on the big rock, held or within reach: 1-3 blocks break off (`use pickaxe` on it, and `mine` on it, Task 1.5). */
export function chipBigRock(ctx: ToolContext, rock: Item): ToolResult {
  const { world, agent } = ctx;
  if (rock.heldBy !== agent.id && dist2(agent.pos, rock.pos) > REACH) return { ok: false, message: 'Get next to the big rock first.' };
  const n = breakBigRock(world, rock, PICKAXE_BLOW_M, ctx.rng).length;
  return n > 0
    ? { ok: true, message: `You swing the pickaxe at the big rock and ${n} ${n === 1 ? 'block breaks' : 'blocks break'} off.` }
    : { ok: false, message: 'Nothing breaks off; there is no room around the rock.' };
}

/** The big rock lying in a place, within its radius of its centre, nearest `from` (Ruling LQ: "the big rock" names it). */
export function bigRockIn(world: World, place: Place, from: XY): Item | undefined {
  return [...world.items.values()].filter((i) => i.kind === 'big_rock' && i.heldBy === null && dist2(i.pos, place.center) <= place.radius)
    .sort((a, b) => dist2(from, a.pos) - dist2(from, b.pos))[0];
}

function pickaxe(ctx: ToolContext, _item: Item, target?: string): ToolResult {
  const { world, agent } = ctx;
  let rock: Item | undefined;
  let at: MineSpot | null = null;
  if (target?.trim()) {
    const t = world.resolveTarget(target, agent.pos);
    if (t.kind === 'error') return { ok: false, message: t.message };
    rock = t.kind === 'item' && t.item.kind === 'big_rock' ? t.item : t.kind === 'place' ? bigRockIn(world, t.place, agent.pos) : undefined;
    // Only a spot typed as x,y is named: one found from a place, a thing or a person takes no one else's block (Ruling LP).
    if (!rock) at = { ...t.at, named: t.kind === 'point' };
  } else {
    rock = [...world.items.values()].filter((i) => i.kind === 'big_rock' && dist2(agent.pos, i.pos) <= REACH)
      .sort((a, b) => dist2(agent.pos, a.pos) - dist2(agent.pos, b.pos))[0];
    if (!rock) return { ok: false, message: 'Use it on the big rock, or say where to chip.' };
  }
  if (rock) return chipBigRock(ctx, rock);
  if (ctx.sys.jailed?.(agent.id)) return { ok: false, message: JAILED_DIG };
  // Ruling AR: with building on, a pickaxe on a spot is `mine(at)` itself (the one code path, Task 6.1 wires it), so it
  // mines only while `mine` is switched on (Task 7.1).
  const building = ctx.run.world.abilities.buildCraft;
  const mining = toolOn(ctx.run.world.toolsOff, 'mine');
  if (building && mining && ctx.sys.mine) return ctx.sys.mine(ctx, at!);
  const [i, j] = world.grid.cellOf(at!.x, at!.y, 0);
  const k = world.grid.topAny(i, j);
  const top = k < 0 ? B.Air : world.grid.get(i, j, k);
  if (top === B.Rock || top === B.Stone || top === B.CaveRock) return { ok: false, message: building && !mining ? NO_MINING : NEEDS_BUILDING };
  return { ok: false, message: 'There is nothing there to break.' };
}

/**
 * Opens the box: what it held is the opener's, so the box must have been (Ruling GQ). Never a walkie-talkie (Task 3.10:
 * one alone is no use; the owner drops them as a pair), so the kinds it can hold are the nine they always were.
 */
function mysteryBox(ctx: ToolContext, box: Item): ToolResult {
  const { world, agent } = ctx;
  if (!mayUse(box, agent.id, ctx.sys.homes)) return notYours(world, box, ctx.sys.homes);
  const kinds = DROPPABLE.filter((k) => k !== 'mystery_box' && k !== 'walkie_talkie');
  const kind = kinds[ctx.rng.int(0, kinds.length - 1)];
  const slot = agent.inventory.indexOf(box.id);
  world.removeItem(box.id);
  const item = world.addItem(kind, { ...box.pos });
  item.owner = agent.id;
  item.heldBy = agent.id;
  agent.inventory[slot] = item.id;
  ctx.emit({ type: 'item_spawned', itemId: item.id, kind, pos: { ...item.pos }, by: agent.id });
  const name = ITEM_DEFS[kind].name;
  return { ok: true, message: `It held ${an(name)} ${name}! (${item.id})` };
}

/** What `use` does for each kind of item. */
export const ITEM_USE: Partial<Record<ItemKind, (ctx: ToolContext, item: Item, target?: string) => ToolResult>> = {
  running_shoes: shoes,
  pickaxe,
  wooden_pickaxe: pickaxe,                    // Task 3.9 (P14): breaks what the stone one breaks, slower (craft.ts)
  // It points at fish only while the run has it (Ruling GB).
  fishing_rod: (ctx) => ({ ok: true, message: toolOn(ctx.run.world.toolsOff, 'fish') ? 'Hold it while you fish.' : 'Nothing special happens.' }),
  // A seed is planted as `plant` plants it, so only while `plant` is switched on (Task 7.1).
  seed: (ctx, item, target) => (toolOn(ctx.run.world.toolsOff, 'plant') ? plant(ctx, { seed: item.id, ...(target ? { at: target } : {}) }) : { ok: true, message: 'Nothing special happens.' }),
  mystery_box: mysteryBox,
};
