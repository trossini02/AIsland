import type { AgentId } from '../shared/config';
import type { XY } from '../shared/geometry';
import { isRiding } from './boats';
import { TRAP } from './nav';
import type { ToolContext } from './tools/registry';

/**
 * Task 1.3 (Ruling LM): when the watch lifts a trapped agent (NavGrid.isTrapped). After `failedWalks` failed walks in a row
 * while trapped (a walk that arrived, or a body more than `movedM` from where its last walk ended, starts the count
 * again), or after `islandHours` of being trapped while it keeps trying to walk. A trapped body can't move `movedM`
 * east-west or north-south: all it can reach is smaller than that.
 */
export const RESCUE = { failedWalks: 3, movedM: TRAP.sizeM, islandHours: 1 } as const;
/** What the lifted agent is told (Ruling LO: true of a pit, a walled-in yard or a ledge alike; no advice). */
export const RESCUED_TEXT = 'You were stuck with no way out, so you were lifted to open ground nearby.';
/** Its feed line, after its name: "Green was stuck with no way out and was lifted to open ground." */
export const RESCUED_FEED = 'was stuck with no way out and was lifted to open ground.';

/** How many times an island hour the watch looks again at an agent that stays in one place and tries to walk. */
const CHECKS_PER_HOUR = 12;
const EPS = 1e-6;

/** More than RESCUE.movedM apart east-west or north-south: the measure a trap's size is given in. */
const movedFar = (a: XY, b: XY): boolean => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > RESCUE.movedM;

/** An agent's failed walks in a row while trapped, and where its last walk ended. */
interface Count { n: number; at: XY }
/**
 * An agent staying within RESCUE.movedM of `at`: when the watch looks next, since when it has been seen trapped (null:
 * not yet), whether it tried to walk since the watch last looked, and when the queue last let the watch look in (`seen`).
 */
interface Stay { at: XY; next: number; since: number | null; tried: boolean; seen: number }

/**
 * The run's safety net for an agent with no way out (Task 1.3): it lifts a trapped agent to the nearest open spot and says
 * so. The action queue tells it how each walk ended and lets it look once a step; it never moves a dead, sleeping or
 * jailed agent, one in a boat or one up a tree, and forgets such an agent's counts. Not saved: no walk outlives a resume.
 */
export class StuckWatch {
  private readonly counts = new Map<AgentId, Count>();
  private readonly stays = new Map<AgentId, Stay>();

  /** A walk of the agent's ended short (or was blocked): the third in a row while trapped lifts it. What it is told, or null. */
  walkFailed(ctx: ToolContext): string | null {
    const { agent } = ctx;
    const here: XY = { x: agent.pos.x, y: agent.pos.y };
    const count = this.counts.get(agent.id) ?? { n: 0, at: here };
    if (movedFar(count.at, here)) count.n = 0;
    count.at = here;
    this.counts.set(agent.id, count);
    if (!this.trapped(ctx)) return null;               // a failed walk with a way out neither counts nor starts it again
    if (++count.n < RESCUE.failedWalks) return null;
    return this.lift(ctx);
  }

  /** A walk of the agent's got there: its count starts again. */
  walkArrived(id: AgentId): void {
    this.counts.delete(id);
  }

  /**
   * Once a step, unless the agent is in a timed activity; `walking` while it walks. An agent that has stayed trapped for an
   * island hour, trying to walk, is lifted. The search runs only when the agent has stayed put and tried to walk since the
   * watch last looked. The queue doesn't call it during a timed activity (a sleep, a chop): when more than a look's
   * interval has gone by since the last call, the hour starts again, so only awake time spent trying to walk counts.
   */
  tick(ctx: ToolContext, walking: boolean): string | null {
    const { agent, world } = ctx;
    if (!agent.alive || agent.sleep || agent.upIn || ctx.sys.police?.cellOf(agent.id)) {
      this.forget(agent.id);
      return null;
    }
    const hour = (world.clock.dayLengthSec / 24) * RESCUE.islandHours;
    const every = world.clock.dayLengthSec / 24 / CHECKS_PER_HOUR;
    let stay = this.stays.get(agent.id);
    if (!stay || movedFar(stay.at, agent.pos)) {
      stay = { at: { x: agent.pos.x, y: agent.pos.y }, next: world.t + every, since: null, tried: false, seen: world.t };
      this.stays.set(agent.id, stay);
    }
    if (world.t - stay.seen > every + EPS) [stay.since, stay.tried] = [null, false];   // busy or asleep meanwhile
    stay.seen = world.t;
    if (walking) stay.tried = true;
    if (world.t < stay.next - EPS) return null;
    stay.next = world.t + every;
    if (!stay.tried) return null;
    stay.tried = walking;
    if (!this.trapped(ctx)) {
      stay.since = null;
      return null;
    }
    if (stay.since === null) stay.since = world.t;
    return world.t - stay.since < hour - EPS ? null : this.lift(ctx);
  }

  /** Forgets one agent (a death), or everyone (a reset). */
  clear(id?: AgentId): void {
    if (id !== undefined) return this.forget(id);
    this.counts.clear();
    this.stays.clear();
  }

  private forget(id: AgentId): void {
    this.counts.delete(id);
    this.stays.delete(id);
  }

  /** Whether the agent is trapped now. A dead, sleeping, jailed, riding or climbing one never is, and is forgotten. */
  private trapped(ctx: ToolContext): boolean {
    const { agent, world } = ctx;
    if (!agent.alive || agent.sleep || agent.upIn || ctx.sys.police?.cellOf(agent.id) || isRiding(world, agent)) {
      this.forget(agent.id);
      return false;
    }
    return ctx.nav.isTrapped(agent.pos);
  }

  /**
   * Lifts the agent to the open spot nearest it among those a walk from a spawn reaches (spawn 0's first; the next one's if
   * something cut spawn 0 off), never in another agent's home. A spot that is itself trapped is no better: then nobody is
   * lifted. Either way its counts start again.
   */
  private lift(ctx: ToolContext): string | null {
    const { agent, world, nav } = ctx;
    this.forget(agent.id);
    const homes = ctx.sys.homes;
    const ok = (at: XY): boolean => {
      const owner = homes?.lotOwnerAt(at.x, at.y) ?? null;              // its doorway and walls too (Task 3.4)
      return owner === null || owner === agent.id;
    };
    for (const spawn of world.spawns) {
      const to = nav.nearestOpen(agent.pos, spawn, ok);
      if (!to || nav.isTrapped(to)) continue;
      const from = { ...agent.pos };
      agent.pos = { ...to };
      agent.vel = { x: 0, y: 0, h: 0 };
      agent.anim = 'idle';
      ctx.emit({ type: 'rescue', agentId: agent.id, from, to: { ...to } });
      return RESCUED_TEXT;
    }
    return null;
  }
}
