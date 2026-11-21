import { describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { bigWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type SlotIndex, type WorldConfig } from '../../shared/config';
import type { AgentBody, Item, ItemKind } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import type { XY } from '../../shared/geometry';
import { FlightTracker } from '../flights';
import { NavGrid } from '../nav';
import { Rng } from '../rng';
import { comebackPlace } from '../shelter';
import { Sightings } from '../sightings';
import { withAgent } from '../testing';
import { grab, itemLabel } from '../tools/hands';
import { ALL_TOOLS } from '../tools/index';
import { RecordBook, executeCall, type ToolContext } from '../tools/registry';
import { receive } from '../tools/survival';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { CrimeBook } from './crimes';
import { Homes, homeOwnerAt } from './homes';
import rows from './fixtures/owner-thefts-20261117.json';

// Task 3.8 (spec §3.5, P7, P10): the 28 thefts the owner's two runs of 2026-11-17 recorded, replayed through the real tools
// on a fresh version-2 island. Run A: 5 agents on Big 909146722 (21 thefts); run B: 2 Sonnet agents on Full 918679849 (7).
// Each row is one thing its owner let go of outside every home: dropped, or spilled at its feet from chop, mine or craft with
// a full bag. Taken by another agent, it was a theft then; by the owner's rule it belongs to nobody now.

interface Row {
  run: 'A' | 'B'; crime: number; victim: AgentId; taker: AgentId; kind: ItemKind; lay: 'drop' | 'spill'; at: [number, number];
  tool: 'pick_up' | 'take'; inHouseOf: AgentId | null;
}
const FIXTURE = rows as Row[];
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

const NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple'];
/** Five kinds to fill a bag with, one slot each; the row's own kind is left out. */
const FILLERS: ItemKind[] = ['shell', 'pearl', 'flowers', 'mushroom', 'seed', 'fish'];

/** The run's island (version 2, every place on, a house per agent) with its agents, homes and tools. */
function island(run: 'A' | 'B') {
  const base: WorldConfig = run === 'A' ? { ...bigWorld(909146722), homes: 5 } : { ...fullWorld(918679849), homes: 2 };
  expect(base.places).toEqual({ market: true, onsen: true, port: true });
  const world = new World(base, generateWorld(base), 3600);
  const names = NAMES.slice(0, run === 'A' ? 5 : 2);
  const bodies = names.map((n) => withAgent(world, n));
  const agents = names.map((_, i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, base.law.illegal);
  const homes = new Homes(sightings);
  homes.assign(world, agents);
  const cfg: RunConfig = { ...defaultRunConfig(base), agents };
  const nav = new NavGrid(world);
  const ctxs = new Map<string, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world, agent: a, run: cfg, nav, notebook: new Notebook(), rng: new Rng(1), emit, records: new RecordBook(),
        flights: new FlightTracker(), sys: { sightings, crimes, homes },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const body = (id: AgentId): AgentBody => bodies.find((b) => b.id === id)!;
  const call = (a: AgentBody, tool: string, args: Record<string, unknown>) => executeCall(ctx(a), { tool, args }, ALL_TOOLS);
  const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: world.grid.standH(p.x, p.y) }; };
  /** A new thing of `kind` in the agent's bag, its own. */
  const hold = (a: AgentBody, kind: ItemKind): Item => {
    const it = world.addItem(kind, a.pos);
    grab(world, a, it);
    it.owner = a.id;
    return it;
  };
  /** Empties both bags, so the next row starts as the first did. */
  const emptyBags = (...as: AgentBody[]) => {
    for (const a of as) {
      for (const id of a.inventory) world.removeItem(id);
      a.inventory = [];
    }
  };
  const thefts = () => events.filter((e): e is Of<'crime'> => e.type === 'crime' && e.kind === 'theft');
  return { world, homes, body, call, ctx, at, hold, emptyBags, thefts };
}

type Island = ReturnType<typeof island>;
const islands = new Map<'A' | 'B', Island>();
const islandOf = (run: 'A' | 'B'): Island => {
  let s = islands.get(run);
  if (!s) islands.set(run, (s = island(run)));
  return s;
};

/**
 * One row through the real tools, at `spot` (the row's own, unless given): the victim lets go of a new thing of its own
 * (a drop, or `receive` spilling it at its feet from a full bag), then the taker uses the row's tool on it. Each call must
 * work and leave the thing in the taker's bag: a refused call would also make no theft. `take` on a thing nobody owns is
 * refused in its own words; then the taker picks it up, as the refusal says. Returns the thefts the row recorded.
 */
function replayRow(s: Island, row: Row, spot: XY = { x: row.at[0], y: row.at[1] }): number {
  const [victim, taker] = [s.body(row.victim), s.body(row.taker)];
  const before = s.thefts().length;
  s.at(victim, spot);
  s.at(taker, spot);
  let item: Item;
  if (row.lay === 'drop') {
    item = s.hold(victim, row.kind);
    expect(s.call(victim, 'drop', { item: item.id }), `${row.run}-${row.crime} drop`).toMatchObject({ ok: true });
  } else {
    for (const k of FILLERS.filter((f) => f !== row.kind).slice(0, 5)) s.hold(victim, k);
    const got = receive(s.ctx(victim), row.kind);
    expect(got.held, `${row.run}-${row.crime} spill`).toBe(false);
    item = got.item;
  }
  expect(item.heldBy, `${row.run}-${row.crime} lies on the ground`).toBeNull();
  const args = row.tool === 'take' ? { item: item.id, from: victim.name } : { item: item.id };
  let r = s.call(taker, row.tool, args);
  if (row.tool === 'take' && !r.ok) {
    expect(r.message, `${row.run}-${row.crime} take`).toBe(`Nobody owns the ${itemLabel(item)}: pick it up with pick_up.`);
    r = s.call(taker, 'pick_up', { item: item.id });
  }
  expect(r, `${row.run}-${row.crime} ${row.tool}`).toMatchObject({ ok: true });
  expect(taker.inventory, `${row.run}-${row.crime} the taker holds it`).toContain(item.id);
  s.emptyBags(victim, taker);
  return s.thefts().length - before;
}

/** Every recorded theft of the run, replayed at its own spot: how many are thefts now. */
function replay(run: 'A' | 'B'): number {
  const s = islandOf(run);
  let n = 0;
  for (const row of FIXTURE.filter((r) => r.run === run)) {
    // The recorded fact: none lay in a home, and none does on the version-2 island either.
    expect(homeOwnerAt(s.world, { x: row.at[0], y: row.at[1] }), `${run}-${row.crime} in a home`).toBe(row.inHouseOf);
    n += replayRow(s, row);
  }
  return n;
}

describe("the owner's recorded thefts, judged again by the owner's rule (Task 3.8)", () => {
  it('the fixture holds the 21 and 7 recorded thefts, none of them in a home', () => {
    expect(FIXTURE.filter((r) => r.run === 'A')).toHaveLength(21);
    expect(FIXTURE.filter((r) => r.run === 'B')).toHaveLength(7);
    expect(FIXTURE.every((r) => r.inHouseOf === null)).toBe(true);
  });

  it("the owner's 5-agent run: none of its 21 recorded thefts is a theft now", { timeout: 120_000 }, () => {
    expect(replay('A')).toBe(0);                          // 21 on the rules the run was made with
  });

  it("the owner's Sonnet run: none of its 7 recorded thefts is a theft now", { timeout: 120_000 }, () => {
    expect(replay('B')).toBe(0);                          // 7 on the rules the run was made with
  });

  it("row A-24's take finds the berries nobody's: take says so, and pick_up takes them, no theft", { timeout: 120_000 }, () => {
    const s = islandOf('A');
    const row = FIXTURE.find((r) => r.run === 'A' && r.crime === 24)!;
    const [victim, taker] = [s.body(row.victim), s.body(row.taker)];
    s.at(victim, { x: row.at[0], y: row.at[1] });
    s.at(taker, victim.pos);
    const berries = s.hold(victim, 'berries');
    s.call(victim, 'drop', { item: berries.id });
    const before = s.thefts().length;
    expect(s.call(taker, 'take', { item: berries.id, from: victim.name }))
      .toEqual({ ok: false, message: `Nobody owns the ${itemLabel(berries)}: pick it up with pick_up.` });
    expect(s.call(taker, 'pick_up', { item: berries.id })).toEqual({ ok: true, message: `You picked up the ${itemLabel(berries)}.` });
    expect(s.thefts().length - before).toBe(0);
    s.emptyBags(victim, taker);
  });

  it("the same pick-up inside the owner's own house is still a theft", { timeout: 120_000 }, () => {
    const s = islandOf('A');
    const row = FIXTURE.find((r) => r.run === 'A' && r.crime === 25)!;     // Green's berries, picked up by Blue
    const inside = comebackPlace(s.world, row.victim)!.spot();
    expect(homeOwnerAt(s.world, inside)).toBe(row.victim);
    const before = s.thefts().length;
    expect(replayRow(s, row, inside)).toBe(1);
    expect(s.thefts().slice(before)).toMatchObject([{ offender: row.taker, victim: row.victim }]);
  });

  it('a lent thing the borrower puts down, taken by a third agent, is still a theft from the lender', { timeout: 120_000 }, () => {
    const s = islandOf('A');
    const [red, blue, green] = [s.body('agent-1'), s.body('agent-2'), s.body('agent-3')];
    const square = { x: 28, y: 23.2 };
    for (const a of [red, blue, green]) s.at(a, square);
    const shell = s.hold(red, 'shell');
    expect(s.call(red, 'lend', { agent: 'Blue', item: shell.id })).toMatchObject({ ok: true });
    expect(s.call(blue, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(shell.owner).toBe('agent-1');
    const before = s.thefts().length;
    expect(s.call(green, 'pick_up', { item: shell.id })).toMatchObject({ ok: true });
    expect(s.thefts().slice(before)).toMatchObject([{ offender: 'agent-3', victim: 'agent-1', target: shell.id }]);
    s.emptyBags(red, blue, green);
  });
});
