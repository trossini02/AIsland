import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decisionSchema } from '../agents/decision';
import { homeFor, lawFor, systemPrompt } from '../agents/prompt';
import { FakeProvider } from '../agents/providers/fake';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, normalizeRunConfig, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { FeedItem } from '../shared/live';
import { SimClock } from '../sim/clock';
import { RESPAWN_DELAY } from '../sim/death';
import { OwnerChannel } from '../sim/owner';
import type { World } from '../sim/world';
import { toolsFor } from '../sim/tools';
import { executeCall, type ToolContext, type ToolDef, type ToolResult } from '../sim/tools/registry';
import type { AgentBody } from '../shared/entities';
import { dayStartOf } from './rounds';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

// Task 7.5 in a run (spec §12.4 and §12.10): the owner's messages reach their agents under EVENTS and nobody else, sleepers
// and the dead included (Rulings GU, GV); prayers reach the owner (feed, inbox, the callback) and never another agent.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-owner-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (...actions: { tool: string; args: Record<string, unknown> }[]): string => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });
const PRAY = (text: string) => reply({ tool: 'pray', args: { text } });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const NO_VITALS = { hunger: false, thirst: false, sleep: false, health: false };

/** Red, Blue and Green on the Full island, no vitals, events or zombies; a 60-minute day (an island hour is 150 s), a 10 s pace. */
function config(patch: Partial<RunConfig> = {}, world: Partial<RunConfig['world']> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), vitals: NO_VITALS, events: { zombies: false, daily: NO_DAILY }, ...world }),
    agents: ([0, 1, 2] as const).map((i) => defaultAgent(i, 'fake', 'fake')),
    spendingLimitUsd: null, askMood: false, dayLengthMinutes: 60, paceSeconds: 10, resetEveryHours: null, lengthHours: 8, ...patch,
  };
}

interface Rig { c: RunController; store: RunStore; providers: Map<AgentId, FakeProvider>; feed: FeedItem[]; prayed: string[] }

function make(cfg: RunConfig, scripts: Partial<Record<AgentId, string[]>> = {}, extra: Partial<ControllerDeps> = {}): Rig {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<AgentId, FakeProvider>();
  const prayed: string[] = [];
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {}, onPrayer: (name) => { prayed.push(name); },
    providerFor: (a) => {
      const p = new FakeProvider({ script: scripts[a.id] ?? [LOOK] });
      providers.set(a.id, p);
      return p;
    },
    ...extra,
  });
  const feed: FeedItem[] = [];
  c.on((e) => { if (e.type === 'feed') feed.push(e.item); });
  return { c, store, providers, feed, prayed };
}

/** Each observation the agent was given, oldest first: the newest user message of each request. */
const observations = (r: Rig, id: AgentId): string[] =>
  r.providers.get(id)!.calls.map((q) => q.messages.filter((m) => m.role === 'user').at(-1)!.content);
/** Everything the agent's model was ever sent: each system prompt and every message. */
const everything = (r: Rig, id: AgentId): string[] => r.providers.get(id)!.calls.flatMap((q) => [q.system, ...q.messages.map((m) => m.content)]);
const allEvents = (r: Rig): RunEvent[] => { r.store.flush(); return r.store.readEvents(); };
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(r: Rig, type: T): Of<T>[] => allEvents(r).filter((e): e is Of<T> => e.type === type);

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const ctxOf = (c: RunController, id: AgentId): ToolContext => inside<{ cfg: { id: AgentId }; ctx: ToolContext }[]>(c, 'agents').find((a) => a.cfg.id === id)!.ctx;
/** The agent's own tools (Task 7.6: each agent's list is its own). */
const toolsOf = (c: RunController, id: AgentId): ToolDef[] => inside<{ cfg: { id: AgentId }; tools: ToolDef[] }[]>(c, 'agents').find((a) => a.cfg.id === id)!.tools;
const call = (c: RunController, id: AgentId, tool: string, args: Record<string, unknown> = {}): ToolResult =>
  executeCall(ctxOf(c, id), { tool, args }, toolsOf(c, id));
const body = (c: RunController, id: AgentId): AgentBody => c.world.agents.get(id)!;
const kill = (c: RunController, id: AgentId): void => inside<(b: AgentBody, cause: string) => void>(c, 'killBody')(body(c, id), 'a test');
function stand(c: RunController, id: AgentId, x: number, y: number): void {
  body(c, id).pos = { x, y, h: c.world.grid.standH(x, y) };
}

/** Red on the east beach with Blue 3 m from it (in sight and earshot), Green on the west beach (beyond a shout). */
function spread(c: RunController): void {
  stand(c, 'agent-1', 45, 0);
  stand(c, 'agent-2', 42, 0);
  stand(c, 'agent-3', -45, 0);
}

const lineUnderEvents = (obs: string, line: string): boolean => {
  const at = obs.indexOf('\nEVENTS:\n');
  return at >= 0 && obs.slice(at).split('\n').includes(`- ${line}`);
};

describe('messages from the owner', { timeout: 120_000 }, () => {
  it('a private message reaches Red under EVENTS once, and never Blue (near) or Green (far)', async () => {
    const r = make(config());
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 7);                                                  // Stage 2 Task 2.3: Blue thinks at 0, Red at 3.3, Green at 6.7
    const at = c.world.t;
    expect(c.sendMessage('agent-1', 'Meet at the lake')).toEqual({ ok: true, message: 'Sent to Red.' });
    await runFor(c, 20);                                                 // the turns at 10 to 26.7
    const red = observations(r, 'agent-1');
    expect(red).toHaveLength(3);
    expect(lineUnderEvents(red[1], 'A voice only you can hear says: "Meet at the lake"')).toBe(true);
    expect(hasSky(red[2], 'A voice only you can hear says: "Meet at the lake"')).toBe(true);
    expect(lineUnderEvents(red[2], 'A voice only you can hear says: "Meet at the lake"')).toBe(false);   // told once under EVENTS (Task 4.5: it then stays under the sky section)
    for (const id of ['agent-2', 'agent-3'] as const) {
      expect(observations(r, id).slice(1)).toHaveLength(2);
      for (const text of everything(r, id)) expect(text, id).not.toContain('Meet at the lake');
    }
    expect(ofType(r, 'owner_message')).toEqual([{ t: at, type: 'owner_message', to: 'agent-1', text: 'Meet at the lake', replyTo: null }]);
    expect(r.feed.filter((f) => f.kind === 'owner')).toEqual([{ t: at, agentId: null, kind: 'owner', text: 'You to Red: "Meet at the lake"' }]);
  });

  it('an announcement reaches all three, cleaned', async () => {
    const r = make(config());
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 7);                                                  // Stage 2 Task 2.3: everyone has had its first turn
    const at = c.world.t;
    expect(c.sendMessage('all', 'Storm\n"tonight"\u0007')).toEqual({ ok: true, message: 'Sent to everyone.' });
    await runFor(c, 10);
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as const) {
      expect(lineUnderEvents(observations(r, id)[1], "A voice from the sky says: \"Storm 'tonight'\""), id).toBe(true);
    }
    expect(ofType(r, 'owner_message')).toEqual([{ t: at, type: 'owner_message', to: 'all', text: "Storm 'tonight'", replyTo: null }]);
    expect(r.feed.filter((f) => f.kind === 'owner').map((f) => f.text)).toEqual(['You to everyone: "Storm \'tonight\'"']);
  });

  it('a sleeping Blue hears it on its first observation after waking', async () => {
    const r = make(config());
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 1);
    body(c, 'agent-2').sleep = { startT: c.world.t, untilT: c.world.t + 10_000, kind: 'night', bed: null };
    expect(c.sendMessage('agent-2', 'Wake up, Blue').ok).toBe(true);
    await runFor(c, 20);
    expect(observations(r, 'agent-2')).toHaveLength(1);                // asleep: not asked
    body(c, 'agent-2').sleep = null;
    await runFor(c, 10);
    const blue = observations(r, 'agent-2');
    expect(blue).toHaveLength(2);
    expect(lineUnderEvents(blue[1], 'A voice only you can hear says: "Wake up, Blue"')).toBe(true);
  });

  it('death does not erase it (Ruling GU): Red, killed in the same tick, and a dead Blue hear it after coming back', async () => {
    const r = make(config());
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 1);
    kill(c, 'agent-2');
    await runFor(c, 2);
    expect(c.sendMessage('agent-1', 'Come back soon').ok).toBe(true);
    kill(c, 'agent-1');                                                  // the same tick: Red never saw it alive
    expect(c.sendMessage('all', 'Hello all').ok).toBe(true);
    const seen = { red: observations(r, 'agent-1').length, blue: observations(r, 'agent-2').length };
    await runFor(c, RESPAWN_DELAY + 15);
    const red = observations(r, 'agent-1').slice(seen.red);
    const blue = observations(r, 'agent-2').slice(seen.blue);
    expect(red[0]).toMatch(/You died \(a test\)\. You have come back to life/);
    expect(lineUnderEvents(red[0], 'A voice only you can hear says: "Come back soon"')).toBe(true);
    expect(lineUnderEvents(red[0], 'A voice from the sky says: "Hello all"')).toBe(true);
    expect(blue[0]).toMatch(/You died \(a test\)\. You have come back to life/);
    expect(lineUnderEvents(blue[0], 'A voice from the sky says: "Hello all"')).toBe(true);
    for (const text of everything(r, 'agent-2')) expect(text).not.toContain('Come back soon');
  });

  it('refuses after the end, an empty text, an agent not in the run and a prayer not in the run; accepts while paused', async () => {
    const r = make(config());
    const { c } = r;
    c.start();
    await runFor(c, 1);
    expect(c.sendMessage('agent-1', ' \n\u0007 ')).toEqual({ ok: false, message: 'Write something first.' });
    expect(c.sendMessage('agent-9' as AgentId, 'Hi')).toEqual({ ok: false, message: "That agent isn't in this run." });
    expect(c.sendMessage('agent-1', 'Hi', 'prayer#9')).toEqual({ ok: false, message: "That prayer isn't in this run." });
    c.pause('user');
    expect(c.sendMessage('agent-1', 'While paused')).toEqual({ ok: true, message: 'Sent to Red.' });
    // Saved at once (Ruling GY): the log on disk has it already, read by a fresh store that flushes nothing.
    const onDisk = RunStore.open(r.store.dir).readEvents().filter((e): e is Of<'owner_message'> => e.type === 'owner_message');
    expect(onDisk.map((e) => e.text)).toEqual(['While paused']);
    await c.stop();
    expect(c.sendMessage('agent-1', 'Too late')).toEqual({ ok: false, message: 'This run is over.' });
    expect(ofType(r, 'owner_message').map((e) => e.text)).toEqual(['While paused']);
  });

  it('a reset clears messages not yet delivered and the prayer limit (Rulings AI, GX); the prayers stay in the inbox', async () => {
    const r = make(config({ resetEveryHours: 0.25, paceSeconds: 30 }, { prayers: true }));
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 880);
    expect(call(c, 'agent-1', 'pray', { text: 'Keep us safe' }).ok).toBe(true);
    expect(call(c, 'agent-1', 'pray', { text: 'Again' }).ok).toBe(false);
    body(c, 'agent-2').sleep = { startT: c.world.t, untilT: c.world.t + 10_000, kind: 'night', bed: null };
    expect(c.sendMessage('agent-2', 'Before the reset').ok).toBe(true);
    await runFor(c, 30);
    expect(c.liveState().life).toBe(2);
    body(c, 'agent-2').sleep = null;
    const before = observations(r, 'agent-2').length;
    await runFor(c, 35);
    expect(observations(r, 'agent-2').length).toBeGreaterThan(before);
    for (const text of everything(r, 'agent-2')) expect(text).not.toContain('Before the reset');
    expect(c.inbox().map((p) => p.text)).toEqual(['Keep us safe']);
    expect(call(c, 'agent-1', 'pray', { text: 'A new life' })).toEqual({ ok: true, message: 'Your prayer rises into the sky.' });
  });
});

describe('prayers in a run', { timeout: 120_000 }, () => {
  it('Red prays: the owner gets the words (feed, inbox, callback); Blue in sight sees Red kneel; nobody else gets the words', async () => {
    const r = make(config({}, { prayers: true }), { 'agent-1': [PRAY('Please send zebra rain'), PRAY('Please, more zebras'), LOOK] });
    const { c } = r;
    spread(c);
    c.start();
    // Stage 2 Task 2.3: Red thinks at 3.3 (Blue at 0, Green at 6.7); nobody in earshot looks before 8.3, so it applies then.
    await runFor(c, 9);
    expect(ofType(r, 'prayer')).toEqual([{ t: 8.3, type: 'prayer', id: 'prayer#1', agentId: 'agent-1', text: 'Please send zebra rain' }]);
    expect(r.feed.filter((f) => f.kind === 'prayer')).toEqual([{ t: 8.3, agentId: 'agent-1', kind: 'prayer', text: 'prayed: "Please send zebra rain"' }]);
    expect(r.feed.filter((f) => f.kind === 'action' && f.text.startsWith('pray:'))).toEqual([]);   // its own line says it
    expect(r.prayed).toEqual(['Red']);
    expect(c.inbox()).toEqual([{ id: 'prayer#1', t: 8.3, clock: c.world.clock.label(8.3), agentId: 'agent-1', text: 'Please send zebra rain', answered: false }]);
    await runFor(c, 20);
    // The second prayer, at t = 18.3, comes within the island hour (until 158.3 s, 09:04 on the clock's minutes).
    const second = ofType(r, 'action').find((a) => a.tool === 'pray' && a.t === 18.3)!;
    expect(second).toMatchObject({ ok: false, message: 'You prayed not long ago. You can pray again at 09:04.' });
    expect(ofType(r, 'prayer')).toHaveLength(1);
    expect(r.prayed).toEqual(['Red']);
    expect(lineUnderEvents(observations(r, 'agent-2')[1], 'Red kneels and prays.')).toBe(true);
    for (const id of ['agent-2', 'agent-3'] as const) {
      for (const text of everything(r, id)) expect(text, id).not.toMatch(/zebra/i);
    }
    expect(observations(r, 'agent-3').join('\n')).not.toMatch(/pray/i);

    expect(c.sendMessage('agent-1', 'Rain is coming', 'prayer#1')).toEqual({ ok: true, message: 'Sent to Red.' });
    expect(c.inbox()[0].answered).toBe(true);
    expect(c.sendMessage('all', 'Rain for all', 'prayer#1')).toEqual({ ok: true, message: 'Sent to everyone.' });   // answered again: fine
    expect(ofType(r, 'owner_message').map((e) => [e.to, e.replyTo])).toEqual([['agent-1', 'prayer#1'], ['all', 'prayer#1']]);
  });

  it('a lone agent can pray; with prayers off the tool is not there', async () => {
    const lone = make(config({ agents: [defaultAgent(0, 'fake', 'fake')] }, { prayers: true }), { 'agent-1': [PRAY('Company, please'), LOOK] });
    lone.c.start();
    await runFor(lone.c, 6);
    expect(lone.c.inbox().map((p) => p.text)).toEqual(['Company, please']);
    const off = make(config(), { 'agent-1': [PRAY('Anyone?'), LOOK] });
    off.c.start();
    await runFor(off.c, 6);
    expect(off.providers.get('agent-1')!.calls[0].system).not.toMatch(/\bpray/);
    expect(ofType(off, 'prayer')).toEqual([]);
    expect(off.c.inbox()).toEqual([]);
  });

  it('a message to everyone that answers a prayer still unanswered marks it answered (Ruling GW)', async () => {
    const r = make(config({}, { prayers: true }));
    const { c } = r;
    c.start();
    await runFor(c, 7);                                                  // Stage 2 Task 2.3: everyone has had its first turn
    expect(call(c, 'agent-2', 'pray', { text: 'Is anyone there?' }).ok).toBe(true);
    expect(c.inbox()[0].answered).toBe(false);
    expect(c.sendMessage('all', 'I am here', 'prayer#1')).toEqual({ ok: true, message: 'Sent to everyone.' });
    expect(c.inbox()).toEqual([expect.objectContaining({ id: 'prayer#1', agentId: 'agent-2', answered: true })]);
    expect(ofType(r, 'owner_message')).toEqual([expect.objectContaining({ to: 'all', text: 'I am here', replyTo: 'prayer#1' })]);
    await runFor(c, 10);
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as const) {
      expect(lineUnderEvents(observations(r, id)[1], 'A voice from the sky says: "I am here"'), id).toBe(true);
    }
  });

  it('a prayer callback that throws is logged, and breaks neither the prayer nor the run', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = make(config({}, { prayers: true }), { 'agent-1': [PRAY('Hello up there'), LOOK] }, {
        onPrayer: () => { throw new Error('No notifications here.'); },
      });
      r.c.start();
      await runFor(r.c, 24);
      expect(r.c.status).toBe('running');
      expect(r.c.world.t).toBeGreaterThan(20);
      expect(observations(r, 'agent-1')).toHaveLength(3);                // Stage 2 Task 2.3: Red's turns at 3.3, 13.3 and 23.3 all came
      expect(ofType(r, 'action').find((a) => a.tool === 'pray')).toMatchObject({ ok: true, message: 'Your prayer rises into the sky.' });
      expect(ofType(r, 'prayer').map((e) => e.text)).toEqual(['Hello up there']);
      expect(r.c.inbox().map((p) => p.text)).toEqual(['Hello up there']);
      expect(error).toHaveBeenCalledWith('Telling the owner of a prayer failed:', expect.any(Error));
    } finally {
      error.mockRestore();
    }
  });

  it('newest first in the inbox', async () => {
    const r = make(config({}, { prayers: true }));
    const { c } = r;
    c.start();
    await runFor(c, 1);
    expect(call(c, 'agent-2', 'pray', { text: 'First' }).ok).toBe(true);
    await runFor(c, 3);
    expect(call(c, 'agent-3', 'pray', { text: 'Second' }).ok).toBe(true);
    expect(c.inbox().map((p) => [p.id, p.agentId, p.text])).toEqual([['prayer#2', 'agent-3', 'Second'], ['prayer#1', 'agent-2', 'First']]);
  });
});

const SKY_HEAD = '\nMESSAGES FROM THE SKY (today):\n';
const hasSky = (obs: string, line: string): boolean => {
  const at = obs.indexOf(SKY_HEAD);
  return at >= 0 && obs.slice(at + SKY_HEAD.length).split('\n').some((l) => /^- \d\d:\d\d /.test(l) && l.endsWith(line));
};

describe('messages that stay for the island day (Task 4.5)', { timeout: 300_000 }, () => {
  it('a message read at 10:00 shows under EVENTS once, then under MESSAGES FROM THE SKY until the next dawn', async () => {
    // Smarter agents off (on in every preset since Task 4.7): remembering makes this long run slower in real time, past
    // runFor's 20 s budget when the whole suite runs at once.
    const r = make(config({ lengthHours: 24 }, { smarter: { ...SMARTER_OFF } }));
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 7);                                                  // everyone has had its first turn
    const line = 'A voice from the sky says: "Fish at dawn"';
    expect(c.sendMessage('all', 'Fish at dawn').ok).toBe(true);
    await runFor(c, 2000);
    const red = observations(r, 'agent-1');
    const first = red.findIndex((o) => lineUnderEvents(o, line));
    expect(first).toBeGreaterThan(0);
    expect(hasSky(red[first], line)).toBe(false);                       // the turn that reads it has no section yet
    const later = red.slice(first + 1);
    expect(later.length).toBeGreaterThan(0);
    for (const o of later) {
      expect(lineUnderEvents(o, line)).toBe(false);
      expect(hasSky(o, line)).toBe(true);
    }
    expect(later[0]).toMatch(/MESSAGES FROM THE SKY \(today\):\n- 08:\d\d A voice from the sky says: "Fish at dawn"/);
    await runFor(c, 700);                                                // past midnight (Day 2 starts 2400 s in): still the same waking day
    const night = observations(r, 'agent-1').at(-1)!;
    expect(night).toContain('TIME: Day 2, 0');
    expect(hasSky(night, line)).toBe(true);
    await runFor(c, 700);                                                // past the next dawn (Day 2, 06:00 is 3300 s in)
    const last = observations(r, 'agent-1').at(-1)!;
    expect(last).toMatch(/TIME: Day 2, 0[6-9]/);
    expect(last).not.toContain('MESSAGES FROM THE SKY');
  });

  it('a private message shows in its own words', async () => {
    const r = make(config());
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 7);
    expect(c.sendMessage('agent-1', 'Blue likes you').ok).toBe(true);
    await runFor(c, 40);
    expect(hasSky(observations(r, 'agent-1').at(-1)!, 'A voice only you can hear says: "Blue likes you"')).toBe(true);
    for (const id of ['agent-2', 'agent-3'] as const) expect(observations(r, id).join('\n')).not.toContain('MESSAGES FROM THE SKY');
  });

  it("an unapplied turn doesn't mark a message read", async () => {
    const cfg = config();
    const r = make(cfg);
    spread(r.c);
    r.c.start();
    await runFor(r.c, 7);
    expect(r.c.sendMessage('agent-1', 'Meet at the lake').ok).toBe(true);
    await runFor(r.c, 5);                                                // Red is asked at 10 with the line; its answer is not applied yet
    r.c.pause('user');
    const snap = RunStore.open(r.store.dir).latestSnapshot()!;
    const owner = (snap.extra as { owner: { pending: Record<string, string[]>; delivered?: Record<string, unknown[]> } }).owner;
    expect(owner.pending['agent-1']).toEqual(['A voice only you can hear says: "Meet at the lake"']);
    expect(owner.delivered?.['agent-1'] ?? []).toEqual([]);
    const again = make(cfg, {}, { store: RunStore.open(r.store.dir), snapshot: snap });
    again.c.start();
    await runFor(again.c, 40);
    const red = observations(again, 'agent-1');
    const line = 'A voice only you can hear says: "Meet at the lake"';
    expect(red.filter((o) => lineUnderEvents(o, line))).toHaveLength(1);
    expect(hasSky(red[0], line)).toBe(false);                            // the section starts only after the applied turn
    expect(red.slice(1).some((o) => hasSky(o, line))).toBe(true);
  });

  it("a reset clears the day's messages", async () => {
    const r = make(config({ resetEveryHours: 0.25, paceSeconds: 30 }));
    const { c } = r;
    spread(c);
    c.start();
    await runFor(c, 100);
    expect(c.sendMessage('agent-1', 'Remember this').ok).toBe(true);
    await runFor(c, 100);
    expect(hasSky(observations(r, 'agent-1').at(-1)!, 'A voice only you can hear says: "Remember this"')).toBe(true);
    await runFor(c, 800);
    expect(c.liveState().life).toBe(2);
    await runFor(c, 100);
    expect(observations(r, 'agent-1').at(-1)!).not.toContain('MESSAGES FROM THE SKY');
  });
});

describe('the waking day runs from dawn to dawn (Ruling NA)', () => {
  it('a message read at 23:50 is still shown at 01:00 and 05:59, and gone at 06:00', () => {
    const clock = new SimClock(3600);
    const world = { clock } as unknown as World;
    const read = clock.tAt(1, 23, 50);
    const o = new OwnerChannel();
    o.markDelivered('agent-1', ['Late news'], read, clock.dayLengthSec);
    const shown = (t: number): number => o.readToday('agent-1', dayStartOf(world, t), t).length;
    expect(shown(clock.tAt(2, 1, 0))).toBe(1);
    expect(shown(clock.tAt(2, 5, 59))).toBe(1);
    expect(shown(clock.tAt(2, 6, 0))).toBe(0);
    expect(shown(clock.tAt(1, 23, 59))).toBe(1);
    const noon = clock.tAt(1, 12, 0);
    o.markDelivered('agent-1', ['Noon news'], noon, clock.dayLengthSec);
    expect(shown(clock.tAt(1, 23, 55))).toBe(2);                       // after dawn on Day 1: both
    expect(shown(clock.tAt(2, 5, 0))).toBe(2);
  });
});

describe('resume', { timeout: 120_000 }, () => {
  it('prayers, answers, the prayer limit and messages not yet delivered survive a snapshot round-trip', async () => {
    const cfg = config({}, { prayers: true });
    const r = make(cfg);
    r.c.start();
    await runFor(r.c, 1);
    expect(call(r.c, 'agent-1', 'pray', { text: 'Rain' }).ok).toBe(true);
    expect(call(r.c, 'agent-2', 'pray', { text: 'Sun' }).ok).toBe(true);
    expect(r.c.sendMessage('agent-2', 'Sunny days ahead', 'prayer#2').ok).toBe(true);
    r.c.pause('user');
    expect(r.c.sendMessage('agent-3', 'Sent while paused').ok).toBe(true);
    const inbox = r.c.inbox();
    const snap = RunStore.open(r.store.dir).latestSnapshot()!;
    const again = make(cfg, {}, { store: RunStore.open(r.store.dir), snapshot: snap });
    expect(again.c.inbox()).toEqual(inbox);
    expect(again.c.inbox().map((p) => p.answered)).toEqual([true, false]);
    expect(call(again.c, 'agent-1', 'pray', { text: 'More' })).toEqual({ ok: false, message: 'You prayed not long ago. You can pray again at 09:01.' });
    again.c.start();
    await runFor(again.c, 10);
    expect(observations(again, 'agent-2').join('\n')).toContain('A voice only you can hear says: "Sunny days ahead"');
    expect(observations(again, 'agent-3').join('\n')).toContain('A voice only you can hear says: "Sent while paused"');
    expect(observations(again, 'agent-1').join('\n')).not.toMatch(/Sunny days|Sent while paused/);
  });
});

describe('"Agents can talk to you" off is no different from before the setting (Ruling GX, Review Focus 3)', () => {
  it('a config without prayers and one with prayers off give every agent the same prompt and schema, and neither names pray', () => {
    const off = config({}, { prayers: false });
    const old = JSON.parse(JSON.stringify(off)) as RunConfig;
    delete (old.world as Partial<RunConfig['world']>).prayers;
    const normal = normalizeRunConfig(old);
    expect(normal.world.prayers).toBe(false);
    const view = (cfg: RunConfig) => cfg.agents.map((a) => {
      const tools = toolsFor(cfg);
      return {
        prompt: systemPrompt({ name: a.name, tools, askMood: cfg.askMood, personalPrompt: a.prompt, island: cfg.world.island, paceSeconds: cfg.paceSeconds, law: lawFor(cfg, a.id), home: homeFor(cfg, a.id) }),
        schema: JSON.stringify(decisionSchema(tools, cfg.askMood)),
      };
    });
    expect(view(normal)).toEqual(view(off));
    for (const v of view(off)) {
      expect(v.prompt).not.toMatch(/\bpray/i);
      expect(v.schema).not.toMatch(/\bpray/i);
    }
    expect(view({ ...off, world: { ...off.world, prayers: true } })[0].prompt).toContain(
      'pray(text [Up to 300 characters.]): Send words to whoever watches over this island. They may answer, or not.',   // Task 4.12's shorter copy
    );
  });
});
