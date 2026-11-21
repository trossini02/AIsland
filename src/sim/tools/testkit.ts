import { Notebook } from '../../agents/notebook';
import type { RunEvent, RunEventBody } from '../../shared/events';
import { fullWorld, defaultRunConfig } from '../../shared/config';
import { ActionQueue } from '../actionQueue';
import { FlightTracker } from '../flights';
import { Hearing } from '../hearing';
import { killAgent } from '../death';
import { Cooldowns } from '../cooldowns';
import { CrimeBook } from '../law/crimes';
import { NoticeBoard } from '../noticeBoard';
import { Plans } from '../plans';
import { Sightings } from '../sightings';
import { NavGrid } from '../nav';
import { Rng } from '../rng';
import { makeWorld, withAgent } from '../testing';
import type { World } from '../world';
import { mineAt } from './craft';
import { RecordBook, type ToolContext, type ToolDef } from './registry';

export interface Rig { ctx: ToolContext; events: RunEvent[]; q: ActionQueue; reset(): void }

/**
 * A world with Red at the first spawn, a nav grid and a tool context that records every emitted event. Its kill
 * path kills an agent where it stands (another agent's queue is not the rig's to clear).
 */
export function makeRig(world: World = makeWorld('full')): Rig {
  const agent = withAgent(world, 'Red');
  const start = { ...agent.pos };
  const events: RunEvent[] = [];
  const sightings = new Sightings();
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const run = defaultRunConfig(fullWorld(1));
  const ctx: ToolContext = {
    world, agent, run, nav: new NavGrid(world), notebook: new Notebook(),
    rng: new Rng(1), emit, records: new RecordBook(), flights: new FlightTracker(),
    sys: {
      hearing: new Hearing(), sightings, board: new NoticeBoard(), plans: new Plans(), crimes: new CrimeBook(sightings, run.world.law.illegal),
      kill: (a, cause) => killAgent(world, a, cause, a.id === agent.id ? rig.q : new ActionQueue(), emit),
      mine: mineAt, cooldowns: new Cooldowns(),
    },
  };
  const rig: Rig = {
    ctx, events, q: new ActionQueue(),
    reset() {
      agent.pos = { ...start };
      agent.vel = { x: 0, y: 0, h: 0 };
      agent.anim = 'idle';
      agent.inventory = [];
      world.clock.t = 0;
      events.length = 0;
      rig.q = new ActionQueue();
    },
  };
  return rig;
}

/** Steps the queue (advancing the clock after each step, as the controller does) until it is idle. */
export function stepUntilIdle(q: ActionQueue, ctx: ToolContext, tools: ToolDef[], maxSeconds: number, dt = 0.1): string[] {
  const out: string[] = [];
  for (let s = 0; s < maxSeconds && (q.current || q.pending.length); s += dt) {
    out.push(...q.step(ctx, dt, tools));
    ctx.world.clock.advance(dt);
  }
  return out;
}
