import type { Item, ItemKind } from '../shared/entities';
import type { RunEventBody } from '../shared/events';
import { describeOffset, type XY } from '../shared/geometry';
import { DROPPABLE } from '../shared/items';
import type { FlightTracker } from './flights';
import { surfaceBelow } from './movement';
import { nextChannel } from './radio';
import type { Sightings } from './sightings';
import type { World } from './world';

/** What the owner may drop from the sky (Task 3.7). The list lives in shared code, so the live screen's palette shows the same kinds. */
export { DROPPABLE };

export const isDroppable = (kind: string): kind is ItemKind => (DROPPABLE as readonly string[]).includes(kind);

/** How far above the surface a dropped item appears, in metres. */
export const DROP_HEIGHT = 8;
/** How far apart the two walkie-talkies of a pair fall, in metres (Task 3.10). */
const PAIR_GAP = 0.5;
const HIGH_UP = 1000;

export const OUTSIDE_ISLAND = 'That spot is outside the island.';

/**
 * The owner drops an item at a spot on the map: it appears 8 m above the surface (the sea surface over water) and falls
 * with the same physics as a thrown item, so it floats or sinks in the sea. Nobody owns it until someone picks it up.
 * Emits `item_spawned {by:'user'}` and the `drop` marker, and tells agents within sight where it fell.
 *
 * A walkie-talkie falls as a pair (Task 3.10): two, 0.5 m apart east to west, on one new channel (`nextChannel`). Each
 * gets its `item_spawned`; the drop is one `drop` marker (the first's) and one sky line. `item` is the first of `items`.
 */
export function dropItem(
  w: World, kind: ItemKind | string, at: XY, flights: FlightTracker, emit: (e: RunEventBody) => void, sightings?: Sightings,
): { ok: true; item: Item; items: Item[] } | { ok: false; message: string } {
  if (!isDroppable(kind)) return { ok: false, message: "That can't be dropped onto the island." };
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return { ok: false, message: 'Pick a spot on the map.' };
  if (Math.hypot(at.x, at.y) > w.boundaryR) return { ok: false, message: OUTSIDE_ISLAND };
  const pair = kind === 'walkie_talkie';
  const channel = pair ? nextChannel(w) : null;
  const items = (pair ? [-PAIR_GAP / 2, PAIR_GAP / 2] : [0]).map((dx) => {
    const x = at.x + dx;
    const item = w.addItem(kind, { x, y: at.y, h: surfaceBelow(w, x, at.y, HIGH_UP) + DROP_HEIGHT });
    if (channel !== null) item.meta.channel = channel;
    item.vel = { x: 0, y: 0, h: 0 };
    flights.start(item, null, undefined, w.t);
    emit({ type: 'item_spawned', itemId: item.id, kind, pos: { ...item.pos }, by: 'user' });
    return item;
  });
  const [item] = items;
  emit({ type: 'drop', itemId: item.id, kind, pos: { ...item.pos } });
  sightings?.postAt(w, at, (viewer) => {
    const d = Math.hypot(viewer.pos.x - at.x, viewer.pos.y - at.y);
    return d < 1 ? 'Something fell from the sky right here.' : `Something fell from the sky ${describeOffset(viewer.pos, at)} of you.`;
  });
  return { ok: true, item, items };
}

