import type { WorldFx } from '../../../shared/fx';

/** An effect plays this long (island seconds) before the picture reaches its moment: the picture's own delay, so an impact lands on the sim's hit. */
export const FX_LEAD = 0.25;
/** An effect older than this (island seconds) behind the picture is dropped, never played late (a seek, a burst at high speed). */
export const FX_STALE = 1;
/** At most this many effects wait (the newest). */
export const FX_MAX = 64;

/**
 * Which queued effects play at picture time `renderT`, and which wait (Task 5.3): stale ones are dropped, only the newest
 * FX_MAX of the rest are kept, and of those the ones due (t ≤ renderT + FX_LEAD) play, in queue order.
 */
export function dueFx(queue: readonly WorldFx[], renderT: number): { play: WorldFx[]; keep: WorldFx[] } {
  const fresh = queue.filter((f) => f.t >= renderT - FX_STALE).slice(-FX_MAX);
  const play: WorldFx[] = [], keep: WorldFx[] = [];
  for (const f of fresh) (f.t <= renderT + FX_LEAD ? play : keep).push(f);
  return { play, keep };
}

/**
 * `queue` with `list` added, keeping only the newest FX_MAX (Task 5.7, from Task 5.3's review): while the window is hidden
 * no tick plays the queue, and the frames keep coming.
 */
export function enqueueFx(queue: readonly WorldFx[], list: readonly WorldFx[]): WorldFx[] {
  return [...queue, ...list].slice(-FX_MAX);
}

/** A frame more than this past the newest (island seconds) is a long gap: the picture starts again there. */
export const JUMP_GAP = 5;

/**
 * Whether a frame at island time `t`, after the newest at `newestT` (-Infinity: none yet), is a jump in time: a seek back,
 * a restart, or a long gap (Task 5.12: the one frame that ends a burst of a skipped night). The view then starts its picture
 * again at that frame and empties the effects waiting, so of that frame's effects only those within FX_STALE of it play.
 */
export function frameJumps(newestT: number, t: number): boolean {
  return t < newestT || t - newestT > JUMP_GAP;
}
