import type { AgentId } from '../shared/config';
import type { Frame, RunEvent } from '../shared/events';
import { FX_EVENTS } from '../shared/fx';
import type { ReplayData } from '../shared/report';
import { burningCellsIn } from '../sim/law/fire';
import { cleanEvents } from './highlights';
import type { Snapshot } from './snapshot';
import type { RunStore } from './store';

export type { ReplayData };

/** World changes and speech, and (Task 5.3) the events a replay draws strikes, gestures and shots of fire from. */
const REPLAY_TYPES = new Set<RunEvent['type']>(['block', 'item_spawned', 'world_delta', 'speech', ...FX_EVENTS]);

export function getReplay(store: RunStore, t0: number, t1: number): ReplayData {
  const base = store.snapshotBefore(t0);
  if (!base) throw new Error('No snapshot to replay from.');
  // Only what the replay shows, and the resumes that tell which of it the run kept (cleanEvents): a week-long log is never
  // read whole for a minute of it (final review I1). A skipped night is kept whenever it was logged.
  const kept = cleanEvents(store.readEvents([...REPLAY_TYPES, 'night_skip', 'resumed'], {
    where: (e) => e.type === 'night_skip' || (e.t > base.t && e.t <= t1),
  }));
  const events = kept.filter((e) => REPLAY_TYPES.has(e.type) && e.t > base.t && e.t <= t1);
  // The skipped nights (Task 2.7) that overlap the window, oldest first.
  const nightSkips = kept.flatMap((e) => (e.type === 'night_skip' && e.to > t0 && e.from < t1 ? [{ from: e.from, to: e.to }] : []));
  const since = store.readFrames(base.t, t1);
  const held = heldAt(base, since, t0);
  return {
    t0, t1, base, events, frames: since.filter((f) => f.t >= t0), fires: burningCellsIn(base.extra.fire),
    ...(nightSkips.length ? { nightSkips } : {}),
    ...(held ? { held } : {}),
  };
}

/**
 * What each agent holds at t0 (Task 5.3): the snapshot's hands, then every saved frame's changes after it, up to t0.
 * Undefined when no frame from the snapshot to the window's end says what anyone holds (a run saved before they did).
 */
function heldAt(base: Snapshot, frames: readonly Frame[], t0: number): ReplayData['held'] {
  if (!frames.some((f) => f.held)) return undefined;
  const kinds = new Map(base.items.map((it) => [it.id, it.kind]));
  const held: NonNullable<ReplayData['held']> = {};
  for (const a of base.agents) held[a.id] = a.inventory.flatMap((id) => { const kind = kinds.get(id); return kind ? [{ id, kind }] : []; });
  for (const f of frames) {
    if (f.t <= base.t || f.t > t0) continue;
    for (const [id, items] of f.held ?? []) held[id as AgentId] = items.map(([itemId, kind]) => ({ id: itemId, kind }));
  }
  return held;
}
