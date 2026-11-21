import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { END_OF_DAY_HEADING, END_OF_DAY_OUTPUT_TOKENS, endOfDayBlock, endOfDayRefusal } from '../agents/endOfDay';
import { isThinkBackSchema } from '../agents/thinkBack';
import { OUTPUT_TOKENS, type CompletionRequest, type CompletionResult, type Provider } from '../agents/providers/types';
import type { ToolCall } from '../shared/agentTypes';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type WorldConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import type { FeedItem } from '../shared/live';
import { wake } from '../sim/tools/survival';
import { readCalls } from './calls';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';
import type { TurnsState } from './turns';

// Stage 2 Task 2.6 (R-OF5): an agent that falls asleep at night gets one end-of-day call, whatever the Smarter switch says,
// whose answer may only write in its notebook or plan tomorrow; then it is not asked until it wakes.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-endofday-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });
const SLEEP = (): ToolCall[] => [call('sleep')];
const NOTE = (): ToolCall[] => [call('write_notebook', { text: 'Day 1: I rested.' })];

/** What the request asked: its last user message. */
const askedOf = (req: CompletionRequest): string => req.messages[req.messages.length - 1].content;
/** The observation a request answers: its last user message, or for a repair the one before the reply sent back. */
const observationIn = (req: CompletionRequest): string =>
  askedOf(req).startsWith('Your reply could not be used') ? req.messages[req.messages.length - 3].content : askedOf(req);
const isEndOfDay = (req: CompletionRequest): boolean => observationIn(req).includes(END_OF_DAY_HEADING);

/**
 * A model that acts by `act` on an ordinary turn and by `evening` on an end-of-day one (its calls, or a reply as written),
 * each reply costing `costUsd`. With `hold`, an end-of-day answer comes only once it settles.
 */
class Policy implements Provider {
  readonly id = 'fake' as const;
  readonly calls: CompletionRequest[] = [];
  constructor(
    private readonly act: (asked: string, id: AgentId) => ToolCall[], private readonly evening: (id: AgentId) => ToolCall[] | string = NOTE,
    private readonly costUsd = 0, private readonly hold: Promise<void> | null = null,
  ) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    const evening = isEndOfDay(req);
    if (evening && this.hold) await this.hold;
    const answer = evening ? this.evening(req.agentId as AgentId) : this.act(askedOf(req), req.agentId as AgentId);
    const text = typeof answer === 'string' ? answer
      : JSON.stringify({ thought: 't', actions: answer.map((a) => ({ tool: a.tool, args: JSON.stringify(a.args) })) });
    return { text, usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, reasoningTokens: 0 }, costUsd: this.costUsd, latencyMs: 0, format: 'schema' };
  }

  async listModels() { return []; }
  endOfDayCalls(): CompletionRequest[] { return this.calls.filter(isEndOfDay); }
}

/**
 * Red alone (or with `n` agents) on the Full island on a quiet night: no zombies or daily events, no resets, 30-minute days at
 * the 10 s pace. Smarter agents off unless `world` says (on in every preset since Task 4.7: its plan_day would join the
 * end-of-day tools these tests list).
 */
function config(patch: Partial<RunConfig> = {}, world: Partial<WorldConfig> = {}, n = 1): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY }, smarter: { ...SMARTER_OFF }, ...world }),
    agents: Array.from({ length: n }, (_, i) => defaultAgent(i as 0, 'fake', 'fake')), spendingLimitUsd: null, askMood: false,
    resetEveryHours: null, lengthHours: 48, dayLengthMinutes: 30, paceSeconds: 10, interview: { atEnd: false, custom: [] }, ...patch,
  };
}

function make(cfg: RunConfig, provider: Provider, at?: { day: number; hour: number }) {
  const store = RunStore.create(root, cfg);
  // A wall clock that never moves: a night skipped (Task 2.7) passes in bursts of exactly SKIP_STEPS_MAX steps, whatever the machine.
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider, realNow: () => 0 });
  if (at) c.world.clock.t = c.world.clock.tAt(at.day, at.hour, 0);
  const feed: FeedItem[] = [];
  c.on((e) => { if (e.type === 'feed') feed.push(e.item); });
  return { c, store, feed };
}

const body = (c: RunController, id: AgentId = 'agent-1'): AgentBody => c.world.agents.get(id)!;
const eventsOf = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const decisions = (store: RunStore): Of<'decision'>[] => eventsOf(store).filter((e): e is Of<'decision'> => e.type === 'decision');
const actions = (store: RunStore, tool: string): Of<'action'>[] =>
  eventsOf(store).filter((e): e is Of<'action'> => e.type === 'action' && e.tool === tool);
/** The tool names a request's schema offers (Ruling LN). */
const toolNamesOf = (req: CompletionRequest): string[] =>
  (req.schema.properties as { actions: { items: { properties: { tool: { enum: string[] } } } } }).actions.items.properties.tool.enum;
/** Runs in short steps until `done`, at most `seconds` of island time. */
async function runUntil(c: RunController, done: () => boolean, seconds: number): Promise<void> {
  const end = c.world.t + seconds;
  while (!done() && c.world.t < end && c.status === 'running') await runFor(c, 0.5);
}

describe('one end-of-day call as an agent falls asleep at night', { timeout: 120_000 }, () => {
  it('falling asleep at night brings exactly one end-of-day call, then none until morning', async () => {
    const p = new Policy(SLEEP);
    const { c, store, feed } = make(config(), p, { day: 1, hour: 21 });
    const clock = c.world.clock;
    const dawn = clock.tAt(2, 6, 0);
    c.start();
    await runFor(c, dawn - c.world.t - 1, 120_000);                 // to 05:59 and a bit (the night is skipped, Task 2.7: to 06:00)
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
    expect(p.calls).toHaveLength(2);                                // the sleep asked at 21:00, then its end-of-day call
    const evening = p.endOfDayCalls();
    expect(evening).toEqual([p.calls[1]]);
    const asked = askedOf(evening[0]);
    expect(asked.endsWith(`\n${endOfDayBlock(['write_notebook'])}`)).toBe(true);   // Smarter agents off: no plan_day
    // Ruling MF: where it lay down, in the words its sleep began with, under its results.
    expect(asked).toMatch(/\n- sleep: You lie down in (?:your bed|bed#\d+) and fall asleep\.\n/);
    // Ruling ML: no "Busy: sleeping" line, which would name `wait` and say a lasting action stops the sleep.
    expect(asked).not.toContain('\nBusy: ');
    // The owner's feed says where too, once, as it lies down, in plain words with no id (fix round 1, minor 5).
    // Stage 3 (the lane merge): every agent has its own house and bed, so Red sleeps in its own (no longer the one bed of
    // the Full island's house).
    expect(feed.filter((f) => f.agentId === 'agent-1' && f.text.startsWith('sleep: '))).toEqual([
      expect.objectContaining({ kind: 'action', text: 'sleep: in their own bed.' }),
    ]);

    const ds = decisions(store);
    expect(ds.map((d) => d.endOfDay === true)).toEqual([false, true]);
    expect(ds[1].observation).toBe(asked);
    expect(actions(store, 'write_notebook')).toEqual([expect.objectContaining({ ok: true, decisionT: ds[1].t })]);
    const calls = readCalls(store.dir);
    expect(calls.map((x) => [x.purpose, x.t])).toEqual([['decision', ds[0].t], ['end_of_day', ds[1].t]]);

    await runUntil(c, () => decisions(store).length > 2, 20);       // 06:00: it wakes, and is asked as any morning
    expect(body(c).sleep).toBeNull();
    expect(p.calls).toHaveLength(3);
    expect(isEndOfDay(p.calls[2])).toBe(false);
    expect(decisions(store)[2].endOfDay).toBeUndefined();
  });

  it('it is asked in the agent\'s own answer form, so the prompt cache holds (Ruling MK): the same system prompt and schema as its other turns', async () => {
    const p = new Policy(SLEEP);
    const smarter = { on: true, dayPlans: true, thinkBack: false, remember: true };
    const { c } = make(config({}, { smarter }), p, { day: 1, hour: 21 });
    c.start();
    await runFor(c, 150);
    const [evening] = p.endOfDayCalls();
    expect(evening).toBeDefined();
    expect(evening.schema).toEqual(p.calls[0].schema);
    expect(evening.system).toBe(p.calls[0].system);
    expect(toolNamesOf(evening)).toContain('go_to');                // the form offers every tool; the block and the refusal enforce
    expect(askedOf(evening).endsWith(`\n${endOfDayBlock(['write_notebook', 'plan_day'])}`)).toBe(true);
  });

  it('it may write more than an ordinary turn: a notebook, a plan and a note fit (whole-branch review agents I3)', async () => {
    const p = new Policy(SLEEP);
    const { c } = make(config(), p, { day: 1, hour: 21 });
    c.start();
    await runFor(c, 150);
    const [evening] = p.endOfDayCalls();
    expect(evening).toBeDefined();
    expect(p.calls.filter((x) => !isEndOfDay(x)).map((x) => x.maxOutputTokens)).toEqual([OUTPUT_TOKENS.off]);
    expect(evening.maxOutputTokens).toBe(END_OF_DAY_OUTPUT_TOKENS.off);
  });

  it('an end-of-day answer applied after the agent woke runs as an ordinary decision (fix round 1, minor 7)', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const p = new Policy(SLEEP, () => [call('go_to', { target: 'pond' })], 0, hold);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    c.start();
    await runUntil(c, () => p.endOfDayCalls().length > 0, 120);
    expect(wake(body(c), 'Something woke you.')).toBe(true);       // woken while its answer is out
    release();
    await runFor(c, 10);
    expect(decisions(store)[1]).toMatchObject({ endOfDay: true });
    expect(actions(store, 'go_to').filter((e) => !e.ok)).toEqual([]);   // not refused: it is awake now
    expect(c.liveState().agents[0].doing).toMatch(/^walking to /);
    expect(body(c).sleep).toBeNull();
  });

  it('its live card says so while its end-of-day call is out', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const p = new Policy(SLEEP, NOTE, 0, hold);
    const { c } = make(config(), p, { day: 1, hour: 21 });
    c.start();
    await runUntil(c, () => p.endOfDayCalls().length > 0, 120);
    await runFor(c, 10);                                            // island time waits for its answer
    expect(p.endOfDayCalls()).toHaveLength(1);
    expect(c.liveState().agents[0]).toMatchObject({ state: 'asleep', thinkingBack: true });
    release();
    await runFor(c, 20);
    expect(c.liveState().agents[0].thinkingBack).toBeUndefined();
    expect(c.liveState().agents[0].state).toBe('asleep');
  });

  it('it happens whatever the Smarter switch says: on with day plans, plan_day is offered and a plan for tomorrow lands', async () => {
    const PLAN = { blocks: [{ from: '08:00', to: '10:00', place: 'pond', group: 'Food and survival' }] };
    const p = new Policy(SLEEP, () => [call('plan_day', PLAN)]);
    const smarter = { on: true, dayPlans: true, thinkBack: true, remember: true };
    const { c, store } = make(config({}, { smarter }), p, { day: 1, hour: 21 });
    c.start();
    await runFor(c, 150);
    expect(p.endOfDayCalls()).toHaveLength(1);
    const [evening] = p.endOfDayCalls();
    expect(askedOf(evening).endsWith(`\n${endOfDayBlock(['write_notebook', 'plan_day'])}`)).toBe(true);
    // Its activities are all of its own tools' groups, not only the two it may use now.
    expect(actions(store, 'plan_day')).toEqual([expect.objectContaining({ ok: true, message: 'Your day plan: 08:00–10:00, Food and survival, at the pond.' })]);
    const plans = eventsOf(store).filter((e): e is Of<'day_plan'> => e.type === 'day_plan');
    expect(plans.map((e) => [e.agentId, e.blocks.map((b) => [b.from, b.to, b.place])])).toEqual([['agent-1', [['08:00', '10:00', 'pond']]]]);
    expect(eventsOf(store).filter((e) => e.type === 'think_back')).toEqual([]);
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
  });

  it('the end-of-day call offers note_about in a run with two agents (Task 4.4)', async () => {
    const other = (id: AgentId): string => (id === 'agent-1' ? 'Blue' : 'Red');
    const p = new Policy(SLEEP, (id) => [call('note_about', { agent: other(id), text: `${other(id)} slept near me.` })]);
    const { c, store } = make(config({}, {}, 2), p, { day: 1, hour: 21 });
    c.start();
    await runUntil(c, () => p.endOfDayCalls().length >= 2 && actions(store, 'note_about').length >= 2, 300);
    const evenings = p.endOfDayCalls();
    expect(evenings).toHaveLength(2);
    for (const e of evenings) expect(askedOf(e).endsWith(`\n${endOfDayBlock(['write_notebook', 'note_about'])}`)).toBe(true);
    expect(actions(store, 'note_about').map((a) => [a.agentId, a.ok, a.message]).sort()).toEqual([
      ['agent-1', true, 'Your note about Blue now reads: "Blue slept near me.".'],
      ['agent-2', true, 'Your note about Red now reads: "Red slept near me.".'],
    ]);
    expect(eventsOf(store).filter((e) => e.type === 'person_note')).toHaveLength(2);
    expect(body(c, 'agent-1').sleep).toMatchObject({ kind: 'night' });   // writing it didn't end the sleep
    expect(body(c, 'agent-2').sleep).toMatchObject({ kind: 'night' });
  });

  it('woken at 01:00 and asleep again the same night: no second call; a nap by day: no call', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const clock = c.world.clock;
    c.start();
    await runFor(c, clock.tAt(2, 1, 0) - c.world.t, 120_000);
    expect(p.endOfDayCalls()).toHaveLength(1);
    expect(wake(body(c), 'Something woke you.')).toBe(true);
    await runFor(c, 150);                                           // asked, it lies down again
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
    expect(p.calls).toHaveLength(3);
    expect(p.endOfDayCalls()).toHaveLength(1);
    expect(decisions(store)[2].observation).toContain('sleep: Something woke you.');

    const q = new Policy(SLEEP);
    const day = make(config(), q, { day: 1, hour: 10 });
    body(day.c).vitals!.energy = 50;                                // tired, so it may nap by day (Task 2.5)
    day.c.start();
    await runFor(day.c, 100);
    expect(body(day.c).sleep).toMatchObject({ kind: 'nap' });
    expect(q.calls).toHaveLength(1);
    expect(q.endOfDayCalls()).toEqual([]);
  });

  it('a nap that runs into bedtime becomes the night\'s sleep, and brings its one call', async () => {
    const p = new Policy(SLEEP);
    const { c } = make(config(), p, { day: 1, hour: 18 });
    body(c).vitals!.energy = 5;
    c.start();
    await runFor(c, 60);                                            // a nap from about 18:00
    expect(body(c).sleep).toMatchObject({ kind: 'nap' });
    expect(p.endOfDayCalls()).toEqual([]);
    await runFor(c, c.world.clock.tAt(1, 20, 0) - c.world.t);       // 19:00 came: the nap is the night's sleep now
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
    expect(p.endOfDayCalls()).toHaveLength(1);
    expect(p.calls).toHaveLength(2);
  });

  it('an answer naming another tool is refused and the sleep goes on; the refusal waits for the morning', async () => {
    const p = new Policy(SLEEP, () => [call('go_to', { target: 'pond' }), call('stop'), call('write_notebook', { text: 'Day 1: done.' })]);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const clock = c.world.clock;
    c.start();
    await runFor(c, 150);
    expect(p.endOfDayCalls()).toHaveLength(1);
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
    const evening = decisions(store)[1];
    const refusal = endOfDayRefusal(['write_notebook']);
    expect([...actions(store, 'go_to'), ...actions(store, 'stop')]).toEqual([
      expect.objectContaining({ ok: false, message: refusal, decisionT: evening.t }),
      expect.objectContaining({ ok: false, message: refusal, decisionT: evening.t }),
    ]);
    expect(actions(store, 'write_notebook')).toEqual([expect.objectContaining({ ok: true })]);
    await runFor(c, clock.tAt(2, 6, 0) - c.world.t + 15, 120_000);  // the morning
    expect(p.calls).toHaveLength(3);
    const morning = decisions(store)[2].observation;
    expect(morning).toContain(`\n- go_to: ${refusal}\n`);
    expect(morning).toContain(`\n- stop: ${refusal}\n`);
    expect(morning).toContain('sleep: You woke up in the morning after sleeping');
  });

  it('the owner\'s words to a sleeper wait for its morning (Ruling GU), not its end-of-day call', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const clock = c.world.clock;
    c.start();
    await runUntil(c, () => !!body(c).sleep, 120);
    expect(p.endOfDayCalls()).toEqual([]);                          // lying down: its end-of-day call comes at its next turn
    expect(c.sendMessage('agent-1', 'Sleep well, Red').ok).toBe(true);
    await runFor(c, 30);
    expect(p.endOfDayCalls()).toHaveLength(1);
    expect(decisions(store)[1].observation).not.toContain('Sleep well');
    await runFor(c, clock.tAt(2, 6, 0) - c.world.t + 15, 120_000);
    expect(decisions(store)[2].observation).toContain('A voice only you can hear says: "Sleep well, Red"');
  });

  it('a message read this evening shows in the end-of-day observation, and the waiting one does not (Ruling MZ)', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    expect(c.sendMessage('agent-1', 'Dream well').ok).toBe(true);
    c.start();
    await runUntil(c, () => !!body(c).sleep, 120);
    expect(c.sendMessage('agent-1', 'Still waiting').ok).toBe(true);
    await runFor(c, 30);
    const eod = decisions(store).find((d) => d.endOfDay)!.observation;
    expect(eod).toMatch(/MESSAGES FROM THE SKY \(today\):\n- 21:\d\d A voice only you can hear says: "Dream well"/);
    expect(eod).not.toContain('Still waiting');
  });

  it('its cost counts like a decision; a limit already reached pauses before the ask', async () => {
    const p = new Policy(SLEEP, NOTE, 0.01);
    const one = make(config(), p, { day: 1, hour: 21 });
    one.c.start();
    await runFor(one.c, 150);
    one.c.pause('user');
    expect(p.calls).toHaveLength(2);
    const evening = decisions(one.store)[1];
    expect(evening).toMatchObject({ endOfDay: true, costUsd: 0.01 });
    expect(one.store.meta.costUsd).toBeCloseTo(0.02, 9);
    expect(one.store.meta.agentCostUsd!['agent-1']).toBeCloseTo(0.02, 9);

    const q = new Policy(SLEEP, NOTE, 0.01);
    const two = make(config(), q, { day: 1, hour: 21 });
    two.c.start();
    await runFor(two.c, 6);                                         // the sleep at 21:00 is applied: $0.01 spent
    expect(two.store.meta.costUsd).toBeCloseTo(0.01, 9);
    two.c.setSpendingLimit(0.01);
    await runFor(two.c, 120);
    expect(body(two.c).sleep).toMatchObject({ kind: 'night' });     // it lay down, and was not asked
    expect(two.c.status).toBe('paused');
    expect(two.store.meta.pauseReason).toBe('spending_limit');
    expect(q.endOfDayCalls()).toEqual([]);
  });

  it('thinking back no longer runs: a config with it ticked logs no think_back and island time never waits on one', async () => {
    const p = new Policy(() => [call('look_around')]);
    const smarter = { on: true, dayPlans: false, thinkBack: true, remember: false };
    const { c, store } = make(config({}, { vitals: { ...fullWorld(1).vitals, sleep: false }, smarter }, 2), p);
    c.start();
    await runFor(c, 1250, 60_000);                                  // past island midnight (1,200 s), where it used to happen
    expect(c.world.t).toBeGreaterThan(1249);
    expect(eventsOf(store).filter((e) => e.type === 'think_back')).toEqual([]);
    expect(p.calls.some((x) => isThinkBackSchema(x.schema))).toBe(false);
    expect(new Set(readCalls(store.dir).map((x) => x.purpose))).toEqual(new Set(['decision']));
    expect(c.liveState().agents.map((a) => a.thinkingBack)).toEqual([undefined, undefined]);
    c.pause('user');
    expect(store.latestSnapshot()!.extra.smarter).toBeUndefined();  // thinking back alone keeps no memories
  });

  it('a reset clears the nightly counter: life 2\'s first night sleep gets its call, within the same night', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config({ resetEveryHours: 1150 / 3600 }), p, { day: 1, hour: 21 });   // a reset at 1,150 s: 23:20
    c.start();
    await runFor(c, 1300 - c.world.t, 60_000);
    const evenings = decisions(store).filter((d) => d.endOfDay);
    expect(evenings.map((d) => [d.life, c.world.clock.nightOf(d.t)])).toEqual([[1, 1], [2, 1]]);
    expect(p.endOfDayCalls()).toHaveLength(2);
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
  });

  it('an answer that can\'t be used still uses up the night: the turn is skipped, and nothing more is asked until morning', async () => {
    const p = new Policy(SLEEP, () => 'nope');                      // no JSON, even after its one repair
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const clock = c.world.clock;
    c.start();
    await runFor(c, 150);
    expect(p.endOfDayCalls()).toHaveLength(2);                      // the end-of-day call and its one repair
    expect(decisions(store)[1]).toMatchObject({ endOfDay: true, skipped: true, decision: null });
    const asked = p.calls.length;                                   // those two and the sleep
    expect(asked).toBe(3);
    expect(readCalls(store.dir).map((x) => x.purpose)).toEqual(['decision', 'end_of_day', 'end_of_day']);
    await runFor(c, clock.tAt(2, 6, 0) - c.world.t - 1, 120_000);
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
    expect(p.calls).toHaveLength(asked);
  });

  it('a pause while its end-of-day call is out, then a resume: it is asked once again, with its lie-down line once and no second feed line', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const p = new Policy(SLEEP, NOTE, 0, hold);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const clock = c.world.clock;
    c.start();
    await runUntil(c, () => p.endOfDayCalls().length > 0, 120);
    const before = askedOf(p.endOfDayCalls()[0]);
    c.pause('user');                                                // saved with the turn not asked yet (Task 2.3)
    const snap = store.latestSnapshot()!;
    expect((snap.extra.turns as TurnsState).endOfDayNight).toEqual({});
    const q = new Policy(SLEEP);
    const again = new RunController(store.config, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => q, snapshot: snap });
    const feed: FeedItem[] = [];
    again.on((e) => { if (e.type === 'feed') feed.push(e.item); });
    again.start();
    await runFor(again, 60);
    expect(q.calls).toHaveLength(1);
    expect(q.endOfDayCalls()).toHaveLength(1);
    const asked = askedOf(q.calls[0]);
    const lay = /\n- (sleep: You lie down in (?:your bed|bed#\d+) and fall asleep\.)\n/.exec(before)![1];
    expect(asked.split(`- ${lay}\n`)).toHaveLength(2);              // once, as before the pause, never "You are asleep."
    expect(asked).not.toContain('You are asleep.');
    expect(feed.filter((f) => f.text.startsWith('sleep: '))).toEqual([]);   // the restored sleeper is not announced again
    expect(decisions(store).filter((d) => d.endOfDay)).toHaveLength(1);
    await runFor(again, clock.tAt(2, 6, 0) - again.world.t - 1, 120_000);
    expect(q.calls).toHaveLength(1);
    release();                                                      // the first run's held answer settles, unused
  });

  it('a resumed sleeper is not asked again: the night it had its call is saved', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    c.start();
    await runFor(c, 150);
    expect(p.endOfDayCalls()).toHaveLength(1);
    c.pause('user');
    const snap = store.latestSnapshot()!;
    expect((snap.extra.turns as TurnsState).endOfDayNight).toEqual({ 'agent-1': 1 });
    const q = new Policy(SLEEP);
    const again = new RunController(store.config, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => q, snapshot: snap });
    again.start();
    await runFor(again, 300);                                       // still the night
    expect(again.world.agents.get('agent-1')!.sleep).toMatchObject({ kind: 'night' });
    expect(q.calls).toEqual([]);
  });
});
