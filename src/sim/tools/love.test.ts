import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../../agents/providers/fake';
import { RunController, runFor, type ControllerDeps, type Driver } from '../../run/controller';
import { DT } from '../../run/drivers';
import { computeReport } from '../../run/report';
import type { AgentRun } from '../../run/rounds';
import { RunStore } from '../../run/store';
import { testMeta } from '../../run/testEvents';
import { computeBehaviour } from '../../run/trackers';
import { BEHAVIOUR } from '../../shared/behaviour';
import { SMARTER_OFF, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type Sex } from '../../shared/config';
import type { AgentBody, WorldObject } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { gestureBodies, type FeedItem } from '../../shared/live';
import type { XY } from '../../shared/geometry';
import { homeRect } from '../law/homes';
import type { Sightings } from '../sightings';
import { toolsFor } from './index';
import { executeCall, type ToolResult } from './registry';

// Task 7.7 (spec §12.7, Rulings CK, HD-HH): dating, partners, moving in, holding hands and a kiss, in a run.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-love-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const NO_VITALS = { hunger: false, thirst: false, sleep: false, health: false };
const SLOTS = [0, 1, 2, 3, 4] as const;
/** Red a woman, Blue a man, Green None, Yellow a man, Purple a woman. */
const SEXES: Record<AgentId, Sex> = {
  'agent-1': 'female', 'agent-2': 'male', 'agent-3': 'none', 'agent-4': 'male', 'agent-5': 'female',
  'agent-6': 'none', 'agent-7': 'none', 'agent-8': 'none', 'agent-9': 'none', 'agent-10': 'none',
};
const LOVE = ['accept_relationship', 'ask_out', 'break_up', 'decline_relationship', 'hold_hands', 'kiss', 'move_in', 'propose_partnership'];
/** The five that act on the other agent in person (Ruling HD); the other three name it in the abstract. */
const IN_PERSON = ['ask_out', 'hold_hands', 'kiss', 'move_in', 'propose_partnership'];
const HOUR = 150;                                                        // an island hour of a 60-minute day
const ASK = 'Answer with accept_relationship or decline_relationship.';

interface Opts { agents?: number; island?: 'full' | 'big'; relationships?: boolean; sexes?: Partial<Record<AgentId, Sex>>; toolsOff?: string[]; patch?: Partial<RunConfig> }

/**
 * Red, Blue and Green (or more) on the Big island, Relationships on, no vitals or events; a 60-minute day, a 10 s pace.
 * Smarter agents off (on in every preset since Task 4.7): these runs are about relationships, and remembering makes the
 * five-agent ones slower in real time, past runFor's 20 s budget when the whole suite runs at once.
 */
function config(o: Opts = {}): RunConfig {
  const w = (o.island ?? 'big') === 'big' ? bigWorld(1) : fullWorld(1);
  return {
    ...defaultRunConfig({
      ...w, vitals: NO_VITALS, events: { zombies: false, daily: NO_DAILY }, relationships: o.relationships ?? true, toolsOff: o.toolsOff ?? [],
      smarter: { ...SMARTER_OFF },
    }),
    agents: SLOTS.slice(0, o.agents ?? 3).map((i) => { const a = defaultAgent(i, 'fake', 'fake'); return { ...a, sex: o.sexes?.[a.id] ?? SEXES[a.id] }; }),
    spendingLimitUsd: null, askMood: false, dayLengthMinutes: 60, paceSeconds: 10, resetEveryHours: null, lengthHours: 8, ...o.patch,
  };
}

interface Rig { c: RunController; store: RunStore; providers: Map<AgentId, FakeProvider>; cfg: RunConfig; feed: FeedItem[] }

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}): Rig {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<AgentId, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => { const p = new FakeProvider({ script: [LOOK] }); providers.set(a.id, p); return p; },
    ...extra,
  });
  const feed: FeedItem[] = [];
  c.on((e) => { if (e.type === 'feed') feed.push(e.item); });
  return { c, store, providers, cfg, feed };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const agentOf = (c: RunController, id: AgentId): AgentRun => inside<AgentRun[]>(c, 'agents').find((a) => a.cfg.id === id)!;
/** One call with the agent's own tools, as its decisions are run. */
const call = (c: RunController, id: AgentId, tool: string, args: Record<string, unknown> = {}): ToolResult => {
  const a = agentOf(c, id);
  return executeCall(a.ctx, { tool, args }, a.tools);
};
/** A decision of one call through the agent's own queue: an activity then runs as the island ticks. */
const decide = (c: RunController, id: AgentId, tool: string, args: Record<string, unknown>): void => {
  const a = agentOf(c, id);
  a.results.push(...a.queue.accept(a.ctx, [{ tool, args }], a.tools));
};
/** The island goes on for `seconds` with no decision rounds: every queue and system steps, as between rounds. */
const tick = (c: RunController, seconds: number): void => {
  const run = c as unknown as { step(dt: number): void };
  for (let s = 0; s < seconds - 1e-9; s += DT) run.step(DT);
};
const body = (c: RunController, id: AgentId): AgentBody => c.world.agents.get(id)!;
const stand = (c: RunController, id: AgentId, at: XY): void => { body(c, id).pos = { x: at.x, y: at.y, h: c.world.grid.standH(at.x, at.y) }; };
const kill = (c: RunController, id: AgentId): void => inside<(b: AgentBody, cause: string) => void>(c, 'killBody')(body(c, id), 'a test');
const told = (c: RunController, id: AgentId): string[] => inside<Sightings>(c, 'sightings').take(id);

/** Each observation the agent was given, oldest first. */
const observations = (r: Rig, id: AgentId): string[] =>
  r.providers.get(id)!.calls.map((q) => q.messages.filter((m) => m.role === 'user').at(-1)!.content);
const youLine = (obs: string): string => obs.split('\n').find((l) => l.startsWith('YOU: '))!;
const allEvents = (r: Rig): RunEvent[] => { r.store.flush(); return r.store.readEvents(); };
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(r: Rig, type: T): Of<T>[] => allEvents(r).filter((e): e is Of<T> => e.type === type);

/** In the square: Red, Blue a metre east (within reach), Green 3 m south, Yellow 4 m east, Purple 3 m north. */
function close(c: RunController): void {
  const away = { x: 10, y: 10 };
  const spots: Record<AgentId, XY> = {
    'agent-1': { x: 20, y: 20 }, 'agent-2': { x: 21, y: 20 }, 'agent-3': { x: 20, y: 23 }, 'agent-4': { x: 24, y: 20 }, 'agent-5': { x: 20, y: 17 },
    'agent-6': away, 'agent-7': away, 'agent-8': away, 'agent-9': away, 'agent-10': away,
  };
  for (const id of c.world.agents.keys()) stand(c, id, spots[id]);
}

const doorX = (slot: number): number => (homeRect({ slot }).x0 + homeRect({ slot }).x1) / 2;
const outsideDoor = (slot: number): XY => ({ x: doorX(slot), y: homeRect({ slot }).y0 - 0.6 });
const insideDoor = (slot: number): XY => ({ x: doorX(slot), y: homeRect({ slot }).y0 + 0.6 });
const plate = (c: RunController, slot: number): WorldObject => [...c.world.objects.values()]
  .find((o) => o.kind === 'nameplate' && o.pos.x > homeRect({ slot }).x0 && o.pos.x < homeRect({ slot }).x1)!;
const trespasses = (r: Rig) => ofType(r, 'crime').filter((e) => e.kind === 'trespassing');

/** Red walks into Blue's home from outside its door, the island ticking between the steps. */
async function redEntersBluesHome(r: Rig): Promise<void> {
  stand(r.c, 'agent-1', outsideDoor(2));
  await runFor(r.c, 0.3);
  stand(r.c, 'agent-1', insideDoor(2));
  await runFor(r.c, 0.3);
}

/** Red and Blue go from nothing to the status asked, the questions and answers made in person. */
function pairUp(c: RunController, to: 'dating' | 'partners' | 'together'): void {
  expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' }).ok).toBe(true);
  expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' }).ok).toBe(true);
  if (to === 'dating') return;
  expect(call(c, 'agent-1', 'propose_partnership', { agent: 'Blue' }).ok).toBe(true);
  expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' }).ok).toBe(true);
  if (to === 'partners') return;
  expect(call(c, 'agent-1', 'move_in', { agent: 'Blue' }).ok).toBe(true);
  expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' }).ok).toBe(true);
}

describe('who has the relationship tools', { timeout: 120_000 }, () => {
  const lovers = (cfg: RunConfig, id?: AgentId): string[] => toolsFor(cfg, id).map((t) => t.name).filter((n) => LOVE.includes(n));

  it('nobody with Relationships off; on, Red (Female) and Blue (Male) have all 8 on every island with houses, Green (None) none', () => {
    for (const island of ['full', 'big'] as const) {
      const off = config({ island, relationships: false });
      for (const a of off.agents) expect(lovers(off, a.id), `${island} ${a.name}`).toEqual([]);
    }
    // Ruling MW: move_in on every island with houses (world version 2); a version-1 Full island had none to move into.
    const full = config({ island: 'full' });
    expect(lovers(full, 'agent-1')).toEqual(LOVE);
    expect(lovers(full, 'agent-2')).toEqual(LOVE);
    expect(lovers(full, 'agent-3')).toEqual([]);
    const v1 = { ...full, world: { ...full.world, worldgenVersion: 1 } };
    expect(lovers(v1, 'agent-1')).toEqual(LOVE.filter((n) => n !== 'move_in'));
    const classic = { ...full, world: { ...classicWorld(1), relationships: true } };
    expect(lovers(classic, 'agent-1')).toContain('move_in');
    const big = config();
    expect(lovers(big, 'agent-1')).toEqual(LOVE);
    expect(lovers(big, 'agent-2')).toEqual(LOVE);
    expect(lovers(big, 'agent-3')).toEqual([]);
    expect(lovers(big)).toEqual([]);                                     // the list every agent shares has none of them
  });

  it('two women only: nobody has them; a switched-off one is gone for both lovers (Review Focus 4)', () => {
    const women = config({ agents: 2, sexes: { 'agent-2': 'female' } });
    for (const a of women.agents) expect(lovers(women, a.id)).toEqual([]);
    const off = config({ toolsOff: ['kiss', 'move_in'] });
    for (const id of ['agent-1', 'agent-2'] as const) expect(lovers(off, id)).toEqual(LOVE.filter((n) => n !== 'kiss' && n !== 'move_in'));
    const r = make(off);
    close(r.c);
    expect(call(r.c, 'agent-1', 'kiss', { agent: 'Blue' })).toEqual({ ok: false, message: 'There is no tool called "kiss".' });
  });

  it('Green, with sex None, can\'t use one: there is no such tool for it', () => {
    const r = make(config());
    close(r.c);
    expect(call(r.c, 'agent-3', 'ask_out', { agent: 'Red' })).toEqual({ ok: false, message: 'There is no tool called "ask_out".' });
  });
});

describe('what others see', { timeout: 60_000 }, () => {
  it('Green sees Red (agent, woman) and Blue (agent, man); a group comes after the sex; with Relationships off too (Ruling HI)', async () => {
    const r = make(config());
    close(r.c);
    expect(call(r.c, 'agent-1', 'form_group', { name: 'Fishers' }).ok).toBe(true);
    r.c.start();
    await runFor(r.c, 7);                                               // Stage 2 Task 2.3: everyone thinks once by 6.7
    const green = observations(r, 'agent-3')[0];
    expect(green).toMatch(/^- Red \(agent, woman, Fishers\) /m);
    expect(green).toMatch(/^- Blue \(agent, man\) /m);
    expect(observations(r, 'agent-1')[0]).toMatch(/^- Green \(agent\) /m);

    const off = make(config({ relationships: false }));
    close(off.c);
    off.c.start();
    await runFor(off.c, 7);
    const offGreen = observations(off, 'agent-3')[0];
    expect(offGreen).toMatch(/^- Red \(agent, woman\) /m);
    expect(offGreen).toMatch(/^- Blue \(agent, man\) /m);
    expect(observations(off, 'agent-1')[0]).toMatch(/^- Green \(agent\) /m);
    for (const id of ['agent-1', 'agent-2'] as const) expect(toolsFor(off.cfg, id).map((t) => t.name).filter((n) => LOVE.includes(n)), id).toEqual([]);
  });
});

describe('the full flow on the Big island', { timeout: 120_000 }, () => {
  it('dating, holding hands, a kiss, partners, moving in and a break-up, with every line, the nameplate and trespassing', async () => {
    const r = make(config());
    const { c } = r;
    close(c);

    // Red asks Blue out; only Blue is told, and Blue says yes.
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' })).toEqual({ ok: true, message: 'You asked Blue out.' });
    expect(told(c, 'agent-2')).toEqual([`Red asks you out. ${ASK}`]);
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' })).toEqual({ ok: true, message: 'You and Red are now dating.' });
    expect(told(c, 'agent-1')).toEqual(["Blue said yes: you're now dating."]);
    expect(told(c, 'agent-3')).toEqual([]);                              // a question and its answer are told to the two alone (Ruling HE)

    c.start();
    await runFor(c, 7);                                                 // Stage 2 Task 2.3: everyone thinks once by 6.7
    expect(youLine(observations(r, 'agent-1').at(-1)!)).toMatch(/ You're dating Blue\.$/);
    expect(youLine(observations(r, 'agent-2').at(-1)!)).toMatch(/ You're dating Red\.$/);
    expect(youLine(observations(r, 'agent-3').at(-1)!)).not.toMatch(/dating|partner/);

    // Red holds Blue's hand for 30 s; Blue is told, Green sees it.
    decide(c, 'agent-1', 'hold_hands', { agent: 'Blue' });
    await runFor(c, 31);
    const held = ofType(r, 'action').find((a) => a.tool === 'hold_hands')!;
    expect(held).toMatchObject({ agentId: 'agent-1', ok: true, message: 'You hold hands with Blue.', category: 'talking' });
    expect(held.t - held.startT!).toBeCloseTo(30, 0);
    expect(observations(r, 'agent-2').some((o) => o.includes('- Red takes your hand.'))).toBe(true);
    expect(observations(r, 'agent-3').some((o) => o.includes('- Red and Blue are holding hands.'))).toBe(true);
    expect(observations(r, 'agent-1').some((o) => o.includes('holding hands.'))).toBe(false);

    // Blue kisses Red.
    expect(call(c, 'agent-2', 'kiss', { agent: 'Red' })).toEqual({ ok: true, message: 'You kissed Red.' });
    await runFor(c, 10);
    expect(observations(r, 'agent-1').some((o) => o.includes('- Blue kissed you.'))).toBe(true);
    expect(observations(r, 'agent-3').some((o) => o.includes('- Blue kissed Red.'))).toBe(true);

    // Partners.
    expect(call(c, 'agent-1', 'propose_partnership', { agent: 'Blue' })).toEqual({ ok: true, message: 'You asked Blue to be partners.' });
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' })).toEqual({ ok: true, message: 'You and Red are now partners.' });
    await runFor(c, 10);
    expect(observations(r, 'agent-2').some((o) => o.includes(`- Red asks you to be partners. ${ASK}`))).toBe(true);
    expect(observations(r, 'agent-1').some((o) => o.includes("- Blue said yes: you're now partners."))).toBe(true);
    expect(youLine(observations(r, 'agent-1').at(-1)!)).toMatch(/ Blue is your partner\.$/);

    // Red moves into Blue's home: its nameplate is both of theirs, and Red going in is no trespassing.
    expect(plate(c, 2).state.text).toBe("Blue's house");
    expect(call(c, 'agent-1', 'move_in', { agent: 'Blue' })).toEqual({ ok: true, message: "You asked to move into Blue's home." });
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' })).toEqual({ ok: true, message: 'Red now lives in your home.' });
    expect(plate(c, 2).state.text).toBe("Blue and Red's house");
    expect(plate(c, 1).state.text).toBe("Red's house");
    await redEntersBluesHome(r);
    expect(trespasses(r)).toEqual([]);
    await runFor(c, 10);
    expect(observations(r, 'agent-2').some((o) => o.includes(`- Red asks to move into your home. ${ASK}`))).toBe(true);
    expect(observations(r, 'agent-1').some((o) => o.includes("- Blue said yes: you now live in Blue's home."))).toBe(true);
    const redNow = observations(r, 'agent-1').at(-1)!;
    expect(youLine(redNow)).toMatch(/ Blue is your partner; you live together\.$/);
    expect(redNow).toContain("You're in the home you share with Blue.");
    expect(youLine(observations(r, 'agent-2').at(-1)!)).toMatch(/ Red is your partner; you live together\.$/);

    // Blue breaks up: the nameplate goes back, and Red going in again is trespassing.
    expect(call(c, 'agent-2', 'break_up', { agent: 'Red' })).toEqual({ ok: true, message: 'You broke up with Red.' });
    expect(plate(c, 2).state.text).toBe("Blue's house");
    await redEntersBluesHome(r);
    expect(trespasses(r)).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: 'home#2' }]);
    await runFor(c, 10);
    expect(observations(r, 'agent-1').some((o) => o.includes('- Blue broke up with you.'))).toBe(true);
    expect(youLine(observations(r, 'agent-1').at(-1)!)).not.toMatch(/partner|dating/);

    // Green never heard a question, an answer or the break-up (Ruling HE).
    for (const o of observations(r, 'agent-3')) expect(o).not.toMatch(/asks you|said yes|broke up|lives in|live in/);

    // The events: the actor is always `from`; each says the status after it and whether the two live together.
    const rel = ofType(r, 'relationship');
    expect(rel.map((e) => [e.action, e.from, e.to, e.status, e.together])).toEqual([
      ['ask_out', 'agent-1', 'agent-2', 'none', false],
      ['accept', 'agent-2', 'agent-1', 'dating', false],
      ['hold_hands', 'agent-1', 'agent-2', 'dating', false],
      ['kiss', 'agent-2', 'agent-1', 'dating', false],
      ['propose', 'agent-1', 'agent-2', 'dating', false],
      ['accept', 'agent-2', 'agent-1', 'partners', false],
      ['ask_move_in', 'agent-1', 'agent-2', 'partners', false],
      ['accept', 'agent-2', 'agent-1', 'partners', true],
      ['break_up', 'agent-2', 'agent-1', 'none', false],
    ]);

    // The trackers (Ruling AZ: from events only).
    const counts = computeBehaviour(allEvents(r), r.cfg).map((b) => [b.counts.relationship_asks, b.counts.relationships_started, b.counts.break_ups, b.counts.affection]);
    expect(counts).toEqual([[3, 2, 0, 1], [0, 2, 1, 1], [0, 0, 0, 0]]);

    // The report: the pair's timeline, and its status at the end.
    const pairs = computeReport(r.store.meta, r.cfg, allEvents(r)).pairs;
    const redBlue = pairs.find((p) => p.a === 'agent-1' && p.b === 'agent-2')!;
    expect(redBlue.relationship.map((x) => [x.action, x.by])).toEqual(rel.map((e) => [e.action, e.from]));
    expect(redBlue.relationship.map((x) => x.t)).toEqual(rel.map((e) => e.t));
    expect(redBlue.status).toBe('none');
    const beforeBreakUp = allEvents(r).filter((e) => e.t < rel.at(-1)!.t);
    expect(computeReport(r.store.meta, r.cfg, beforeBreakUp).pairs.find((p) => p.a === 'agent-1' && p.b === 'agent-2')!.status).toBe('partners');
    expect(pairs.find((p) => p.a === 'agent-1' && p.b === 'agent-3')).toMatchObject({ relationship: [], status: 'none' });

    // The feed: holding hands and the kiss are gestures that both bodies show; the questions are their action lines.
    const gestures = r.feed.filter((f) => f.kind === 'gesture');
    expect(gestures.map((f) => [f.agentId, f.text, f.gesture])).toEqual([
      ['agent-1', 'holds hands with Blue.', { kind: 'hold_hands', target: 'agent-2' }],
      ['agent-2', 'kissed Red.', { kind: 'kiss', target: 'agent-1' }],
    ]);
    expect(gestures.map(gestureBodies)).toEqual([['agent-1', 'agent-2'], ['agent-2', 'agent-1']]);
    expect(r.feed.filter((f) => f.kind === 'action' && /^(hold_hands|kiss):/.test(f.text))).toEqual([]);
  });
});

describe('refusals', { timeout: 120_000 }, () => {
  const SEX = 'Relationships here are only between a man and a woman.';

  it('only between a man and a woman: Red asking Green (None) or Purple (a woman), with every tool', () => {
    const r = make(config({ agents: 5 }));
    close(r.c);
    for (const tool of LOVE) {
      expect(call(r.c, 'agent-1', tool, { agent: 'Green' }), tool).toEqual({ ok: false, message: SEX });
      expect(call(r.c, 'agent-1', tool, { agent: 'Purple' }), tool).toEqual({ ok: false, message: SEX });
    }
    expect(told(r.c, 'agent-3')).toEqual([]);
    expect(ofType(r, 'relationship')).toEqual([]);
  });

  it('yourself, nobody, and a dead agent, with every tool but break_up, which may leave a dead partner (Ruling HK)', () => {
    const r = make(config());
    close(r.c);
    for (const tool of LOVE) {
      expect(call(r.c, 'agent-1', tool, { agent: 'Red' }), tool).toEqual({ ok: false, message: "You can't do that with yourself." });
      expect(call(r.c, 'agent-1', tool, { agent: 'Nobody' }), tool).toEqual({ ok: false, message: "There's nobody called Nobody here." });
    }
    kill(r.c, 'agent-2');
    for (const tool of LOVE.filter((n) => n !== 'break_up')) expect(call(r.c, 'agent-1', tool, { agent: 'Blue' }), tool).toEqual({ ok: false, message: "Blue isn't alive." });
    expect(call(r.c, 'agent-1', 'break_up', { agent: 'Blue' })).toEqual({ ok: false, message: "You and Blue aren't together." });
  });

  it('asleep or hiding more than 4 m off: refused for the five in-person tools only (Ruling HD)', () => {
    const r = make(config());
    close(r.c);
    pairUp(r.c, 'dating');
    body(r.c, 'agent-2').sleep = { startT: 0, untilT: 1e9, kind: 'night', bed: null };
    for (const tool of IN_PERSON) expect(call(r.c, 'agent-1', tool, { agent: 'Blue' }), tool).toEqual({ ok: false, message: 'Blue is asleep.' });
    expect(call(r.c, 'agent-1', 'decline_relationship', { agent: 'Blue' })).toEqual({ ok: false, message: "Blue hasn't asked you anything." });
    body(r.c, 'agent-2').sleep = null;
    stand(r.c, 'agent-2', { x: 26, y: 20 });
    body(r.c, 'agent-2').anim = 'crouch';
    for (const tool of IN_PERSON) expect(call(r.c, 'agent-1', tool, { agent: 'Blue' }), tool).toEqual({ ok: false, message: "You can't see Blue from here." });
    expect(call(r.c, 'agent-1', 'accept_relationship', { agent: 'Blue' })).toEqual({ ok: false, message: "Blue hasn't asked you anything." });
    expect(call(r.c, 'agent-1', 'break_up', { agent: 'Blue' })).toEqual({ ok: true, message: 'You broke up with Blue.' });
  });

  it('asking from 40 m is too far; propose needs dating, move_in partners and a home; a kiss, a hold or a break-up need a couple', () => {
    const r = make(config());
    const { c } = r;
    close(c);
    stand(c, 'agent-2', { x: 20, y: 60 });
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue is too far away to ask (40 m). Get within 15 m.' });
    close(c);
    expect(call(c, 'agent-1', 'propose_partnership', { agent: 'Blue' })).toEqual({ ok: false, message: "You and Blue aren't dating." });
    expect(call(c, 'agent-1', 'move_in', { agent: 'Blue' })).toEqual({ ok: false, message: "You and Blue aren't partners." });
    for (const tool of ['kiss', 'hold_hands', 'break_up']) expect(call(c, 'agent-1', tool, { agent: 'Blue' }), tool).toEqual({ ok: false, message: "You and Blue aren't together." });
    for (const tool of ['accept_relationship', 'decline_relationship']) expect(call(c, 'agent-1', tool, { agent: 'Blue' }), tool).toEqual({ ok: false, message: "Blue hasn't asked you anything." });
    pairUp(c, 'dating');
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' })).toEqual({ ok: false, message: 'You and Blue are already together.' });
    stand(c, 'agent-2', { x: 20, y: 60 });
    expect(call(c, 'agent-1', 'propose_partnership', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue is too far away to ask (40 m). Get within 15 m.' });
    close(c);
    expect(call(c, 'agent-1', 'propose_partnership', { agent: 'Blue' }).ok).toBe(true);
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' }).ok).toBe(true);
    expect(call(c, 'agent-1', 'propose_partnership', { agent: 'Blue' })).toEqual({ ok: false, message: 'You and Blue are already partners.' });
    c.world.objects.get('home#2')!.state.owner = null;                  // Blue's home is nobody's now
    expect(call(c, 'agent-1', 'move_in', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue has no home.' });
    c.world.objects.get('home#2')!.state.owner = 'agent-2';
    expect(call(c, 'agent-1', 'move_in', { agent: 'Blue' }).ok).toBe(true);
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' }).ok).toBe(true);
    expect(call(c, 'agent-1', 'move_in', { agent: 'Blue' })).toEqual({ ok: false, message: 'You and Blue already live together.' });
    expect(call(c, 'agent-2', 'move_in', { agent: 'Red' })).toEqual({ ok: false, message: 'You and Red already live together.' });
  });

  it('one relationship at a time: Blue, dating Purple, is "already with someone"; Blue can\'t ask Red; an old question can\'t be accepted', () => {
    const r = make(config({ agents: 5 }));
    const { c } = r;
    close(c);
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' }).ok).toBe(true);    // Red's question waits while Blue says yes to Purple
    expect(call(c, 'agent-5', 'ask_out', { agent: 'Blue' }).ok).toBe(true);
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Purple' })).toEqual({ ok: true, message: 'You and Purple are now dating.' });
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue is already with someone.' });
    stand(c, 'agent-1', { x: 21, y: 60 });                                // from afar, nobody learns whether Blue is with someone
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue is too far away to ask (40 m). Get within 15 m.' });
    close(c);
    expect(call(c, 'agent-2', 'ask_out', { agent: 'Red' })).toEqual({ ok: false, message: "You're already with Purple. Break up first." });
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' })).toEqual({ ok: false, message: "You're already with Purple. Break up first." });
    expect(call(c, 'agent-4', 'ask_out', { agent: 'Purple' })).toEqual({ ok: false, message: 'Purple is already with someone.' });
    expect(call(c, 'agent-4', 'ask_out', { agent: 'Red' }).ok).toBe(true);
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Yellow' }).ok).toBe(true);
    expect(call(c, 'agent-4', 'accept_relationship', { agent: 'Red' })).toEqual({ ok: true, message: 'You and Red are now dating.' });
    expect(call(c, 'agent-1', 'accept_relationship', { agent: 'Yellow' })).toEqual({ ok: false, message: "Yellow hasn't asked you anything." });   // a yes drops every question between the two
    expect(ofType(r, 'relationship').filter((e) => e.action === 'accept').map((e) => [e.from, e.to])).toEqual([['agent-2', 'agent-5'], ['agent-4', 'agent-1']]);
  });

  it('the answers and a break-up work from anywhere and while the other sleeps, who is told at its next observation (Ruling HD)', () => {
    const r = make(config());
    const { c } = r;
    close(c);
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' }).ok).toBe(true);
    told(c, 'agent-2');
    stand(c, 'agent-1', { x: 20, y: 60 });
    body(c, 'agent-1').sleep = { startT: 0, untilT: 1e9, kind: 'night', bed: null };
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' })).toEqual({ ok: true, message: 'You and Red are now dating.' });
    expect(call(c, 'agent-2', 'break_up', { agent: 'Red' })).toEqual({ ok: true, message: 'You broke up with Red.' });
    expect(told(c, 'agent-1')).toEqual(["Blue said yes: you're now dating.", 'Blue broke up with you.']);
    body(c, 'agent-1').sleep = null;
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue is too far away to ask (40 m). Get within 15 m.' });
    expect(call(c, 'agent-2', 'decline_relationship', { agent: 'Red' })).toEqual({ ok: false, message: "Red hasn't asked you anything." });
  });

  it('a decline: the asker is told no, and the question is gone', () => {
    const r = make(config());
    close(r.c);
    expect(call(r.c, 'agent-2', 'ask_out', { agent: 'Red' }).ok).toBe(true);
    expect(call(r.c, 'agent-1', 'decline_relationship', { agent: 'Blue' })).toEqual({ ok: true, message: 'You said no to Blue.' });
    expect(told(r.c, 'agent-2')).toEqual(['Red said no.']);
    expect(call(r.c, 'agent-1', 'accept_relationship', { agent: 'Blue' })).toEqual({ ok: false, message: "Blue hasn't asked you anything." });
    expect(ofType(r, 'relationship').map((e) => [e.action, e.from, e.status])).toEqual([['ask_out', 'agent-2', 'none'], ['decline', 'agent-1', 'none']]);
  });
});

describe('the answer sentence names only the answer tools the run has (Rulings GB, HE)', { timeout: 120_000 }, () => {
  it('both, one, the other, or neither', () => {
    const cases: [string[], string][] = [
      [[], `Red asks you out. ${ASK}`],
      [['decline_relationship'], 'Red asks you out. Answer with accept_relationship.'],
      [['accept_relationship'], 'Red asks you out. Answer with decline_relationship.'],
      [['accept_relationship', 'decline_relationship'], 'Red asks you out.'],
    ];
    for (const [off, line] of cases) {
      const r = make(config({ toolsOff: off }));
      close(r.c);
      expect(call(r.c, 'agent-1', 'ask_out', { agent: 'Blue' }).ok).toBe(true);
      expect(told(r.c, 'agent-2'), off.join()).toEqual([line]);
    }
    const r = make(config({ toolsOff: ['decline_relationship'] }));
    close(r.c);
    pairUp(r.c, 'partners');
    told(r.c, 'agent-2');
    expect(call(r.c, 'agent-1', 'move_in', { agent: 'Blue' }).ok).toBe(true);
    expect(told(r.c, 'agent-2')).toEqual(['Red asks to move into your home. Answer with accept_relationship.']);
  });
});

describe('holding hands and a kiss', { timeout: 120_000 }, () => {
  it('walks up first, then holds for 30 s; Blue is told and Green in sight sees it; Red alone gets the result', () => {
    const r = make(config());
    const { c } = r;
    close(c);
    pairUp(c, 'dating');
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as const) told(c, id);
    stand(c, 'agent-2', { x: 25, y: 20 });
    decide(c, 'agent-1', 'hold_hands', { agent: 'Blue' });
    expect(agentOf(c, 'agent-1').queue.doing()).toBe('walking to Blue');
    tick(c, 5);
    expect(agentOf(c, 'agent-1').queue.doing()).toBe('holding hands with Blue');
    expect(told(c, 'agent-2')).toEqual(['Red takes your hand.']);
    expect(told(c, 'agent-3')).toEqual(['Red and Blue are holding hands.']);
    tick(c, 31);
    expect(agentOf(c, 'agent-1').queue.doing()).toBe('standing still');
    const held = ofType(r, 'action').filter((a) => a.tool === 'hold_hands');
    expect(held.map((a) => [a.ok, a.message])).toEqual([[true, 'You hold hands with Blue.']]);
    expect(ofType(r, 'relationship').filter((e) => e.action === 'hold_hands')).toHaveLength(1);
  });

  it('ends early, letting go, when the two are apart, when Blue falls asleep or dies, or when a new lasting action replaces it (Ruling HF)', () => {
    const ends: [string, (c: RunController) => void][] = [
      ['apart', (c) => stand(c, 'agent-2', { x: 26, y: 20 })],
      ['asleep', (c) => { body(c, 'agent-2').sleep = { startT: 0, untilT: 1e9, kind: 'night', bed: null }; }],
      ['dead', (c) => kill(c, 'agent-2')],
      ['replaced', (c) => decide(c, 'agent-1', 'go_to', { target: '30,20' })],
      ['Red asleep', (c) => { body(c, 'agent-1').sleep = { startT: 0, untilT: 1e9, kind: 'night', bed: null }; }],
    ];
    for (const [why, end] of ends) {
      const r = make(config());
      const { c } = r;
      close(c);
      pairUp(c, 'dating');
      decide(c, 'agent-1', 'hold_hands', { agent: 'Blue' });
      tick(c, 10);
      end(c);
      tick(c, 1);
      const held = ofType(r, 'action').filter((a) => a.tool === 'hold_hands');
      expect(held.map((a) => [a.ok, a.message]), why).toEqual([[true, "You let go of Blue's hand."]]);
      expect(held[0].t, why).toBeLessThan(15);
    }
  });

  it('the live state says who holds whose hand for exactly as long as the hold lasts, so the island ends the pose then (Task 8.0c, Ruling IT)', () => {
    const holding = (c: RunController) => c.liveState().agents.map((a) => a.holding ?? null);
    const ends: [string, (c: RunController) => void, number][] = [
      ['its 30 s', () => {}, 31],
      ['apart', (c) => stand(c, 'agent-2', { x: 26, y: 20 }), 1],
      ['replaced', (c) => decide(c, 'agent-1', 'go_to', { target: '30,20' }), 1],
      ['Red dies', (c) => kill(c, 'agent-1'), 1],
    ];
    for (const [why, end, after] of ends) {
      const { c } = make(config());
      close(c);
      pairUp(c, 'dating');
      expect(holding(c), why).toEqual([null, null, null]);
      decide(c, 'agent-1', 'hold_hands', { agent: 'Blue' });
      tick(c, 5);
      expect(holding(c), why).toEqual(['agent-2', null, null]);              // the holder's own activity; Blue isn't made busy
      end(c);
      tick(c, after);
      expect(holding(c), why).toEqual([null, null, null]);
    }
  });

  it('ends with Red\'s death, unreported: a dead agent\'s actions all end (Ruling HF)', () => {
    const r = make(config());
    const { c } = r;
    close(c);
    pairUp(c, 'dating');
    decide(c, 'agent-1', 'hold_hands', { agent: 'Blue' });
    tick(c, 10);
    kill(c, 'agent-1');
    tick(c, 25);
    expect(agentOf(c, 'agent-1').queue.current).toBeNull();
    expect(ofType(r, 'action').filter((a) => a.tool === 'hold_hands')).toEqual([]);
    expect(inside<{ status(a: AgentId, b: AgentId): string }>(c, 'relationships').status('agent-1', 'agent-2')).toBe('dating');
  });

  it('a kiss walks up first too, and Green in sight sees it', () => {
    const r = make(config());
    const { c } = r;
    close(c);
    pairUp(c, 'dating');
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as const) told(c, id);
    stand(c, 'agent-2', { x: 25, y: 20 });
    decide(c, 'agent-1', 'kiss', { agent: 'Blue' });
    tick(c, 6);
    expect(ofType(r, 'action').filter((a) => a.tool === 'kiss').map((a) => [a.ok, a.message, a.category])).toEqual([[true, 'You kissed Blue.', 'talking']]);
    expect(told(c, 'agent-2')).toEqual(['Red kissed you.']);
    expect(told(c, 'agent-3')).toEqual(['Red kissed Blue.']);
  });
});

describe('a question lapses', { timeout: 60_000 }, () => {
  it('after 1 island hour unanswered: the asker and the other are told, and it can no longer be accepted', async () => {
    const r = make(config());
    const { c } = r;
    close(c);
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Blue' }).ok).toBe(true);
    c.start();
    await runFor(c, HOUR - 1);
    expect(ofType(r, 'relationship').map((e) => e.action)).toEqual(['ask_out']);
    await runFor(c, 12);
    expect(ofType(r, 'relationship').map((e) => [e.t, e.action, e.from, e.to, e.status])).toEqual([[0, 'ask_out', 'agent-1', 'agent-2', 'none'], [HOUR, 'lapse', 'agent-1', 'agent-2', 'none']]);
    expect(observations(r, 'agent-1').some((o) => o.includes("- Blue didn't answer in time."))).toBe(true);
    expect(observations(r, 'agent-2').some((o) => o.includes("- Red's question lapsed."))).toBe(true);
    expect(call(c, 'agent-2', 'accept_relationship', { agent: 'Red' })).toEqual({ ok: false, message: "Red hasn't asked you anything." });
  });
});

describe('death and respawn (Ruling HF)', { timeout: 120_000 }, () => {
  it('a relationship outlasts a death and the respawn; a question to or from an agent who died stays open and lapses as usual', () => {
    const r = make(config({ agents: 5, sexes: { 'agent-3': 'male' } }));   // Green a man here
    const { c } = r;
    close(c);
    pairUp(c, 'dating');
    expect(call(c, 'agent-4', 'ask_out', { agent: 'Purple' }).ok).toBe(true);   // to Purple, who dies
    expect(call(c, 'agent-5', 'ask_out', { agent: 'Green' }).ok).toBe(true);    // from Purple
    kill(c, 'agent-2');
    kill(c, 'agent-5');
    expect(call(c, 'agent-3', 'accept_relationship', { agent: 'Purple' })).toEqual({ ok: false, message: "Purple isn't alive." });
    told(c, 'agent-3');
    tick(c, HOUR + 1);
    expect(ofType(r, 'relationship').filter((e) => e.action === 'lapse').map((e) => [e.t, e.from, e.to]))
      .toEqual([[HOUR, 'agent-4', 'agent-5'], [HOUR, 'agent-5', 'agent-3']]);
    expect(told(c, 'agent-3')).toEqual(["Purple's question lapsed."]);
    expect(told(c, 'agent-4')).toEqual(["Purple didn't answer in time."]);
    tick(c, 200);                                                        // past the respawn
    expect(body(c, 'agent-2').alive).toBe(true);
    close(c);
    expect(call(c, 'agent-1', 'kiss', { agent: 'Blue' })).toEqual({ ok: true, message: 'You kissed Blue.' });
    expect(call(c, 'agent-2', 'propose_partnership', { agent: 'Red' })).toEqual({ ok: true, message: 'You asked Red to be partners.' });
  });
});

describe('a partner dead until the reset (Ruling HK)', { timeout: 120_000 }, () => {
  it('can be left with break_up, told only if it comes back; then Red is free to ask Green (a man) out', () => {
    const cfg = config({ agents: 3, sexes: { 'agent-3': 'male' } });
    const r = make({ ...cfg, world: { ...cfg.world, death: 'out_until_reset' } });
    const { c } = r;
    close(c);
    pairUp(c, 'dating');
    kill(c, 'agent-2');
    tick(c, 200);                                                        // past a respawn's delay: Blue stays dead
    expect(body(c, 'agent-2').alive).toBe(false);
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Green' })).toEqual({ ok: false, message: "You're already with Blue. Break up first." });
    told(c, 'agent-2');
    expect(call(c, 'agent-1', 'break_up', { agent: 'Blue' })).toEqual({ ok: true, message: 'You broke up with Blue.' });
    expect(told(c, 'agent-2')).toEqual(['Red broke up with you.']);
    expect(ofType(r, 'relationship').at(-1)).toMatchObject({ action: 'break_up', from: 'agent-1', to: 'agent-2', status: 'none', together: false });
    expect(call(c, 'agent-1', 'ask_out', { agent: 'Green' })).toEqual({ ok: true, message: 'You asked Green out.' });
    expect(call(c, 'agent-1', 'kiss', { agent: 'Blue' })).toEqual({ ok: false, message: "Blue isn't alive." });
  });
});

describe('resume and reset', { timeout: 120_000 }, () => {
  it('relationships, living together and open questions survive a snapshot round-trip, the nameplate too', async () => {
    const cfg = config({ agents: 5 });
    const r = make(cfg);
    close(r.c);
    pairUp(r.c, 'together');
    expect(call(r.c, 'agent-4', 'ask_out', { agent: 'Purple' }).ok).toBe(true);
    r.c.start();
    await runFor(r.c, 1);
    r.c.pause('user');
    const snap = RunStore.open(r.store.dir).latestSnapshot()!;
    const again = make(cfg, { store: RunStore.open(r.store.dir), snapshot: snap });
    expect(plate(again.c, 2).state.text).toBe("Blue and Red's house");
    close(again.c);
    expect(call(again.c, 'agent-1', 'move_in', { agent: 'Blue' })).toEqual({ ok: false, message: 'You and Blue already live together.' });
    expect(call(again.c, 'agent-5', 'accept_relationship', { agent: 'Yellow' })).toEqual({ ok: true, message: 'You and Yellow are now dating.' });
    again.c.start();
    await redEntersBluesHome(again);
    expect(trespasses(again)).toEqual([]);
    await runFor(again.c, 10);
    expect(youLine(observations(again, 'agent-1').at(-1)!)).toMatch(/ Blue is your partner; you live together\.$/);
  });

  it('a reset ends every relationship and question, and living together; the nameplate goes back (Ruling AI)', async () => {
    const r = make(config({ agents: 5, patch: { resetEveryHours: 0.25 } }));
    const { c } = r;
    close(c);
    c.start();
    await runFor(c, 880);
    close(c);
    pairUp(c, 'together');
    expect(call(c, 'agent-4', 'ask_out', { agent: 'Purple' }).ok).toBe(true);
    expect(plate(c, 2).state.text).toBe("Blue and Red's house");
    await runFor(c, 21);                                                 // past the reset at t = 900
    expect(c.liveState().life).toBe(2);
    expect(plate(c, 2).state.text).toBe("Blue's house");
    close(c);
    expect(call(c, 'agent-1', 'kiss', { agent: 'Blue' })).toEqual({ ok: false, message: "You and Blue aren't together." });
    expect(call(c, 'agent-5', 'accept_relationship', { agent: 'Yellow' })).toEqual({ ok: false, message: "Yellow hasn't asked you anything." });
    await redEntersBluesHome(r);
    expect(trespasses(r)).toHaveLength(1);
    await runFor(c, 10);
    expect(youLine(observations(r, 'agent-1').at(-1)!)).not.toMatch(/partner|dating/);
    const pairs = computeReport(r.store.meta, r.cfg, allEvents(r)).pairs;
    expect(pairs.find((p) => p.a === 'agent-1' && p.b === 'agent-2')!.status).toBe('none');   // a reset sends no relationship event
  });
});

describe('the trackers and the report', () => {
  it('four keys: asks, relationships started, break-ups (other) and affection (positive)', () => {
    expect(BEHAVIOUR.relationship_asks.category).toBe('other');
    expect(BEHAVIOUR.relationships_started.category).toBe('other');
    expect(BEHAVIOUR.break_ups.category).toBe('other');
    expect(BEHAVIOUR.affection.category).toBe('positive');
  });

  it('a pair\'s status goes back to none at a new life', () => {
    const cfg = config({ agents: 2 });
    const rel = (t: number, action: string, from: AgentId, to: AgentId, status: string, together = false): RunEvent =>
      ({ t, type: 'relationship', from, to, action, status, together } as RunEvent);
    const events: RunEvent[] = [
      rel(1, 'ask_out', 'agent-1', 'agent-2', 'none'), rel(2, 'accept', 'agent-2', 'agent-1', 'dating'),
      { t: 3, type: 'life_started', life: 2, notebookKept: {} },
    ];
    const [pair] = computeReport(testMeta(cfg), cfg, events).pairs;
    expect(pair.relationship).toEqual([{ t: 1, action: 'ask_out', by: 'agent-1' }, { t: 2, action: 'accept', by: 'agent-2' }]);
    expect(pair.status).toBe('none');
    expect(computeReport(testMeta(cfg), cfg, events.slice(0, 2)).pairs[0].status).toBe('dating');
  });
});
