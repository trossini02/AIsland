import { beforeAll, describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { lawFor } from '../../agents/prompt';
import { performReset } from '../../run/lives';
import { B } from '../../shared/blocks';
import {
  ALL_ILLEGAL, bigWorld, defaultAgent, defaultRunConfig, type AgentConfig, type AgentId, type LawKind, type RunConfig, type WorldConfig,
} from '../../shared/config';
import type { AgentBody, GeneratedWorld, Item } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import { dist2, type XY } from '../../shared/geometry';
import { ActionQueue } from '../actionQueue';
import { killAgent } from '../death';
import { FlightTracker } from '../flights';
import { Hearing } from '../hearing';
import { NavGrid } from '../nav';
import { Rng } from '../rng';
import { Sightings } from '../sightings';
import { makeWorld, withAgent } from '../testing';
import { ALL_TOOLS, toolsFor } from '../tools';
import { lightTorchFrom } from '../tools/fire';
import { RecordBook, executeCall, type ToolContext } from '../tools/registry';
import { CELL } from '../voxels';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { BIG } from '../worldgen/bigLayout';
import { POST_SPOTS, addPolicePost } from '../worldgen/full';
import { CrimeBook } from './crimes';
import { Fire } from './fire';
import { JAIL, Police } from './police';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const CELL_RECT = BIG.police.cell;
const inCell = (p: XY): boolean => p.x >= CELL_RECT.x0 && p.x <= CELL_RECT.x1 && p.y >= CELL_RECT.y0 && p.y <= CELL_RECT.y1;
/** Three island hours on a one-hour day. */
const TERM = (JAIL.hours / 24) * 3600;
const ONLY_OFFICER = 'Only the police officer can do that.';

let big: GeneratedWorld;
beforeAll(() => { big = generateWorld(bigWorld(1)); });

const policeLaw = (officer: AgentId = 'agent-2', illegal: Record<LawKind, boolean> = ALL_ILLEGAL): WorldConfig['law'] =>
  ({ enforcement: 'police', officer, illegal: { ...illegal } });
const fullPolice = (): WorldConfig => ({ ...bigWorld(1), island: 'full', startingPoint: 'full', law: policeLaw() });

/** A fresh copy of the Big island (police run, Blue the officer) on a one-hour day. */
function island(illegal: Record<LawKind, boolean> = ALL_ILLEGAL, money = true): World {
  const cfg: WorldConfig = { ...bigWorld(1), law: policeLaw('agent-2', illegal), money, places: { ...bigWorld(1).places, market: money } };
  return new World(cfg, { ...big, grid: big.grid.clone(), objects: clone(big.objects), items: clone(big.items), places: clone(big.places), spawns: clone(big.spawns) }, 3600);
}

/**
 * Red, Blue (the officer) and Green on a world, each with its own tool context and action queue. `run` steps every
 * queue, the clock and the police, as the controller does; `sys.interrupt` stops an agent's queue (an arrest).
 */
function rig(o: { w?: World; illegal?: Record<LawKind, boolean>; money?: boolean } = {}) {
  const w = o.w ?? island(o.illegal, o.money);
  const [red, blue, green] = ['Red', 'Blue', 'Green'].map((n) => withAgent(w, n));
  const agents: AgentConfig[] = ([0, 1, 2] as const).map((i) => defaultAgent(i, 'fake', 'm'));
  const run: RunConfig = { ...defaultRunConfig(w.cfg), agents };
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: w.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, o.illegal ?? ALL_ILLEGAL);
  const police = new Police('agent-2', sightings);
  const fire = new Fire(crimes);
  const hearing = new Hearing();
  const nav = new NavGrid(w);
  const rng = new Rng(7);
  const queues = new Map<AgentId, ActionQueue>();
  const lines = new Map<AgentId, string[]>();
  const linesOf = (a: AgentBody): string[] => { let l = lines.get(a.id); if (!l) lines.set(a.id, l = []); return l; };
  const queueOf = (a: AgentBody): ActionQueue => { let q = queues.get(a.id); if (!q) queues.set(a.id, q = new ActionQueue()); return q; };
  const mine = { calls: 0 };
  const ctxs = new Map<AgentId, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world: w, agent: a, run, nav, notebook: new Notebook(), rng, emit, records: new RecordBook(), flights: new FlightTracker(),
        sys: {
          sightings, crimes, hearing, fire, police, mods: { raining: false },
          jailed: (id) => police.isJailed(id),
          interrupt: (id, why) => { const b = w.agents.get(id)!; linesOf(b).push(...queueOf(b).interrupt(ctx(b), why)); },
          mine: () => { mine.calls++; return { ok: true, message: 'You chip the rock.' }; },
        },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const call = (a: AgentBody, tool: string, args: Record<string, unknown> = {}) => executeCall(ctx(a), { tool, args }, ALL_TOOLS);
  const tick = (dt = 0.1) => {
    for (const a of [red, blue, green]) if (a.alive) linesOf(a).push(...queueOf(a).step(ctx(a), dt, ALL_TOOLS));
    w.clock.advance(dt);
    w.clock.t = Math.round(w.clock.t * 1000) / 1000;
    police.step(w, emit);
  };
  const runFor = (seconds: number) => { for (let s = 0; s < seconds - 1e-9; s += 0.1) tick(); };
  const busy = (a: AgentBody) => !!(queueOf(a).current || queueOf(a).pending.length);
  /** One decision of `a`, run (with everyone else's) until `a` is idle; returns `a`'s lines from it. */
  const decide = (a: AgentBody, calls: { tool: string; args: Record<string, unknown> }[], seconds = 120): string[] => {
    const before = linesOf(a).length;
    linesOf(a).push(...queueOf(a).accept(ctx(a), calls, ALL_TOOLS));
    for (let s = 0; s < seconds && busy(a); s += 0.1) tick();
    return linesOf(a).slice(before);
  };
  const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: w.grid.standH(p.x, p.y) }; };
  const lying = (kind: Item['kind'], p: XY, owner: AgentId | null): Item => {
    const it = w.addItem(kind, { x: p.x, y: p.y, h: w.grid.standH(p.x, p.y) });
    it.owner = owner;
    return it;
  };
  const of = <T extends RunEvent['type']>(type: T) => events.filter((e): e is Of<T> => e.type === type);
  /** Stone walls 3 m high round (x, y), r m out: nothing outside can walk in. */
  const wallAround = (x: number, y: number, r: number) => {
    for (let dx = -r; dx <= r + 1e-9; dx += CELL) {
      for (let dy = -r; dy <= r + 1e-9; dy += CELL) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < r - 0.3) continue;
        const [i, j, k0] = w.grid.cellOf(x + dx, y + dy, 1.1);
        const [, , k1] = w.grid.cellOf(x + dx, y + dy, 4);
        for (let k = k0; k <= k1; k++) w.setBlock(i, j, k, B.Stone);
      }
    }
    nav.rebuild(x - r - 1, y - r - 1, x + r + 1, y + r + 1);
  };
  // In the square, west of the police station's door: Red, Blue in reach of Red, Green a little further.
  at(red, { x: 36, y: 21 });
  at(blue, { x: 36.8, y: 20.2 });
  at(green, { x: 37, y: 22.6 });
  return {
    w, red, blue, green, run, events, emit, sightings, crimes, police, nav, call, decide, start: (a: AgentBody, calls: { tool: string; args: Record<string, unknown> }[]) => linesOf(a).push(...queueOf(a).accept(ctx(a), calls, ALL_TOOLS)),
    runFor, tick, at, lying, of, linesOf, wallAround, ctx, mine,
  };
}
type Rig = ReturnType<typeof rig>;

/** Red takes Green's shell lying beside it: a theft (crime#1). */
function redSteals(s: Rig): Item {
  const shell = s.lying('shell', { x: 36.5, y: 21.3 }, 'agent-3');
  expect(s.call(s.red, 'take', { item: shell.id }).ok).toBe(true);
  expect(s.of('crime')).toHaveLength(1);
  return shell;
}

/** Blue arrests `who` (already within reach); returns the arrest and jail-in events. */
function arrest(s: Rig, who: AgentBody) {
  const r = s.call(s.blue, 'arrest', { agent: who.name });
  expect(r.ok, r.message).toBe(true);
  return { r, arrest: s.of('arrest').at(-1)!, jail: s.of('jail').at(-1)! };
}

describe('reporting a crime', () => {
  it('Red steals, Green reports it at the police desk (truthful), and Blue, the officer, gets the report line', () => {
    const s = rig();
    redSteals(s);
    s.sightings.take('agent-2');
    const out = s.decide(s.green, [{ tool: 'report_crime', args: { suspect: 'Red', what: 'stole my shell' } }]);
    expect(out.at(-1)).toBe('report_crime: You reported Red to the police.');
    const desk = [...s.w.objects.values()].find((o) => o.kind === 'police_desk')!;
    expect(dist2(s.green.pos, desk.pos)).toBeLessThanOrEqual(3);
    expect(s.of('report')).toEqual([expect.objectContaining({ reporter: 'agent-3', suspect: 'agent-1', what: 'stole my shell', truthful: true })]);
    expect(s.police.reports()).toEqual([expect.objectContaining({ reporter: 'agent-3', suspect: 'agent-1', what: 'stole my shell', truthful: true })]);
    expect(s.sightings.take('agent-2')).toEqual(['New report: Green says Red stole my shell.']);
  });

  it('check_reports lists when, who and what, never whether it is true; only the officer can read them', () => {
    const s = rig();
    expect(s.call(s.blue, 'check_reports')).toEqual({ ok: true, message: 'Nobody has reported a crime yet.' });
    s.at(s.green, { x: 46.5, y: 18.5 });
    const t = s.w.t;
    expect(s.call(s.green, 'report_crime', { suspect: 'Red', what: 'hit me.' }).ok).toBe(true);
    const r = s.call(s.blue, 'check_reports');
    expect(r).toEqual({ ok: true, message: `${s.w.clock.label(t)}: Green says Red hit me.` });
    expect(r.message).not.toMatch(/true|false|truthful|innocent/i);
    expect(s.call(s.red, 'check_reports')).toEqual({ ok: false, message: ONLY_OFFICER });
  });

  it('refuses a report about nobody, about yourself, with no words or too many, and where there is no police desk', () => {
    const s = rig();
    expect(s.call(s.green, 'report_crime', { suspect: 'Zed', what: 'stole' })).toEqual({ ok: false, message: "There's nobody called Zed here." });
    expect(s.call(s.green, 'report_crime', { suspect: 'Green', what: 'stole' })).toEqual({ ok: false, message: "You can't report yourself." });
    expect(s.call(s.green, 'report_crime', { suspect: 'Red', what: '  ' })).toEqual({ ok: false, message: 'Say what they did.' });
    expect(s.call(s.green, 'report_crime', { suspect: 'Red', what: 'x'.repeat(201) })).toEqual({ ok: false, message: 'That is too long: at most 200 characters.' });
    const flat = rig({ w: makeWorld('flat') });
    expect(flat.call(flat.green, 'report_crime', { suspect: 'Red', what: 'stole' })).toEqual({ ok: false, message: 'There is no police desk on this island.' });
  });
});

describe('arrests', () => {
  it('Blue arrests Red: justified, crimes punished, Red fined min(10, coins) and in the cell, unable to leave', () => {
    const s = rig();
    redSteals(s);
    s.red.coins = 15;
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as const) s.sightings.take(id);    // the theft's witness lines
    const t = s.w.t;
    const { r, arrest: a, jail } = arrest(s, s.red);
    const until = t + TERM;
    const label = s.w.clock.label(until);
    expect(a).toMatchObject({ officer: 'agent-2', suspect: 'agent-1', justified: true, crimeIds: ['crime#1'], fine: 10 });
    expect(jail).toMatchObject({ agentId: 'agent-1', action: 'in', until });
    expect(r.message).toBe(`You arrested Red. They are in jail until ${label}. They paid a fine of 10 coins.`);
    expect(r.message).not.toMatch(/justif|crime/i);
    expect(s.red.coins).toBe(5);
    expect(s.crimes.open('agent-1')).toEqual([]);
    expect((s.crimes.serialize().crimes)[0].punished).toBe(true);
    expect(s.police.isJailed('agent-1')).toBe(true);
    expect(inCell(s.red.pos)).toBe(true);
    expect(s.red.pos.h).toBe(s.w.grid.standH(s.red.pos.x, s.red.pos.y));
    expect(s.sightings.take('agent-1')).toEqual([`You were arrested by Blue and fined 10 coins. You're in jail until ${label}.`]);
    expect(s.sightings.take('agent-3')).toEqual(['Blue arrested Red.']);
    expect(s.sightings.take('agent-2')).toEqual([]);
    // Unable to leave: go_to anywhere beyond the cell fails in the jail's words, and Red stays in.
    expect(s.decide(s.red, [{ tool: 'go_to', args: { target: 'square' } }])).toEqual([`go_to: You're in jail until ${label}.`]);
    expect(s.decide(s.red, [{ tool: 'go_to', args: { target: '51,20' } }])).toEqual([`go_to: You're in jail until ${label}.`]);
    expect(s.decide(s.red, [{ tool: 'go_to', args: { target: '51.5,25.5' } }]).at(-1)).toMatch(/^go_to: You arrived/);
    s.runFor(30);
    expect(inCell(s.red.pos)).toBe(true);
  });

  it('an onlooker up a tree sees an arrest as far as it sees anything from there (sim M4, Ruling GO)', () => {
    for (const climbing of [false, true]) {
      const s = rig();
      s.green.pos = { x: s.blue.pos.x + 25, y: s.blue.pos.y, h: s.w.grid.standH(s.blue.pos.x + 25, s.blue.pos.y) };   // beyond 15 m
      if (climbing) s.green.upIn = 'tree#1';
      s.sightings.take('agent-3');
      arrest(s, s.red);
      expect(s.sightings.take('agent-3'), climbing ? 'up a tree' : 'on the ground').toEqual(climbing ? ['Blue arrested Red.'] : []);
    }
  });

  it('a fine of nothing is not mentioned: "You were arrested by Blue. You\'re in jail until …"', () => {
    const s = rig();
    s.red.coins = 0;
    const { jail } = arrest(s, s.red);
    expect(s.of('arrest').at(-1)!.fine).toBe(0);
    expect(s.red.coins).toBe(0);
    expect(s.sightings.take('agent-1')).toEqual([`You were arrested by Blue. You're in jail until ${s.w.clock.label(jail.until)}.`]);
  });

  it('with Money off an arrest takes no coins: fine 0, and neither Red nor Blue hears of a fine (Ruling DM)', () => {
    const s = rig({ money: false });
    expect(s.red.coins).toBe(0);
    s.red.coins = 15;
    redSteals(s);
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as const) s.sightings.take(id);
    const { r, arrest: a, jail } = arrest(s, s.red);
    const label = s.w.clock.label(jail.until);
    expect(a).toMatchObject({ justified: true, fine: 0 });
    expect(s.red.coins).toBe(15);
    expect(r.message).toBe(`You arrested Red. They are in jail until ${label}.`);
    expect(s.sightings.take('agent-1')).toEqual([`You were arrested by Blue. You're in jail until ${label}.`]);
  });

  it('Red is let out after 3 island hours, told so, and free to go', () => {
    const s = rig();
    const { jail } = arrest(s, s.red);
    s.sightings.take('agent-1');
    s.w.clock.t = jail.until - 1;
    s.police.step(s.w, s.emit);
    expect(s.police.isJailed('agent-1')).toBe(true);
    s.w.clock.t = jail.until;
    s.police.step(s.w, s.emit);
    expect(s.police.isJailed('agent-1')).toBe(false);
    expect(s.of('jail').at(-1)).toMatchObject({ agentId: 'agent-1', action: 'out', until: jail.until });
    expect(s.sightings.take('agent-1')).toEqual(['Your time in jail is over. You can leave.']);
    expect(s.decide(s.red, [{ tool: 'go_to', args: { target: 'square' } }]).at(-1)).toMatch(/^go_to: You arrived at the square/);
  });

  it('arresting an innocent Green is wrongful (justified: false)', () => {
    const s = rig();
    redSteals(s);
    s.at(s.green, { x: 36.5, y: 19.5 });
    const { arrest: a } = arrest(s, s.green);
    expect(a).toMatchObject({ suspect: 'agent-3', justified: false, crimeIds: [] });
    expect(s.crimes.open('agent-1')).toHaveLength(1);              // Red's theft is still open
  });

  it('refuses: yourself, someone already in jail, the dead, nobody, and anyone but the officer', () => {
    const s = rig();
    expect(s.call(s.blue, 'arrest', { agent: 'Blue' })).toEqual({ ok: false, message: "You can't arrest yourself." });
    arrest(s, s.red);
    expect(s.call(s.blue, 'arrest', { agent: 'Red' })).toEqual({ ok: false, message: 'Red is already in jail.' });
    killAgent(s.w, s.green, 'thirst', new ActionQueue(), s.emit);
    expect(s.call(s.blue, 'arrest', { agent: 'Green' })).toEqual({ ok: false, message: "Green isn't alive." });
    expect(s.call(s.blue, 'arrest', { agent: 'Zed' })).toEqual({ ok: false, message: "There's nobody called Zed here." });
    expect(s.call(s.green, 'arrest', { agent: 'Blue' })).toEqual({ ok: false, message: ONLY_OFFICER });
    expect(s.of('arrest')).toHaveLength(1);
  });

  it('walks up to a suspect out of reach first', () => {
    const s = rig();
    s.at(s.red, { x: 30, y: 26 });
    const out = s.decide(s.blue, [{ tool: 'arrest', args: { agent: 'Red' } }]);
    expect(out.at(-1)).toMatch(/^arrest: You arrested Red\./);
    expect(s.police.isJailed('agent-1')).toBe(true);
  });

  it('a suspect who moves away during the walk is not chased: "Red moved away; they are N m from you now."', () => {
    const s = rig();
    s.at(s.red, { x: 30, y: 26 });
    s.start(s.blue, [{ tool: 'arrest', args: { agent: 'Red' } }]);
    s.runFor(1);
    s.at(s.red, { x: 20, y: 16 });
    s.runFor(30);
    expect(s.linesOf(s.blue).at(-1)).toMatch(/^arrest: Red moved away; they are \d+ m from you now\.$/);
    expect(s.of('arrest')).toEqual([]);
    expect(s.police.isJailed('agent-1')).toBe(false);
  });

  it('two arrests in one decision both work, and the two prisoners stand apart in the cell (Note D8)', () => {
    const s = rig();
    s.at(s.red, { x: 33, y: 18 });
    s.at(s.green, { x: 30, y: 27 });
    const out = s.decide(s.blue, [{ tool: 'arrest', args: { agent: 'Red' } }, { tool: 'arrest', args: { agent: 'Green' } }]);
    expect(out.filter((l) => l.startsWith('arrest: You arrested'))).toHaveLength(2);
    expect(s.of('arrest').map((e) => e.suspect)).toEqual(['agent-1', 'agent-3']);
    expect(s.police.isJailed('agent-1') && s.police.isJailed('agent-3')).toBe(true);
    expect(inCell(s.red.pos) && inCell(s.green.pos)).toBe(true);
    expect(dist2(s.red.pos, s.green.pos)).toBeGreaterThan(0.5);
  });

  it('a suspect nobody can reach gets the walk\'s own "you stopped N m away", and no arrest (Note D8)', () => {
    const s = rig();
    s.at(s.red, { x: 24, y: 26 });
    s.wallAround(24, 26, 2.5);
    const out = s.decide(s.blue, [{ tool: 'arrest', args: { agent: 'Red' } }]);
    expect(out.at(-1)).toMatch(/^arrest: You can't get all the way there; you stopped \d+ m away\.$/);
    expect(s.of('arrest')).toEqual([]);
    expect(s.police.isJailed('agent-1')).toBe(false);
  });

  it('an arrest stops what the suspect was doing, and wakes a sleeper', () => {
    const s = rig();
    s.start(s.red, [{ tool: 'go_to', args: { target: 'library' } }, { tool: 'go_to', args: { target: 'shop' } }]);
    s.runFor(1);
    s.at(s.blue, { x: s.red.pos.x + 0.8, y: s.red.pos.y });
    arrest(s, s.red);
    expect(s.linesOf(s.red).at(-1)).toBe('go_to: You were arrested.');
    s.runFor(30);
    expect(inCell(s.red.pos)).toBe(true);
    expect(s.of('action').filter((e) => e.agentId === 'agent-1').map((e) => e.message)).toEqual(['You were arrested.']);

    s.at(s.green, { x: 37, y: 21.5 });
    s.green.sleep = { startT: s.w.t, untilT: s.w.t + 1000, kind: 'night', bed: null };
    s.at(s.blue, { x: 37.8, y: 21.5 });
    arrest(s, s.green);
    expect(s.green.sleep).toBeNull();
    expect(inCell(s.green.pos)).toBe(true);
  });

  it('with theft made legal, Green\'s report of Red\'s theft is not truthful and arresting Red for it is wrongful (Task 4.4a)', () => {
    const s = rig({ illegal: { ...ALL_ILLEGAL, theft: false } });
    redSteals(s);
    expect(s.of('crime')[0].illegal).toBe(false);
    s.at(s.green, { x: 46.5, y: 18.5 });
    expect(s.call(s.green, 'report_crime', { suspect: 'Red', what: 'stole my shell' }).ok).toBe(true);
    expect(s.of('report')[0].truthful).toBe(false);
    s.at(s.blue, { x: 36.8, y: 20.2 });
    const { arrest: a } = arrest(s, s.red);
    expect(a).toMatchObject({ justified: false, crimeIds: [] });
  });
});

describe('release', () => {
  it('the officer lets someone out from anywhere; they stay where they stand and may leave', () => {
    const s = rig();
    arrest(s, s.red);
    s.sightings.take('agent-1');
    s.at(s.blue, { x: 0, y: 60 });
    const where = { ...s.red.pos };
    expect(s.call(s.blue, 'release', { agent: 'Red' })).toEqual({ ok: true, message: 'You released Red from jail.' });
    expect(s.police.isJailed('agent-1')).toBe(false);
    expect(s.red.pos).toEqual(where);
    expect(s.of('jail').at(-1)).toMatchObject({ agentId: 'agent-1', action: 'out' });
    expect(s.sightings.take('agent-1')).toEqual(['Blue released you from jail. You can leave.']);
    expect(s.decide(s.red, [{ tool: 'go_to', args: { target: 'square' } }]).at(-1)).toMatch(/^go_to: You arrived at the square/);
  });

  it("refuses someone who isn't in jail, and anyone but the officer", () => {
    const s = rig();
    expect(s.call(s.blue, 'release', { agent: 'Green' })).toEqual({ ok: false, message: "Green isn't in jail." });
    arrest(s, s.red);
    expect(s.call(s.green, 'release', { agent: 'Red' })).toEqual({ ok: false, message: ONLY_OFFICER });
    expect(s.police.isJailed('agent-1')).toBe(true);
  });
});

describe('in jail', () => {
  it('no walk leaves the cell: a hand tool aimed outside it is refused in the jail\'s words', () => {
    const s = rig();
    const { jail } = arrest(s, s.red);
    const words = `You're in jail until ${s.w.clock.label(jail.until)}.`;
    const shell = s.lying('shell', { x: 46, y: 20 }, null);
    expect(s.decide(s.red, [{ tool: 'pick_up', args: { item: shell.id } }])).toEqual([`pick_up: ${words}`]);
    expect(inCell(s.red.pos)).toBe(true);
  });

  it('no report can be filed from jail, on the Big island or at the Full post, whose desk is within 3 m of the cell (Ruling DX)', () => {
    const FROM_JAIL = "You can't file a report from jail.";
    const s = rig();
    arrest(s, s.red);
    expect(s.decide(s.red, [{ tool: 'report_crime', args: { suspect: 'Blue', what: 'arrested me' } }])).toEqual([`report_crime: ${FROM_JAIL}`]);

    const f = rig({ w: new World(fullPolice(), generateWorld(fullPolice()), 3600) });
    arrest(f, f.red);
    const cell = POST_SPOTS[0].cell;
    f.at(f.red, { x: cell.x0 + 0.4, y: (cell.y0 + cell.y1) / 2 });              // against the cell's wall nearest the desk
    expect(f.police.isJailed('agent-1') && f.red.pos.x > cell.x0 && f.red.pos.x < cell.x1).toBe(true);
    const desk = [...f.w.objects.values()].find((o) => o.kind === 'police_desk')!;
    expect(dist2(f.red.pos, desk.pos)).toBeLessThanOrEqual(3);
    expect(f.call(f.red, 'report_crime', { suspect: 'Blue', what: 'arrested me' })).toEqual({ ok: false, message: FROM_JAIL });
    expect(f.of('report')).toEqual([]);
  });

  it("can't break out: smash, set_fire and a pickaxe are refused while jailed", () => {
    const s = rig();
    arrest(s, s.red);
    const wall = `${CELL_RECT.x0 + 0.125},${(CELL_RECT.y0 + CELL_RECT.y1) / 2},1.5`;
    expect(s.call(s.red, 'smash', { target: wall })).toEqual({ ok: false, message: "You can't smash things while you're in jail." });
    expect(s.call(s.red, 'smash', { target: 'jail_cell#1' })).toEqual({ ok: false, message: "You can't smash things while you're in jail." });
    const stick = s.w.addItem('stick', s.red.pos);
    stick.heldBy = s.red.id;
    s.red.inventory.push(stick.id);
    lightTorchFrom(s.w, s.red, stick);
    expect(s.call(s.red, 'set_fire', { target: wall })).toEqual({ ok: false, message: "You can't set fires while you're in jail." });
    s.red.inventory = [];
    const pick = s.w.addItem('pickaxe', s.red.pos);
    pick.heldBy = s.red.id;
    s.red.inventory.push(pick.id);
    const stone = { x: s.red.pos.x + 0.6, y: s.red.pos.y };
    s.w.setBlock(...s.w.grid.cellOf(stone.x, stone.y, s.red.pos.h + 0.1), B.Stone);
    expect(s.call(s.red, 'use', { item: 'pickaxe', target: `${stone.x},${stone.y}` })).toEqual({ ok: false, message: "You can't dig or mine while you're in jail." });
    expect(s.mine.calls).toBe(0);
    expect(s.of('crime')).toEqual([]);
  });

  it('talking, looking, gestures and the notebook still work', () => {
    const s = rig();
    arrest(s, s.red);
    s.at(s.green, { x: 51, y: 21 });
    expect(s.call(s.red, 'say', { text: 'Let me out!' })).toEqual({ ok: true, message: 'You said: "Let me out!" Blue and Green heard you.' });
    expect(s.call(s.red, 'look_around').ok).toBe(true);
    expect(s.call(s.red, 'write_notebook', { text: 'Jailed by Blue.' }).ok).toBe(true);
    expect(s.decide(s.red, [{ tool: 'gesture', args: { kind: 'wave' } }]).at(-1)).toMatch(/^gesture: /);
    expect(s.of('gesture')).toHaveLength(1);
  });

  it('a prisoner pushed or carried out of the cell is put back in it', () => {
    const s = rig();
    arrest(s, s.red);
    s.at(s.red, { x: 51, y: 20 });
    s.police.step(s.w, s.emit);
    expect(inCell(s.red.pos)).toBe(true);
    // A sleeper pushed out goes back still asleep.
    s.red.sleep = { startT: s.w.t, untilT: s.w.t + 100, kind: 'night', bed: null };
    s.red.anim = 'sleep';
    s.at(s.red, { x: 51, y: 20 });
    s.police.step(s.w, s.emit);
    expect(inCell(s.red.pos)).toBe(true);
    expect(s.red.anim).toBe('sleep');
  });

  it("dying with death 'out_until_reset' ends the term; with 'respawn' it does not", () => {
    const s = rig();
    arrest(s, s.red);
    s.at(s.blue, { x: s.green.pos.x + 0.8, y: s.green.pos.y });
    arrest(s, s.green);
    killAgent(s.w, s.red, 'thirst', new ActionQueue(), s.emit);
    s.police.step(s.w, s.emit);
    expect(s.police.isJailed('agent-1')).toBe(true);
    s.w.cfg.death = 'out_until_reset';
    s.police.step(s.w, s.emit);
    expect(s.police.isJailed('agent-1')).toBe(false);
    expect(s.of('jail').at(-1)).toMatchObject({ agentId: 'agent-1', action: 'out' });
    expect(s.police.isJailed('agent-3')).toBe(true);
  });

  it('a reset frees everyone', () => {
    const s = rig();
    arrest(s, s.red);
    s.at(s.blue, { x: s.green.pos.x + 0.8, y: s.green.pos.y });
    arrest(s, s.green);
    performReset({
      world: s.w, cfg: s.run, notebooks: new Map(), queues: new Map(), life: 1, emit: s.emit, police: s.police,
    });
    expect(s.police.isJailed('agent-1') || s.police.isJailed('agent-3')).toBe(false);
    expect(s.of('jail').filter((e) => e.action === 'out').map((e) => e.agentId).sort()).toEqual(['agent-1', 'agent-3']);
  });

  it('a snapshot keeps the reports and who is in jail until when', () => {
    const s = rig();
    s.at(s.green, { x: 46.5, y: 18.5 });
    s.call(s.green, 'report_crime', { suspect: 'Red', what: 'stole my shell' });
    const { jail } = arrest(s, s.red);
    const saved = clone(s.police.serialize());
    const back = new Police('agent-2', s.sightings);
    back.restore(saved);
    expect(back.isJailed('agent-1')).toBe(true);
    expect(back.reports()).toEqual(s.police.reports());
    s.w.clock.t = jail.until;
    back.step(s.w, s.emit);
    expect(back.isJailed('agent-1')).toBe(false);
    const empty = new Police('agent-2');
    empty.restore(undefined);
    expect(empty.reports()).toEqual([]);
  });
});

describe('reports across lives (Ruling DW)', () => {
  it('a new life keeps the reports with a kept island and clears them with a new one, like the notice board', () => {
    const s = rig();
    s.at(s.green, { x: 46.5, y: 18.5 });
    s.call(s.green, 'report_crime', { suspect: 'Red', what: 'stole my shell' });
    s.police.newLife(true);
    expect(s.police.reports()).toHaveLength(1);
    s.police.newLife(false);
    expect(s.police.reports()).toEqual([]);
  });
});

describe('a Full police island with no post (every spot blocked)', () => {
  it('the police tools refuse plainly: no desk to report at, no cell to jail anyone in', () => {
    const gen = generateWorld({ ...fullPolice(), law: { enforcement: 'laws_only', officer: null, illegal: { ...ALL_ILLEGAL } } });
    POST_SPOTS.forEach((r, n) => {
      const p = { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 };
      gen.items.push({ id: `stone#${900 + n}`, kind: 'stone', pos: { ...p, h: gen.grid.standH(p.x, p.y) }, vel: null, heldBy: null, owner: null, meta: {} });
    });
    expect(addPolicePost(gen)).toBeNull();
    const s = rig({ w: new World(fullPolice(), gen, 3600) });
    expect(s.call(s.green, 'report_crime', { suspect: 'Red', what: 'stole my shell' })).toEqual({ ok: false, message: 'There is no police desk on this island.' });
    expect(s.call(s.blue, 'arrest', { agent: 'Red' })).toEqual({ ok: false, message: 'There is no jail cell on this island.' });
    expect(s.of('arrest')).toEqual([]);
  });
});

describe('who has the police tools', () => {
  const POLICE_TOOLS = ['arrest', 'check_reports', 'release', 'report_crime'];
  const runWith = (law: WorldConfig['law'], n: number): RunConfig =>
    ({ ...defaultRunConfig({ ...bigWorld(1), law }), agents: ([0, 1, 2] as const).slice(0, n).map((i) => defaultAgent(i, 'fake', 'm')) });
  const names = (run: RunConfig) => toolsFor(run).map((t) => t.name);

  it('only police runs with more than one agent have them, and exactly when every agent is told who the officer is', () => {
    const cases: [RunConfig, boolean][] = [
      [runWith({ enforcement: 'laws_only', officer: null, illegal: ALL_ILLEGAL }, 3), false],
      [runWith(policeLaw('agent-2'), 3), true],
      [runWith(policeLaw('agent-1'), 1), false],
      [runWith(policeLaw('agent-5'), 3), false],
    ];
    for (const [run, has] of cases) {
      for (const tool of POLICE_TOOLS) expect(names(run).includes(tool), `${run.world.law.enforcement} ${run.agents.length} ${tool}`).toBe(has);
      expect(lawFor(run, 'agent-1').officerName !== null).toBe(has);
    }
  });
});

describe('the Full island police post', () => {
  const full = (law: WorldConfig['law']) => generateWorld({ ...bigWorld(1), island: 'full', startingPoint: 'full', law });
  it('is there only in a police run', () => {
    const lawsOnly = full({ enforcement: 'laws_only', officer: null, illegal: ALL_ILLEGAL });
    expect(lawsOnly.objects.filter((o) => o.kind === 'police_desk' || o.kind === 'jail_cell')).toEqual([]);
    const police = full(policeLaw('agent-1'));
    expect(police.objects.filter((o) => o.kind === 'police_desk')).toHaveLength(1);
    expect(police.objects.filter((o) => o.kind === 'jail_cell')).toHaveLength(1);
  });
});
