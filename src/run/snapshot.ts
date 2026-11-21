import type { AgentId, RunConfig } from '../shared/config';
import type { AgentBody, Item, WorldObject } from '../shared/entities';
import type { AgentMind, MindState } from '../agents/mind';
import type { Notebook } from '../agents/notebook';
import type { Rng } from '../sim/rng';
import { World, withoutTreeCells } from '../sim/world';
import { generateWorld } from '../sim/worldgen';
import { TREE_BLOCKS, TREE_KINDS } from '../sim/worldgen/structures';

export interface Snapshot {
  t: number; life: number;
  edits: [number, number][];
  /** Whose each built block is (World.cellOwner, Task 6.3); a snapshot from before then has none. */
  cellOwner?: [number, AgentId][];
  items: Item[]; objects: WorldObject[]; agents: AgentBody[];
  notebooks: Record<string, string>;
  minds: Record<string, MindState>;
  idCounters: Record<string, number>;
  rngState: number; nextDecisionT: number;
  extra: Record<string, unknown>;
  /**
   * How long events.jsonl was, in bytes, when this was saved (H1; the store stamps it): a resume from it logs this as its
   * `resumed` event's `from`, so the log is cut where the snapshot was taken. A snapshot from before has none.
   */
  logBytes?: number;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function takeSnapshot(c: {
  world: World; notebooks: Map<AgentId, Notebook>; minds: Map<AgentId, AgentMind>;
  life: number; rng: Rng; nextDecisionT: number; extra?: Record<string, unknown>;
}): Snapshot {
  const w = c.world;
  return clone({
    t: w.t, life: c.life,
    edits: [...w.edits.entries()],
    cellOwner: [...w.cellOwner.entries()],
    items: [...w.items.values()],
    // Ruling FI: restoreWorld rebuilds a tree's cells from the island; a grown one (Task 7.3) isn't on it, so keeps its own (Ruling GD).
    objects: [...w.objects.values()].map((o) => (o.state.grown === true ? o : withoutTreeCells(o))),
    agents: [...w.agents.values()],
    notebooks: Object.fromEntries([...c.notebooks].map(([id, n]) => [id, n.text])),
    minds: Object.fromEntries([...c.minds].map(([id, m]) => [id, m.serialize()])),
    idCounters: w.idCounters,
    rngState: c.rng.state, nextDecisionT: c.nextDecisionT,
    extra: c.extra ?? {},
  });
}

/**
 * Rebuilds the world: fresh generation, then the block edits, then the dynamic state exactly as saved. A tree's cells
 * are not saved (Ruling FI): each tree takes those of the same tree on the island just generated that still hold
 * wood or leaves after the edits, so what was chopped or burned stays gone (a snapshot from before Task 6.1 is the same).
 * A tree grown from a sapling (Task 7.3, `grown`) is on no generated island: it keeps the cells it was saved with that
 * still hold wood or leaves (Ruling GD). The built blocks keep their builders (Ruling AV).
 */
export function restoreWorld(cfg: RunConfig, s: Snapshot): World {
  const w = new World(cfg.world, generateWorld(cfg.world), cfg.dayLengthMinutes * 60);
  for (const [cell, b] of s.edits) {
    const [i, j, k] = w.grid.fromIndex(cell);
    w.grid.set(i, j, k, b);
    w.edits.set(cell, b);
  }
  w.cellOwner = new Map(s.cellOwner ?? []);
  const data = clone(s);
  for (const o of data.objects) {
    if (!TREE_KINDS.has(o.kind)) continue;
    const cells = o.state.grown === true ? o.state.cells : w.objects.get(o.id)?.state.cells;
    if (Array.isArray(cells)) o.state.cells = (cells as number[]).filter((c) => TREE_BLOCKS.has(w.grid.data[c]));
  }
  w.items = new Map(data.items.map((it) => [it.id, it]));
  w.objects = new Map(data.objects.map((o) => [o.id, o]));
  w.agents = new Map(data.agents.map((a) => [a.id, a]));
  w.idCounters = data.idCounters;
  w.clock.t = s.t;
  return w;
}
