import { isSolid } from '../shared/blocks';
import type { WorldObject } from '../shared/entities';
import { SAPLING_GROW_DAYS } from '../shared/rules';
import { Rng } from './rng';
import { CELL, VoxelGrid } from './voxels';
import type { World } from './world';
import { stampTree } from './worldgen/structures';

// Task 7.3 (spec §12.3): a sapling planted with plant_tree grows into an oak after GROW_ISLAND_DAYS. The sapling is a world
// object (kind 'sapling', state { plantedAt, planter }), so it is saved with the island's objects and goes with it on a
// reset that doesn't keep the island. The tree it becomes is nature, like the forest's (Ruling GD).

/** Island days from planting until a sapling is a tree. */
export const GROW_ISLAND_DAYS = SAPLING_GROW_DAYS;
const EPS = 1e-6;
/** How high above the ground a growing trunk needs its columns clear: the tallest oak trunk, with room to spare (cells). */
const TRUNK_CELLS = 20;
/** A body this near the trunk's axis (metres, across) is in the way of the trunk. */
const BODY_IN_THE_WAY = 0.6;

/**
 * The island's grid as a stamp sees it, with every block it lays going through World.setBlock: an edit, so it is saved
 * with the island, reaches the live view and the log, and is replayed. The cells it lays are nobody's: nature.
 */
class EditGrid extends VoxelGrid {
  constructor(private readonly world: World) {
    super(world.grid.dims, world.grid.data);
  }

  override set(i: number, j: number, k: number, b: number): void {
    const { nx, ny, nh } = this.dims;
    if (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nh || this.get(i, j, k) === b) return;
    this.world.setBlock(i, j, k, b);
  }
}

/** A seed for the oak's shape from the sapling's id, so the same sapling always grows the same tree (a resume too). */
function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The 2×2 voxel columns of the trunk to come, round the sapling's spot (a grid corner, as an oak's axis is). */
function trunkColumns(w: World, s: WorldObject): [number, number][] {
  const [i, j] = w.grid.cellOf(s.pos.x + CELL / 2, s.pos.y + CELL / 2, 0);
  return [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]];
}

/**
 * Whether something is where the trunk would go: an agent standing on the spot, an item lying there, or a block someone
 * built in the trunk's columns since it was planted (the trunk would overwrite it; plant_tree wants no building near).
 * Then the sapling waits.
 */
function inTheWay(w: World, s: WorldObject): boolean {
  for (const a of w.agents.values()) {
    if (a.alive && Math.hypot(a.pos.x - s.pos.x, a.pos.y - s.pos.y) < BODY_IN_THE_WAY) return true;
  }
  for (const it of w.items.values()) {
    if (it.heldBy === null && Math.abs(it.pos.x - s.pos.x) < CELL && Math.abs(it.pos.y - s.pos.y) < CELL) return true;
  }
  const ground = Math.round((s.pos.h - w.grid.dims.h0) / CELL);         // the first cell above the ground
  return trunkColumns(w, s).some(([i, j]) => {
    for (let k = Math.max(0, ground - 2); k < Math.min(w.grid.dims.nh, ground + TRUNK_CELLS); k++) {
      const cell = w.grid.index(i, j, k);
      if (isSolid(w.grid.data[cell]) && (w.cellOwner.has(cell) || w.structures.has(cell))) return true;
    }
    return false;
  });
}

/** The sapling becomes an oak tree: its voxels are stamped as edits, and the tree object (`grown: true`) takes its place. */
function grow(w: World, s: WorldObject): WorldObject {
  const spec = stampTree(new EditGrid(w), { x: s.pos.x, y: s.pos.y }, 'oak', new Rng(seedOf(s.id)));
  w.removeObject(s.id);
  return w.addObject('tree', spec.name, spec.pos, spec.radius, { ...spec.state, grown: true });
}

/**
 * Grows every sapling whose time has come (GROW_ISLAND_DAYS after `plantedAt`) and that nothing is in the way of; one in
 * the way waits. The run calls it every step. Returns the trees that grew; `onGrow` hears each sapling that did, as it was
 * (Task 8.0i: the trees goal counts only saplings planted in this life).
 */
export function stepGrowth(w: World, onGrow?: (sapling: WorldObject) => void): WorldObject[] {
  const grown: WorldObject[] = [];
  const day = w.clock.dayLengthSec;
  for (const s of [...w.objects.values()]) {
    if (s.kind !== 'sapling') continue;
    const at = typeof s.state.plantedAt === 'number' ? s.state.plantedAt : 0;
    if (w.t < at + GROW_ISLAND_DAYS * day - EPS || inTheWay(w, s)) continue;
    grown.push(grow(w, s));
    onGrow?.(s);
  }
  return grown;
}
