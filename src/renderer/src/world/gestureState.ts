import { WORK_KINDS } from '../../../shared/events';
import type { FeedGestureKind } from '../../../shared/live';

export const GESTURE_SECONDS = 2.5;
/** A gesture that arrives while the body is still drawn moving waits this long for it to stand still. */
export const GESTURE_WAIT = 1.5;

/**
 * Which gesture is playing, and for how long. The feed item arrives before the body is drawn standing
 * (agents are drawn a little behind real time), so a request waits briefly for an idle/carry pose. Holding hands is not
 * one of them: it lasts as long as the sim's hold, which the live state reports (AgentModel.setHolding, Task 8.0c), so a
 * hold_hands item is left to that and plays nothing here. A kiss is as short as any gesture: the sim gives it no length.
 */
export class GestureState {
  private queued: { kind: FeedGestureKind; age: number } | null = null;
  private active: { kind: FeedGestureKind; t: number } | null = null;

  request(kind: FeedGestureKind): void {
    if (kind !== 'hold_hands') this.queued = { kind, age: 0 };
  }

  /** Advances by dt real seconds for the drawn anim; returns the playing gesture, or null. */
  update(anim: string, dt: number): { kind: FeedGestureKind; t: number } | null {
    const still = anim === 'idle' || anim === 'carry' || (WORK_KINDS as readonly string[]).includes(anim);   // working with the hands counts as standing
    if (this.queued) {
      this.queued.age += dt;
      if (still) { this.active = { kind: this.queued.kind, t: 0 }; this.queued = null; }
      else if (this.queued.age > GESTURE_WAIT) this.queued = null;
    }
    if (!this.active) return null;
    if (!still) { this.active = null; return null; }
    this.active.t += dt;
    if (this.active.t > GESTURE_SECONDS) { this.active = null; return null; }
    return this.active;
  }
}
