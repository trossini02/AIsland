import type { AgentId } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import { CELL } from '../../../sim/voxels';
import { WALL_CELLS } from '../../../sim/worldgen/structures';

/**
 * A generated building the view can see into (Task 5.8, P5): a house, the cabin, the police post or one of the Big island's
 * public buildings. Each comes from its door object (Task 3.2), which carries the building's area. `home` is its home's
 * number and `owner` that home's owner, for a house; null for the others.
 */
export interface Building {
  id: string;
  area: { x0: number; y0: number; x1: number; y1: number };
  floorH: number;
  door: { side: 'north' | 'south' | 'east' | 'west'; x: number; y: number };
  home: number | null;
  owner: AgentId | null;
}

/** How high a generated building's walls stand over its floor (metres): its roof starts on them. */
export const WALL_TOP_M = WALL_CELLS * CELL;

const isRect = (a: unknown): a is Building['area'] => {
  if (!a || typeof a !== 'object') return false;
  const r = a as Record<string, unknown>;
  return ['x0', 'y0', 'x1', 'y1'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]));
};

/**
 * The generated buildings among `objects`, in the doors' order: one per door object whose `state.area` is a rectangle (a
 * door an agent hung in a doorway of its own has none, so it is left out). Its id is the door's and its floor the door's
 * height; a home's door (`state.slot`) gives its home's number and that home object's owner. None on a version-1 island.
 */
export function buildingsOf(objects: readonly WorldObject[]): Building[] {
  const owners = new Map<number, AgentId | null>();
  for (const o of objects) {
    if (o.kind === 'home' && typeof o.state.slot === 'number') owners.set(o.state.slot, (o.state.owner as AgentId | null | undefined) ?? null);
  }
  const out: Building[] = [];
  for (const o of objects) {
    if (o.kind !== 'door' || !isRect(o.state.area)) continue;
    const { x0, y0, x1, y1 } = o.state.area;
    const slot = typeof o.state.slot === 'number' ? o.state.slot : null;
    out.push({
      id: o.id, area: { x0, y0, x1, y1 }, floorH: o.pos.h,
      door: { side: o.state.side as Building['door']['side'], x: o.pos.x, y: o.pos.y },
      home: slot, owner: slot === null ? null : owners.get(slot) ?? null,
    });
  }
  return out;
}
