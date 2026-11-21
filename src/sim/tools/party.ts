import { Notebook } from '../../agents/notebook';
import type { ToolCall } from '../../shared/agentTypes';
import { defaultAgent, defaultRunConfig, type RunConfig, type SlotIndex } from '../../shared/config';
import type { AgentBody } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import { ActionQueue } from '../actionQueue';
import { killAgent } from '../death';
import { Deals } from '../deals';
import { Groups } from '../groups';
import { Music } from '../music';
import { NamedPlaces } from '../namedPlaces';
import { NoticeBoard } from '../noticeBoard';
import { OwnerChannel } from '../owner';
import { Votes } from '../votes';
import { FlightTracker } from '../flights';
import { Hearing } from '../hearing';
import { Cooldowns } from '../cooldowns';
import { CrimeBook } from '../law/crimes';
import { NavGrid } from '../nav';
import { buildObservation } from '../observe';
import { Rng } from '../rng';
import { Sightings } from '../sightings';
import { Tag } from '../tag';
import { makeWorld, withAgent } from '../testing';
import type { World } from '../world';
import { stepArt } from './art';
import { toolsFor } from './index';
import { settleClimbers } from './nature';
import { RecordBook, executeCall, type ToolContext, type ToolDef, type ToolResult } from './registry';

export const PARTY_NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple'] as const;
export type PartyName = (typeof PARTY_NAMES)[number];

/**
 * Test-only: a few agents on one island, each with its own action queue and tool context, sharing what a run shares
 * (hearing, sightings, the game of tag, flights, records, the crime book, trade offers, the cooldowns, the board, votes,
 * groups, named places, music, the owner's channel and one seeded Rng). `tick` steps them as the controller does: every
 * living agent's queue, then the flights, then the clock, then the climbers, the votes, the music and the art.
 */
export interface Party {
  world: World; run: RunConfig; tools: ToolDef[]; events: RunEvent[]; rng: Rng;
  hearing: Hearing; sightings: Sightings; tag: Tag; flights: FlightTracker; records: RecordBook; crimes: CrimeBook; cooldowns: Cooldowns;
  board: NoticeBoard; votes: Votes; groups: Groups; places: NamedPlaces; music: Music; owner: OwnerChannel;
  body(name: PartyName): AgentBody;
  ctx(name: PartyName): ToolContext;
  q(name: PartyName): ActionQueue;
  /** Stands the agent at (x, y) on the floor there. */
  place(name: PartyName, x: number, y: number): AgentBody;
  /** One call, straight through executeCall (no queue). */
  call(name: PartyName, tool: string, args?: Record<string, unknown>): ToolResult;
  /** A decision through the agent's action queue; its lines. */
  decide(name: PartyName, calls: ToolCall[]): string[];
  /** Island seconds of steps; each agent's lines (action results and landings). */
  tick(seconds: number, dt?: number): Record<PartyName, string[]>;
  /** The agent's observation now, taking what it heard and saw. */
  obs(name: PartyName): string;
  /** Kills the agent where it stands. */
  kill(name: PartyName, cause?: string): void;
}

export function makeParty(count = 3, world: World = makeWorld('flat'), seed = 1): Party {
  const names = PARTY_NAMES.slice(0, count);
  const run: RunConfig = { ...defaultRunConfig(world.cfg), agents: names.map((_, i) => defaultAgent(i as SlotIndex, 'fake', 'm')) };
  const tools = toolsFor(run);
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const rng = new Rng(seed);
  const hearing = new Hearing();
  const sightings = new Sightings();
  const tag = new Tag();
  const flights = new FlightTracker();
  const records = new RecordBook();
  const crimes = new CrimeBook(sightings, run.world.law.illegal);
  const deals = new Deals((id) => run.agents.find((a) => a.id === id)?.name ?? id);
  const cooldowns = new Cooldowns();
  const board = new NoticeBoard();
  const votes = new Votes();
  const groups = new Groups();
  const places = new NamedPlaces();
  const music = new Music();
  const owner = new OwnerChannel();
  const nav = new NavGrid(world);
  const bodies = new Map<PartyName, AgentBody>();
  const queues = new Map<PartyName, ActionQueue>();
  const ctxs = new Map<PartyName, ToolContext>();
  for (const name of names) {
    const agent = withAgent(world, name);
    bodies.set(name, agent);
    queues.set(name, new ActionQueue());
    ctxs.set(name, {
      world, agent, run, nav, notebook: new Notebook(), rng, emit, records, flights,
      sys: { hearing, sightings, tag, crimes, deals, cooldowns, board, votes, groups, namedPlaces: places, music, owner, activityOf },
    });
  }
  const nameOf = (id: string) => names.find((n) => bodies.get(n)!.id === id);
  function activityOf(id: string): string | null { const n = nameOf(id); return n ? queues.get(n)!.activity() : null; }
  const party: Party = {
    world, run, tools, events, rng, hearing, sightings, tag, flights, records, crimes, cooldowns, board, votes, groups, places, music, owner,
    body: (n) => bodies.get(n)!,
    ctx: (n) => ctxs.get(n)!,
    q: (n) => queues.get(n)!,
    place(n, x, y) {
      const a = bodies.get(n)!;
      a.pos = { x, y, h: world.grid.standH(x, y) };
      return a;
    },
    call: (n, tool, args = {}) => executeCall(ctxs.get(n)!, { tool, args }, tools),
    decide: (n, calls) => queues.get(n)!.accept(ctxs.get(n)!, calls, tools),
    tick(seconds, dt = 0.1) {
      const out = Object.fromEntries(names.map((n) => [n, [] as string[]])) as Record<PartyName, string[]>;
      for (let s = 0; s < seconds - 1e-9; s += dt) {
        for (const n of names) if (bodies.get(n)!.alive) out[n].push(...queues.get(n)!.step(ctxs.get(n)!, dt, tools));
        for (const o of flights.step({ world, emit, records }, dt)) {
          const who = nameOf(o.agentId);
          if (who) out[who].push(o.text);
        }
        world.clock.advance(dt);
        world.clock.t = Math.round(world.clock.t * 1000) / 1000;
        settleClimbers(world);
        votes.step(world, board, sightings, emit);
        music.step(world, emit);
        stepArt(world);
      }
      return out;
    },
    obs(n) {
      const a = bodies.get(n)!;
      return buildObservation({
        world, agent: a, results: [], heard: hearing.take(a.id), events: sightings.take(a.id), nudge: false, notebookLength: 0,
        busy: queues.get(n)!.busy(ctxs.get(n)!), tag, groups, music, activityOf,
      });
    },
    kill(n, cause = 'a test') { killAgent(world, bodies.get(n)!, cause, queues.get(n)!, emit); },
  };
  return party;
}
