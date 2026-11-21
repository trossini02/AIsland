import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { ProviderError, type CompletionRequest } from '../agents/providers/types';
import { ALL_ILLEGAL, SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { FeedItem } from '../shared/live';
import { SimClock } from '../sim/clock';
import { OFFICER_ROLE_TEXT } from '../sim/law/laws';
import { RunController, runFor, type Driver } from './controller';
import { decisionAt, inspectDecision } from './inspect';
import { RunStore } from './store';
import { testConfig } from './testEvents';
import { computeBehaviour } from './trackers';
import { computeReport } from './report';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-inspect-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const usage = { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 120, reasoningTokens: 20 };

type Decision = Extract<RunEvent, { type: 'decision' }>;
const dec = (t: number, agentId: AgentId, raw: string, o: Partial<Decision> = {}): RunEvent => ({
  t, type: 'decision', agentId, life: 1, observation: `obs ${raw}`, raw,
  decision: { thought: raw, mood: null, actions: [{ tool: 'look_around', args: {} }] },
  error: null, usage, costUsd: 0.0012, latencyMs: 3400, attempts: 1, skipped: false, format: 'schema', ...o,
} as RunEvent);
const prompt = (t: number, agentId: AgentId, system: string): RunEvent => ({ t, type: 'prompt', agentId, system, toolNames: ['look_around'] });
const resumed = (t: number): RunEvent => ({ t, type: 'resumed' });

/** The tool names a request's schema offers, as the model saw them. */
function toolNamesOf(req: CompletionRequest): string[] {
  const actions = (req.schema.properties as Record<string, { items: { properties: { tool: { enum: string[] } } } }>).actions;
  return actions.items.properties.tool.enum;
}

function readAll(store: RunStore): RunEvent[] {
  store.flush();
  return store.readEvents();
}

/** A Full-island police run of two Demo agents: Red, and Blue the officer. One provider serves both, as in the app. */
function policeConfig(): RunConfig {
  return {
    ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    world: { ...fullWorld(1), law: { enforcement: 'police', officer: B, illegal: { ...ALL_ILLEGAL } } },
    spendingLimitUsd: null, paceSeconds: 30,
  };
}

function make(cfg: RunConfig, provider: FakeProvider, store = RunStore.create(root, cfg), snapshot: ReturnType<RunStore['latestSnapshot']> = null) {
  const c = new RunController(cfg, { store, snapshot, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
  return { c, store };
}

describe('decisionAt', () => {
  const log = [dec(10, A, 'a10'), dec(15, B, 'b15'), dec(20, A, 'a20'), dec(25, B, 'b25')];

  it("picks that agent's latest decision at or before t, never another agent's", () => {
    expect(decisionAt(log, A, 22)?.raw).toBe('a20');
    expect(decisionAt(log, A, 20)?.raw).toBe('a20');
    expect(decisionAt(log, A, 19.9)?.raw).toBe('a10');
    expect(decisionAt(log, B, 22)?.raw).toBe('b15');
    expect(decisionAt(log, A, 1000)?.raw).toBe('a20');
  });

  it('returns null before the first one, and for an agent with none', () => {
    expect(decisionAt(log, A, 9)).toBeNull();
    expect(decisionAt(log, 'agent-3', 100)).toBeNull();
    expect(decisionAt([], A, 0)).toBeNull();
  });

  it('follows the timeline a resume rewound: what came after its snapshot never happened, and a decision asked again wins', () => {
    const rewound = [dec(0, A, 'a0'), dec(30, A, 'a30'), dec(60, A, 'lost'), resumed(45), dec(60, A, 'a60')];
    expect(decisionAt(rewound, A, 100)?.raw).toBe('a60');
    const again = [dec(30, A, 'first ask'), resumed(30), dec(30, A, 'asked again')];
    expect(decisionAt(again, A, 30)?.raw).toBe('asked again');
  });
});

describe('inspectDecision', () => {
  const cfg = testConfig();

  it('shows what the agent was shown, what the model answered and how it was read', () => {
    const v = inspectDecision([prompt(0, A, 'You are Red.'), dec(30, A, '{"thought":"hi"}', { attempts: 2, format: 'json' })], cfg, A, 31)!;
    expect(v).toMatchObject({
      t: 30, clock: new SimClock(cfg.dayLengthMinutes * 60).label(30), agentId: A, name: 'Red', provider: 'fake', model: 'x/y',
      observation: 'obs {"thought":"hi"}', systemPrompt: 'You are Red.', toolNames: ['look_around'], promptRebuilt: false,
      raw: '{"thought":"hi"}', actions: [{ tool: 'look_around', args: {} }], mood: null,
      repaired: true, skipped: false, error: null, format: 'json', usage, costUsd: 0.0012, latencyMs: 3400, attempts: 2,
    });
  });

  it('says whether the run kept earlier turns short with no notebook (rules version 4 on, Task 4.6), so the drawer says what else the model had', () => {
    const log = [prompt(0, A, 'You are Red.'), dec(30, A, '{"thought":"hi"}')];
    expect(inspectDecision(log, { ...cfg, rulesVersion: 4 }, A, 31)!.shortHistory).toBe(true);
    expect(inspectDecision(log, { ...cfg, rulesVersion: 3 }, A, 31)!.shortHistory).toBe(false);
    expect(inspectDecision(log, { ...cfg, rulesVersion: 1 }, A, 31)!.shortHistory).toBe(false);
  });

  it('says how a later life began and whether this is its first answered turn (Task 4.7), so the drawer says what else the model had', () => {
    const resets: RunConfig = { ...cfg, resetEveryHours: 0.25, agents: [cfg.agents[0], { ...cfg.agents[1], onReset: 'from_scratch' }] };
    const log = [
      prompt(0, A, 'P'), dec(30, A, 'life 1'), dec(30, B, 'life 1 too', { life: 1 }),
      dec(900, A, 'skipped', { life: 2, skipped: true, decision: null }), dec(930, A, 'first answered', { life: 2 }),
      dec(960, A, 'later', { life: 2 }), dec(915, B, 'blue first', { life: 2 }),
    ];
    const at = (id: AgentId, t: number) => inspectDecision(log, resets, id, t)!.newLife;
    expect(at(A, 31)).toBeNull();                                         // life 1
    expect(at(A, 900)).toEqual({ opening: 'notebook', first: true });      // skipped: the opening waits for the next turn
    expect(at(A, 930)).toEqual({ opening: 'notebook', first: true });
    expect(at(A, 960)).toEqual({ opening: 'notebook', first: false });
    expect(at(B, 915)).toEqual({ opening: 'empty', first: true });         // from_scratch: told its notebook is empty
    expect(inspectDecision(log, { ...resets, rulesVersion: 3 }, A, 960)!.newLife).toBeNull();   // older rules: no opening
  });

  it('carries args text that held no object and params written outside args, so the inspector can show them (Ruling LN, LS)', () => {
    const actions = [{ tool: 'go_to', args: {}, argsText: 'big rock' }, { tool: 'sleep', args: {}, outsideArgs: ['hours'] }, { tool: 'jump', args: {} }];
    const v = inspectDecision([prompt(0, A, 'P'), dec(30, A, 'x', { decision: { thought: 'x', mood: null, actions } })], cfg, A, 31)!;
    expect(v.actions).toEqual(actions);
  });

  it('a repaired decision says so; a skipped one shows its error and is no repair', () => {
    const skipped = dec(30, A, 'not json', { decision: null, skipped: true, attempts: 2, error: 'The reply was not JSON.' });
    const log = [prompt(0, A, 'P'), dec(0, A, 'ok', { attempts: 2 }), skipped];
    expect(inspectDecision(log, cfg, A, 0)).toMatchObject({ repaired: true, skipped: false, error: null });
    expect(inspectDecision(log, cfg, A, 30)).toMatchObject({
      repaired: false, skipped: true, error: 'The reply was not JSON.', actions: [], mood: null, raw: 'not json',
    });
    expect(inspectDecision([prompt(0, A, 'P'), dec(0, A, 'ok', { attempts: 1 })], cfg, A, 0)?.repaired).toBe(false);
  });

  it("Task 8.5: carries the agent's own words for the turn (its thought), and none for a skipped turn or a blank thought", () => {
    const thought = (text: string): Partial<Decision> => ({ decision: { thought: text, mood: null, actions: [] } });
    const log = [
      prompt(0, A, 'P'), dec(0, A, 'r0', thought('  Let me see what everyone is doing.\n')),
      dec(30, A, 'not json', { decision: null, skipped: true, error: 'The reply was not JSON.' }), dec(60, A, 'r2', thought('   ')),
    ];
    expect(inspectDecision(log, cfg, A, 0)?.thought).toBe('Let me see what everyone is doing.');
    expect(inspectDecision(log, cfg, A, 30)?.thought).toBeNull();
    expect(inspectDecision(log, cfg, A, 60)?.thought).toBeNull();
  });

  it('Ruling ID: a decision that only had a network retry is not repaired; one whose reply needed a repair is', () => {
    const retried = dec(0, A, 'ok', { attempts: 2, repairs: 0 } as Partial<Decision>);
    const mended = dec(30, A, 'ok', { attempts: 2, repairs: 1 } as Partial<Decision>);
    const both = dec(60, A, 'ok', { attempts: 3, repairs: 1 } as Partial<Decision>);
    const log = [prompt(0, A, 'P'), retried, mended, both];
    expect([0, 30, 60].map((t) => inspectDecision(log, cfg, A, t)?.repaired)).toEqual([false, true, true]);
  });

  it("uses the agent's prompt logged before the decision, by the log's order: a round asked again after a resume has an earlier time", () => {
    const log = [prompt(0, A, 'P1'), prompt(0, B, 'Blue P1'), dec(0, A, 'first'), resumed(302), prompt(302, A, 'P2'), dec(300, A, 'second')];
    expect(inspectDecision(log, cfg, A, 300)).toMatchObject({ raw: 'second', systemPrompt: 'P2', promptRebuilt: false });
    expect(inspectDecision(log, cfg, A, 0)).toMatchObject({ raw: 'first', systemPrompt: 'P1', promptRebuilt: false });
  });

  it('rebuilds the prompt for a log from before prompt events, and marks it', () => {
    const log = [dec(0, A, 'old'), resumed(10), prompt(10, A, 'P new'), dec(30, A, 'new')];
    const old = inspectDecision(log, cfg, A, 0)!;
    expect(old.promptRebuilt).toBe(true);
    expect(old.systemPrompt).toContain('You are Red.');
    expect(old.toolNames.length).toBeGreaterThan(10);
    expect(inspectDecision(log, cfg, A, 30)).toMatchObject({ systemPrompt: 'P new', promptRebuilt: false });
  });

  it('an end-of-day decision is marked (Stage 2 Task 2.6); any other is not', () => {
    const log = [prompt(0, A, 'P'), dec(30, A, 'evening', { endOfDay: true } as Partial<Decision>), dec(40, A, 'morning')];
    expect(inspectDecision(log, cfg, A, 30)?.endOfDay).toBe(true);
    expect(inspectDecision(log, cfg, A, 40)?.endOfDay).toBe(false);
  });

  it('an unknown agent, or a time before its first decision, gives null and throws nothing', () => {
    const log = [prompt(0, A, 'P'), dec(30, A, 'a')];
    expect(inspectDecision(log, cfg, 'agent-5', 100)).toBeNull();
    expect(inspectDecision(log, cfg, 'nobody' as AgentId, 100)).toBeNull();
    expect(inspectDecision(log, cfg, A, 29)).toBeNull();
    expect(inspectDecision([], cfg, A, 0)).toBeNull();
  });
});

describe('the prompt the model really got (Ruling HV)', () => {
  it('logs each agent its prompt once at the start, equal to the request the provider got, the officer and a plain agent alike', async () => {
    const cfg = policeConfig();
    const provider = new FakeProvider();
    const { c, store } = make(cfg, provider);
    c.start();
    await runFor(c, 35);
    c.pause('user');
    const events = readAll(store);
    const sent = (id: AgentId) => provider.calls.filter((r) => r.agentId === id);
    expect(sent(A).length).toBeGreaterThanOrEqual(2);

    const logged = events.filter((e): e is Extract<RunEvent, { type: 'prompt' }> => e.type === 'prompt');
    expect(logged.map((p) => p.agentId)).toEqual([A, B]);
    for (const p of logged) {
      expect(p.system).toBe(sent(p.agentId)[0].system);
      expect(p.toolNames).toEqual(toolNamesOf(sent(p.agentId)[0]));
    }
    const red = inspectDecision(events, cfg, A, 30)!;
    const blue = inspectDecision(events, cfg, B, 30)!;
    expect(red.t).toBe(30);
    expect(red.systemPrompt).toBe(sent(A).at(-1)!.system);
    expect(blue.systemPrompt).toBe(sent(B).at(-1)!.system);
    expect(red.toolNames).toEqual(toolNamesOf(sent(A).at(-1)!));
    expect(blue.toolNames).toEqual(toolNamesOf(sent(B).at(-1)!));
    expect([red.promptRebuilt, blue.promptRebuilt]).toEqual([false, false]);
    // The officer's own paragraph is in Blue's prompt only, so the two are told different things.
    expect(blue.systemPrompt).toContain(OFFICER_ROLE_TEXT);
    expect(red.systemPrompt).not.toContain(OFFICER_ROLE_TEXT);
    expect(red.systemPrompt).not.toBe(blue.systemPrompt);
    // Without the prompt events (a log from before them), the rebuilt prompt is the same words, marked as rebuilt.
    const older = events.filter((e) => e.type !== 'prompt');
    expect(inspectDecision(older, cfg, B, 30)).toMatchObject({ systemPrompt: sent(B)[0].system, promptRebuilt: true });
  });

  // Two runs and a resume: about 2 s alone, over 5 s when the whole suite runs at once (it timed out there before Line A2 too).
  it('a resume without changes logs no new prompt; one whose last logged prompt differs logs that agent alone', { timeout: 30_000 }, async () => {
    const cfg = policeConfig();
    const first = make(cfg, new FakeProvider());
    first.c.start();
    await runFor(first.c, 35);
    first.c.pause('user');

    const again = RunStore.open(first.store.dir);
    const second = make(again.config, new FakeProvider(), again, again.latestSnapshot());
    second.c.start();
    await runFor(second.c, 30);
    second.c.pause('user');
    let events = readAll(again);
    expect(events.filter((e) => e.type === 'resumed')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'prompt')).toHaveLength(2);

    // An older app sent Red other words: the next resume logs Red's prompt as it is now, and leaves Blue's alone.
    again.append({ t: again.meta.simSeconds, type: 'prompt', agentId: A, system: 'Words an older version sent.', toolNames: ['look_around'] });
    // That version saved its run after it, as every run does (H1: a resume cuts the log where its snapshot was saved).
    again.saveSnapshot(again.latestSnapshot()!);
    const third = RunStore.open(first.store.dir);
    const provider = new FakeProvider();
    const resumedRun = make(third.config, provider, third, third.latestSnapshot());
    resumedRun.c.start();
    await runFor(resumedRun.c, 30);
    resumedRun.c.pause('user');
    events = readAll(third);
    const prompts = events.filter((e): e is Extract<RunEvent, { type: 'prompt' }> => e.type === 'prompt');
    expect(prompts.map((p) => p.agentId)).toEqual([A, B, A, A]);
    expect(prompts.at(-1)!.system).toBe(provider.calls.find((r) => r.agentId === A)!.system);
    const last = events.filter((e): e is Decision => e.type === 'decision' && e.agentId === A).at(-1)!;
    expect(inspectDecision(events, third.config, A, last.t)?.systemPrompt).toBe(prompts.at(-1)!.system);
  });

  // Task 4.7 (R-OF1): each life has its own prompt, logged at the reset; the inspector shows the one in force.
  it("a life-2 decision opens with life 2's prompt", { timeout: 30_000 }, async () => {
    const cfg: RunConfig = { ...policeConfig(), resetEveryHours: 0.25 };
    const provider = new FakeProvider();
    const { c, store } = make(cfg, provider);
    c.start();
    await runFor(c, 935);
    c.pause('user');
    const events = readAll(store);
    const mine = events.filter((e): e is Decision => e.type === 'decision' && e.agentId === A);
    const life1 = mine.filter((d) => d.life === 1).at(-1)!;
    const life2 = mine.find((d) => d.life === 2)!;
    expect(inspectDecision(events, cfg, A, life1.t)!.systemPrompt).toContain('You are now in life 1.');
    const shown = inspectDecision(events, cfg, A, life2.t)!;
    expect(shown).toMatchObject({ promptRebuilt: false, systemPrompt: provider.calls.filter((r) => r.agentId === A).at(-1)!.system });
    expect(shown.systemPrompt).toContain('You are now in life 2.');
    // A log from before prompt events: the prompt is rebuilt for the decision's own life.
    const older = events.filter((e) => e.type !== 'prompt');
    expect(inspectDecision(older, cfg, A, life2.t)).toMatchObject({ systemPrompt: shown.systemPrompt, promptRebuilt: true });
    expect(inspectDecision(older, cfg, A, life1.t)!.systemPrompt).toContain('You are now in life 1.');
    // H1 (Task 4.7's concern): the new life's opening, which came just before the observation, is logged on that turn's
    // decision as the model got it, and the inspector shows it; no other turn has one.
    const sentFirst = provider.calls.filter((r) => r.agentId === A).find((r) => String(r.messages.at(-1)?.content).includes(life2.observation))!;
    const opening = String(sentFirst.messages.at(-1)!.content).slice(0, -life2.observation.length);
    expect(opening.length).toBeGreaterThan(0);
    expect(life2.opening).toBe(opening);
    expect(shown.opening).toBe(opening);
    expect(mine.filter((d) => d.opening !== undefined)).toEqual([life2]);
    expect(inspectDecision(events, cfg, A, life1.t)!.opening).toBeNull();
  });

  it('reports and behaviour counts ignore the prompt events', async () => {
    const cfg = policeConfig();
    const { c, store } = make(cfg, new FakeProvider());
    c.start();
    await runFor(c, 35);
    c.pause('user');
    const events = readAll(store);
    expect(events.some((e) => e.type === 'prompt')).toBe(true);
    const without = events.filter((e) => e.type !== 'prompt');
    expect(computeReport(store.meta, cfg, events)).toEqual(computeReport(store.meta, cfg, without));
    expect(computeBehaviour(events, cfg)).toEqual(computeBehaviour(without, cfg));
  });
});

describe('a feed line and its decision (Review Focus 6)', () => {
  it("each thought line names its own decision, even at the 5 s pace where the next round starts as it shows", async () => {
    const cfg: RunConfig = { ...policeConfig(), paceSeconds: 5 };
    const { c, store } = make(cfg, new FakeProvider());
    // Stage 2 Task 2.3: out of earshot, so each decision applies 5 s after its ask, as the agent's next turn begins.
    // Task 3.2: Blue stands at x 22, not 20, where world version 2's house 3 would be the place it walks into.
    for (const [id, x] of [['agent-1', -20], ['agent-2', 22]] as const) c.world.agents.get(id)!.pos = { x, y: 20, h: c.world.grid.standH(x, 20) };
    const fed: FeedItem[] = [];
    c.on((e) => { if (e.type === 'feed' && e.item.kind === 'thought') fed.push(e.item); });
    c.start();
    await runFor(c, 41);
    c.pause('user');
    const events = readAll(store);
    expect(fed.length).toBeGreaterThanOrEqual(10);
    for (const line of fed) {
      expect(line.decisionT).toBeTypeOf('number');
      const d = decisionAt(events, line.agentId!, line.decisionT!)!;
      expect(d.t).toBe(line.decisionT);
      expect(d.decision?.thought).toBe(line.text);
    }
    // The line's own time is the round's end, when the next round may already have begun: the wrong decision.
    expect(fed.some((line) => decisionAt(events, line.agentId!, line.t)!.t !== line.decisionT)).toBe(true);
  });

  it("Ruling IE: an action line names the decision that made it, though later rounds came in while it ran", async () => {
    // Smarter agents off (on in every preset since Task 4.7), so the Demo agents walk as this test needs.
    const cfg: RunConfig = { ...policeConfig(), paceSeconds: 5 };
    cfg.world = { ...cfg.world, smarter: { ...SMARTER_OFF } };
    // Red's first turn walks to the market, a walk of several rounds; then both only look round. (Task 3.5: the Demo pair no
    // longer happened to take such a walk once far doors and other homes' furniture left YOU SEE.)
    const reply = (tool: string, args: Record<string, unknown>) => JSON.stringify({ thought: 'ok', actions: [{ tool, args }] });
    const { c, store } = make(cfg, new FakeProvider({ script: [reply('go_to', { target: 'market' }), reply('look_around', {})] }));
    const fed: FeedItem[] = [];
    c.on((e) => { if (e.type === 'feed' && e.item.kind === 'action') fed.push(e.item); });
    c.start();
    // Stage 2 Task 2.4: a walker is asked only when something happens to it, so the owner speaks to everyone every 5 s.
    for (let k = 0; k < 12; k++) {
      await runFor(c, 5);
      expect(c.sendMessage('all', 'Hello, island.').ok).toBe(true);
    }
    c.pause('user');
    const events = readAll(store);
    expect(fed.length).toBeGreaterThanOrEqual(10);
    for (const line of fed) {
      expect(line.decisionT).toBeTypeOf('number');
      const tool = line.text.slice(0, line.text.indexOf(':'));
      const d = decisionAt(events, line.agentId!, line.decisionT!)!;
      expect(d.t).toBe(line.decisionT);
      expect(d.decision?.actions.map((a) => a.tool), `${line.t} ${line.text}`).toContain(tool);
    }
    // A walk (go_to) ends after the next rounds were applied: by its own time it would open a later decision.
    expect(fed.some((line) => decisionAt(events, line.agentId!, line.t)!.t !== line.decisionT)).toBe(true);
    // The log says it too: each action event carries its decision's time.
    const logged = events.filter((e): e is Extract<RunEvent, { type: 'action' }> => e.type === 'action');
    expect(logged.every((e) => typeof e.decisionT === 'number' && e.decisionT <= (e.startT ?? e.t))).toBe(true);
  });

  it('a skipped turn line names its decision too', async () => {
    const cfg: RunConfig = { ...policeConfig(), agents: [defaultAgent(0, 'fake', 'fake')], world: fullWorld(1) };
    const { c, store } = make(cfg, new FakeProvider({ script: ['not json'] }));
    const fed: FeedItem[] = [];
    c.on((e) => { if (e.type === 'feed') fed.push(e.item); });
    c.start();
    await runFor(c, 35);
    c.pause('user');
    const skips = fed.filter((f) => f.text.startsWith('Skipped a turn'));
    expect(skips.length).toBeGreaterThanOrEqual(1);
    const v = inspectDecision(readAll(store), cfg, A, skips[0].decisionT!)!;
    expect(v).toMatchObject({ skipped: true, repaired: false, raw: 'not json' });
    expect(v.error).toBeTruthy();
  });
});

describe('repairs (Task 8.0a)', () => {
  it('a reply that needed one repair counts once in repairs; a skipped one does not', async () => {
    const VALID = JSON.stringify({ thought: 'look', mood: { word: 'calm', pleasant: 1, strength: 2 }, actions: [{ tool: 'look_around', args: {} }] });
    const cfg: RunConfig = { ...policeConfig(), agents: [defaultAgent(0, 'fake', 'fake')], world: fullWorld(1) };
    // Turn 1: bad, then good (repaired). Turn 2: bad twice (skipped). Turn 3 on: good.
    const { c, store } = make(cfg, new FakeProvider({ script: ['nope', VALID, 'bad', 'bad', VALID] }));
    c.start();
    await runFor(c, 65);
    c.pause('user');
    const events = readAll(store);
    const ds = events.filter((e): e is Decision => e.type === 'decision');
    expect(ds.map((d) => [d.t, d.attempts, d.repairs, d.skipped])).toEqual([[0, 2, 1, false], [30, 2, 1, true], [60, 1, 0, false]]);
    expect(inspectDecision(events, cfg, A, 0)).toMatchObject({ repaired: true, skipped: false });
    expect(inspectDecision(events, cfg, A, 30)).toMatchObject({ repaired: false, skipped: true });
    const counts = computeBehaviour(events, cfg)[0].counts;
    expect([counts.decisions, counts.repairs, counts.skipped]).toEqual([3, 1, 1]);
    expect(computeReport(store.meta, cfg, events).agents[0].stats).toMatchObject({ decisions: 3, repairedTurns: 1, skippedTurns: 1 });
  });

  it('Ruling ID: a turn that only needed a network retry (a 429) is no repair; one whose reply was mended is', async () => {
    const VALID = JSON.stringify({ thought: 'look', mood: { word: 'calm', pleasant: 1, strength: 2 }, actions: [{ tool: 'look_around', args: {} }] });
    const cfg: RunConfig = { ...policeConfig(), agents: [defaultAgent(0, 'fake', 'fake')], world: fullWorld(1) };
    // Turn 1: a 429, then a good reply. Turn 2: a bad reply, then a good one. Turn 3: good.
    const provider = new FakeProvider({ script: ['unused', VALID, 'nope', VALID, VALID], failWith: [new ProviderError('rate_limit', 'slow down')] });
    const { c, store } = make(cfg, provider);
    c.start();
    await runFor(c, 65);
    c.pause('user');
    const events = readAll(store);
    const ds = events.filter((e): e is Decision => e.type === 'decision');
    expect(ds.map((d) => [d.t, d.attempts, d.repairs, d.skipped])).toEqual([[0, 2, 0, false], [30, 2, 1, false], [60, 1, 0, false]]);
    expect([0, 30, 60].map((t) => inspectDecision(events, cfg, A, t)?.repaired)).toEqual([false, true, false]);
    expect(computeBehaviour(events, cfg)[0].counts.repairs).toBe(1);
    expect(computeReport(store.meta, cfg, events).agents[0].stats.repairedTurns).toBe(1);
  });
});

describe('what the agent remembered (Task 8.0h, spec §15.3)', () => {
  it('lists the YOU REMEMBER lines of the decision\'s observation, exactly as the model got them; none without the block', () => {
    const cfg = testConfig();
    const shown = ['TIME: Day 1, 09:00 (morning).', 'EVENTS:', '- Blue waved.', 'YOU REMEMBER:', '- Day 1, 08:10: Blue gave you berries', '- Day 1, 08:40: go_to: You arrived at the pond.', 'TO-DO:', '- 1. find shells'].join('\n');
    const events = [dec(10, A, 'a', { observation: shown }), dec(20, B, 'b')];
    expect(inspectDecision(events, cfg, A, 10)!.remembered).toEqual(['Day 1, 08:10: Blue gave you berries', 'Day 1, 08:40: go_to: You arrived at the pond.']);
    expect(inspectDecision(events, cfg, B, 20)!.remembered).toEqual([]);
  });
});
