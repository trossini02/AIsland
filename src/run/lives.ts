import { Notebook } from '../agents/notebook';
import { START_COINS, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody, Item } from '../shared/entities';
import type { RunEventBody } from '../shared/events';
import type { ActionQueue } from '../sim/actionQueue';
import { releaseBoats } from '../sim/boats';
import { respawn } from '../sim/death';
import { assignOwners, type Homes } from '../sim/law/homes';
import { letGo } from '../sim/law/ownership';
import type { Police } from '../sim/law/police';
import { World, withoutTreeCells, type WorldDelta } from '../sim/world';
import { generateWorld } from '../sim/worldgen';

const EPS = 1e-6;
export const RESET_TEXT = 'The island resets. A new life begins.';

/** True when resets are on and a whole period (in run hours) has passed since the last one. */
export function resetDue(t: number, resetEveryHours: number | null, lastResetT: number): boolean {
  if (resetEveryHours === null || !(resetEveryHours > 0)) return false;
  return t >= lastResetT + resetEveryHours * 3600 - EPS;
}

export interface ResetContext {
  world: World; cfg: RunConfig; notebooks: Map<AgentId, Notebook>;
  queues: Map<AgentId, ActionQueue>; life: number; emit: (e: RunEventBody) => void;
  /** A police run's police (Task 4.6): a reset frees everyone from jail. */
  police?: Police | null;
  /** The run's homes: who lives in whose (Ruling NW), for what a reset without belongings lets go of. */
  homes?: Homes;
}

/**
 * Starts the next life (spec §4.6). The island stays only if `islandChanges` is kept; otherwise a new one
 * is generated on the same clock. Belongings stay only if kept: on a kept island they are dropped where
 * each agent stands, on a new one they are gone. Chests are island state, not belongings (Ruling CE): what is in
 * them stays, owners and all, with a kept island and is gone with a new one. Everyone in jail is let out (Ruling DU).
 * Coins are belongings too (spec §12.1): without kept belongings each agent starts the new life with START_COINS when
 * Money is on, or 0; the `life_started` event says what each starts with, so balances can be rebuilt from the log.
 * Every agent respawns, an agent at sea too (Task 5.3): on a kept island its boat sails on empty and moors at its stop
 * (Ruling ER), and a new island has every boat back at the port. Each new life starts in the agent's own house, where the
 * island has one for it, else at its spawn spot (Ruling MV); a new island's homes are given out first, as the run gives
 * them (`assignOwners`). A `keep_notebook` agent keeps its notebook, a `from_scratch` one gets an empty one. The caller
 * clears its own systems, gives each mind its new life (Task 4.7: a new prompt and the notebook's opening, R-OF1) and
 * saves a snapshot.
 */
export function performReset(c: ResetContext): { world: World; life: number } {
  const life = c.life + 1;
  const { islandChanges, belongings } = c.cfg.keepAcrossResets;
  const fresh = c.cfg.world.money ? START_COINS : 0;
  const coins = Object.fromEntries(c.cfg.agents.map((a) => [a.id, belongings ? c.world.agents.get(a.id)?.coins ?? fresh : fresh]));
  c.emit({ type: 'world_event', kind: 'reset', text: RESET_TEXT });
  c.emit({ type: 'life_started', life, notebookKept: Object.fromEntries(c.cfg.agents.map((a) => [a.id, a.onReset === 'keep_notebook'])), coins });
  c.police?.releaseAll(c.emit);

  const old = c.world;
  const world = islandChanges ? old : freshIsland(c.cfg, old);
  if (world === old) releaseBoats(world);              // whoever was at sea comes back on land; its boat sails on empty
  else assignOwners(world, c.cfg.agents);             // before anyone wakes there: each new life starts in its own house
  c.cfg.agents.forEach((a, i) => {
    const body = old.agents.get(a.id);
    if (!body) return;
    if (!belongings) {
      if (world === old) for (const id of [...body.inventory, ...body.wearing]) dropAt(world, id, body, c.homes);   // on a new island they are simply gone
      body.inventory = [];
      body.wearing = [];
      body.coins = fresh;
    } else if (world !== old) {
      body.inventory = body.inventory.flatMap((id) => carry(old, world, id, body));
      body.wearing = body.wearing.flatMap((id) => carry(old, world, id, body));
    }
    respawn(world, body, i, 100, true);                // in its own house, where the island has one for it (Ruling MV)
    world.agents.set(a.id, body);
    if (a.onReset === 'from_scratch') c.notebooks.set(a.id, new Notebook(''));
  });
  for (const q of c.queues.values()) q.clear();
  return { world, life };
}

/**
 * What turns the old island into the new one, for the live view and for replays: edited blocks back to
 * the generated ones, and the items and objects that differ.
 */
export function islandSwap(old: World, fresh: World): WorldDelta {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  return {
    blocks: [...old.edits.keys()].map((cell): [number, number] => [cell, fresh.grid.data[cell]]),
    itemsAdded: [...fresh.items.values()].filter((it) => !same(it, old.items.get(it.id))),
    itemsRemoved: [...old.items.keys()].filter((id) => !fresh.items.has(id)),
    // A tree's cells are derived (Ruling FI): one that differs only in them has not changed.
    objectsChanged: [...fresh.objects.values()].filter((o) => {
      const was = old.objects.get(o.id);
      return !was || !same(withoutTreeCells(o), withoutTreeCells(was));
    }),
    objectsRemoved: [...old.objects.keys()].filter((id) => !fresh.objects.has(id)),
    fires: { started: [], ended: [] },                 // the run puts every fire out at a reset; the next step says so
  };
}

/**
 * The island as generated, on the run's clock. Its agents are added by the caller. The walkie-talkie channel counter goes
 * on counting (Task 3.10): a pair dropped later never shares a channel with one carried over.
 */
function freshIsland(cfg: RunConfig, old: World): World {
  const w = new World(cfg.world, generateWorld(cfg.world), old.clock.dayLengthSec);
  w.clock = old.clock;
  if (old.idCounters.channel !== undefined) w.idCounters.channel = old.idCounters.channel;
  return w;
}

/** A held item carried to the new island, under a new id there (the new island may have its own with the old id). */
function carry(old: World, fresh: World, id: string, body: AgentBody): string[] {
  const it = old.items.get(id);
  if (!it) return [];
  const copy = fresh.addItem(it.kind, body.pos);
  copy.heldBy = body.id;
  copy.owner = it.owner;
  copy.meta = JSON.parse(JSON.stringify(it.meta)) as Item['meta'];
  return [copy.id];
}

/**
 * A held item let go of where the agent stands (Ruling AI; `letGo`, Task 3.8): its own is nobody's outside its home, a
 * borrowed thing stays its lender's (Review Focus 3).
 */
function dropAt(w: World, id: string, body: AgentBody, homes?: Homes): void {
  const it = w.items.get(id);
  if (it) letGo(w, body, it, homes);
}
