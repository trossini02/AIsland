import type { AgentBody } from '../shared/entities';
import type { FrameAct, WorkKind } from '../shared/events';
import { isStunned } from './actionQueue';
import type { World } from './world';

/**
 * The 7th element of an agent's frame, for the island's pose (Task 5.2): `knocked` while it lies stunned (unless it is
 * still in the air), else the work kind of its timed job while its body stands (`anim` idle), else null. Data for the
 * island only: `AgentBody.anim` is not touched, and nothing in the sim reads this.
 */
export function frameAct(w: World, a: AgentBody, work: WorkKind | null): FrameAct | null {
  if (!a.alive) return null;
  if (isStunned(w, a) && a.anim !== 'jump') return 'knocked';
  return work && a.anim === 'idle' ? work : null;
}
