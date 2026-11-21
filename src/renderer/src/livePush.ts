import type { Frame } from '../../shared/events';
import type { AislandApi } from '../../shared/ipc';
import type { FeedItem, LiveState } from '../../shared/live';
import type { WorldDelta } from '../../sim/world';

/**
 * A push listener that hears only the pushes about `runId` (final review I2): every push carries the id of its run, and a
 * screen showing one run never draws another's bodies, block changes, feed lines or cost.
 */
export function forRun<P>(runId: string, cb: (payload: P) => void): (payload: P, pushedFor: string) => void {
  return (payload, pushedFor) => { if (pushedFor === runId) cb(payload); };
}

/** What the Live screen does with each kind of push about its run. */
export interface LiveHandlers { live(s: LiveState): void; frame(f: Frame): void; delta(d: WorldDelta): void; feed(item: FeedItem): void }

/**
 * The Live screen's four listeners (review N9): live state, bodies, block changes and feed lines, each heard only for
 * `runId`. Returns the calls that stop them.
 */
export function listenToRun(on: AislandApi['on'], runId: string, h: LiveHandlers): (() => void)[] {
  return [
    on('live', forRun(runId, h.live)), on('frame', forRun(runId, h.frame)), on('delta', forRun(runId, h.delta)), on('feed', forRun(runId, h.feed)),
  ];
}

/**
 * A report opened while the agents still answer the memory check (renderer M2): `done` is called once, when a live push
 * about `runId` says they are no longer being asked, so the report can be read again. Returns the call that stops it.
 */
export function whenAnswered(on: AislandApi['on'], runId: string, done: () => void): () => void {
  let stop: (() => void) | null = null;
  const off = (): void => { stop?.(); stop = null; };
  stop = on('live', forRun(runId, (s: LiveState) => {
    if (stop === null || s.interviewing === true) return;
    off();
    done();
  }));
  return off;
}
