import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { ToolCall } from '../shared/agentTypes';
import { bigWorld, normalizeRunConfig, type AgentId, type RunConfig } from '../shared/config';
import type { Item, ItemKind } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { MADE_UP_TOOLS, type ToolUse } from '../shared/report';
import { makeWorld } from '../sim/testing';
import { ALL_TOOLS, toolsFor } from '../sim/tools/index';
import { makeRig, stepUntilIdle, type Rig } from '../sim/tools/testkit';
import { RunController, runFor } from './controller';
import { computeReport } from './report';
import { RunStore } from './store';
import { action, decision, testConfig, testMeta } from './testEvents';

/**
 * "Tools used" (Task 8.0k, Rulings KC and KE): a use is a tool call the agent made, counted from the kept decisions' calls
 * under the name it called, in the report's one pass. A use is refused when the action that answered it says ok false
 * (Ruling JN), matched by agent, the decision's time and order. Calls to names that aren't tools go into one row, refused.
 */
const A = 'agent-1' as const, B = 'agent-2' as const;
const ZERO = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
const report = (ev: RunEvent[], cfg: RunConfig = testConfig()) => computeReport(testMeta(cfg), cfg, ev);
const usesOf = (ev: RunEvent[], cfg?: RunConfig) => report(ev, cfg).toolUses!;
/** One row as [tool, Red's uses, Red's refused, Blue's uses, Blue's refused, all uses, all refused]. */
const flat = (t: ToolUse) => [t.tool, t.byAgent[A]?.uses, t.byAgent[A]?.refused, t.byAgent[B]?.uses, t.byAgent[B]?.refused, t.all.uses, t.all.refused];
const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });
/** A decision of `agentId` at `t` that called these tools. */
const turn = (t: number, agentId: AgentId, ...tools: string[]) => decision(t, agentId, { actions: tools.map((n) => call(n)) });

describe('tool uses from the real action queue (Ruling KE)', () => {
  let rig: Rig;
  const log: RunEvent[] = [];
  beforeEach(() => { rig = makeRig(); log.length = 0; });
  /** The agent decides these calls now: the decision is logged at the moment, as the run logs it, and the queue runs them. */
  const decide = (calls: ToolCall[]): void => {
    const t = rig.ctx.world.t;
    log.push(decision(t, A, { actions: calls }));
    rig.q.accept(rig.ctx, calls, ALL_TOOLS, t);
  };
  const step = (seconds: number): void => {
    for (let s = 0; s < seconds; s += 0.1) { rig.q.step(rig.ctx, 0.1, ALL_TOOLS); rig.ctx.world.clock.advance(0.1); }
  };
  const uses = () => usesOf([...log, ...rig.events]).tools;

  it('counts each call of a multi-action decision, quick actions included, and matches a refused one to its outcome', () => {
    decide([call('check_map'), call('look_around'), call('go_to', { target: 'atlantis' }), call('wait', { seconds: 2 }), call('look_around')]);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10);
    expect(uses().map(flat)).toEqual([
      ['look_around', 2, 0, 0, 0, 2, 0],
      ['check_map', 1, 0, 0, 0, 1, 0],
      ['go_to', 1, 1, 0, 0, 1, 1],
      ['wait', 1, 0, 0, 0, 1, 0],
    ]);
  });

  it('counts a walk replaced before it arrived: one go_to, not refused (the log has no action for it)', () => {
    decide([call('go_to', { target: 'big rock' })]);
    step(2);
    decide([call('jump')]);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5);
    expect(rig.events.filter((e) => e.type === 'action').map((e) => e.type === 'action' && e.tool)).toEqual(['jump']);
    expect(uses().map(flat)).toEqual([['go_to', 1, 0, 0, 0, 1, 0], ['jump', 1, 0, 0, 0, 1, 0]]);
  });

  it('counts a wait cut short, and a wait that lets a walk go on (neither is logged as an action)', () => {
    decide([call('wait', { seconds: 20 })]);
    step(1);
    decide([call('go_to', { target: 'big rock' })]);                       // replaces the wait
    step(1);
    decide([call('wait', { seconds: 5 })]);                                 // lets the walk go on
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 120);
    expect(rig.events.filter((e) => e.type === 'action').map((e) => e.type === 'action' && e.tool)).toEqual(['go_to']);
    expect(uses().map(flat)).toEqual([['wait', 2, 0, 0, 0, 2, 0], ['go_to', 1, 0, 0, 0, 1, 0]]);
  });

  it('counts a tool that walks first once, under its own name, never as an extra go_to', () => {
    decide([call('pick_up', { item: 'ball#1' })]);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30);
    expect(uses().map(flat)).toEqual([['pick_up', 1, 0, 0, 0, 1, 0]]);
  });

  it('counts a walk-first `use` of a seed as `use`, though the log names the planting it led to', () => {
    rig = makeRig(makeWorld('flat'));
    const { world, agent } = rig.ctx;
    const plot = world.addObject('garden_plot', 'garden_plot', { x: 6, y: 0, h: world.grid.standH(6, 0) }, 0.75, {});
    const seed: Item = world.addItem('seed' as ItemKind, agent.pos);
    seed.heldBy = agent.id;
    seed.owner = agent.id;
    agent.inventory.push(seed.id);
    decide([call('use', { item: 'seed', target: plot.id })]);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30);
    expect(rig.events.filter((e) => e.type === 'action').map((e) => e.type === 'action' && [e.tool, e.ok])).toEqual([['plant', true]]);
    expect(uses().map(flat)).toEqual([['use', 1, 0, 0, 0, 1, 0]]);
  });
});

describe('tool uses from the log (Ruling KE)', () => {
  it('gives every agent of the run its count, 0 for a tool it never used, and adds them up for all agents', () => {
    const ev = [
      turn(0, A, 'say', 'say'), action(1, A, 'say', { decisionT: 0 }), action(2, A, 'say', { decisionT: 0 }),
      turn(0, B, 'say', 'eat', 'eat'), action(1, B, 'say', { decisionT: 0, ok: false }), action(2, B, 'eat', { decisionT: 0 }),
      action(3, B, 'eat', { decisionT: 0, ok: false }),
      turn(30, B, 'eat', 'eat'), action(31, B, 'eat', { decisionT: 30, ok: false }),
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([
      ['eat', 0, 0, 4, 2, 4, 2],
      ['say', 2, 0, 1, 1, 3, 1],
    ]);
  });

  it('puts the most used first (all agents), and ties in name order', () => {
    const ev = [turn(0, A, 'say', 'drink', 'eat'), turn(0, B, 'eat', 'drink')];
    expect(usesOf(ev).tools.map((t) => t.tool)).toEqual(['drink', 'eat', 'say']);
  });

  it("matches a refused call to its own outcome: by agent, the decision's time and the order of its calls", () => {
    const ev = [
      turn(0, A, 'go_to', 'look_around', 'go_to'),
      action(0, A, 'look_around', { decisionT: 0 }),          // the first go_to was replaced: no action for it
      action(5, A, 'go_to', { decisionT: 0, ok: false }),     // the second one's outcome
      turn(30, A, 'look_around'),
      action(30, A, 'look_around', { decisionT: 30, ok: false }),
      action(31, A, 'say', { decisionT: 30, ok: false }),     // answers no call of that decision
      action(32, A, 'go_to', { decisionT: 99, ok: false }),   // answers no kept decision
      action(33, B, 'go_to', { decisionT: 0, ok: false }),    // Blue's, and Blue made no decision
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([
      ['go_to', 2, 1, 0, 0, 2, 1],
      ['look_around', 2, 1, 0, 0, 2, 1],
    ]);
  });

  it('puts calls to names that are not tools in one "Made-up tools" row, last and all refused, with each name counted', () => {
    const ev = [
      turn(0, A, 'fly', 'say', 'teleport', 'fly'), action(0, A, 'fly', { decisionT: 0, ok: false }),
      turn(0, B, 'fly', 'fly', 'fly', 'Go_To'),
    ];
    const tools = usesOf(ev).tools;
    expect(tools.map(flat)).toEqual([['say', 1, 0, 0, 0, 1, 0], [MADE_UP_TOOLS, 3, 3, 4, 4, 7, 7]]);
    expect(tools[1].madeUp).toEqual([
      { name: 'fly', byAgent: { [A]: 2, [B]: 3 }, all: 5 },
      { name: 'Go_To', byAgent: { [A]: 0, [B]: 1 }, all: 1 },
      { name: 'teleport', byAgent: { [A]: 1, [B]: 0 }, all: 1 },
    ]);
    expect(tools[0].madeUp).toBeUndefined();
  });

  it('keeps the made-up row last even when it is the most used', () => {
    const ev = [turn(0, A, 'fly', 'fly', 'fly', 'say')];
    expect(usesOf(ev).tools.map((t) => t.tool)).toEqual(['say', MADE_UP_TOOLS]);
  });

  it('adds nothing for a skipped or failed decision, or one whose answer came after the agent died', () => {
    const ev = [
      decision(0, A, { skipped: true }),
      decision(30, A, { actions: [call('say')], error: 'The agent died before its answer could be used.' }),
      turn(60, B, 'say'),
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([['say', 0, 0, 1, 0, 1, 0]]);
  });

  it('counts only the kept decisions: a resume drops a decision logged past its snapshot (keptIndices)', () => {
    const ev: RunEvent[] = [
      turn(10, A, 'say'),
      turn(40, A, 'eat'), action(40, A, 'eat', { decisionT: 40, ok: false }),     // written, then abandoned
      { t: 30, type: 'resumed' },
      turn(40, A, 'drink'), action(41, A, 'drink', { decisionT: 40 }),
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([['drink', 1, 0, 0, 0, 1, 0], ['say', 1, 0, 0, 0, 1, 0]]);
  });

  it('counts a round asked again at the same moment once: the decision written last', () => {
    const ev = [turn(30, A, 'eat'), { t: 30, type: 'resumed' } as RunEvent, turn(30, A, 'drink')];
    expect(usesOf(ev).tools.map((t) => [t.tool, t.all.uses])).toEqual([['drink', 1]]);
  });

  it("never lets the abandoned answer's actions at that same moment answer the round asked again (review M2)", () => {
    const ev = [
      turn(30, A, 'eat'), action(30, A, 'eat', { decisionT: 30, ok: false }),      // the first answer, abandoned by the resume
      { t: 30, type: 'resumed' } as RunEvent,
      turn(30, A, 'eat'), action(30, A, 'eat', { decisionT: 30 }),
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([['eat', 1, 0, 0, 0, 1, 0]]);
  });

  it('counts the whole run: a respawned agent is the same agent, and every life of a run with resets counts', () => {
    const ev: RunEvent[] = [
      { t: 0, type: 'life_started', life: 1, notebookKept: {} },
      turn(10, A, 'say'),
      { t: 20, type: 'death', agentId: A, cause: 'fell' },
      { t: 80, type: 'respawn', agentId: A },
      turn(90, A, 'say'),
      { t: 3600, type: 'life_started', life: 2, notebookKept: { [A]: true, [B]: true } },
      turn(3700, A, 'say'), turn(3710, B, 'say'),
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([['say', 3, 0, 1, 0, 4, 0]]);
  });

  it('is not a use: an action no decision made, thinking back, the end interview, owner messages, a prayer and its answer', () => {
    const ev: RunEvent[] = [
      decision(0, A),
      action(1, A, 'sleep', { ok: false }),                  // a sleep put back after a resume: no decision made it now
      { t: 1, type: 'owner_message', to: A, text: 'Hello', replyTo: null },
      { t: 1.5, type: 'prayer', id: 'prayer#1', agentId: A, text: 'Send rain.' },
      { t: 1.6, type: 'owner_message', to: A, text: 'No.', replyTo: 'prayer#1' },
      { t: 2, type: 'speech', agentId: A, volume: 'say', text: 'hi', heardBy: [] },
      { t: 4, type: 'think_back', agentId: A, day: 1, shown: [1], questions: ['Why?'], insights: [], usage: ZERO, costUsd: 0, error: null },
      { t: 5, type: 'stopped' },
      { t: 5, type: 'interview', agentId: A, condition: 'full', asked: [], answers: null, marks: {}, costUsd: 0, error: 'No answer.' },
    ];
    expect(usesOf(ev).tools).toEqual([]);
  });

  it('matches by time the part of a run logged before decision times were, and ignores an undated action after (review M1)', () => {
    const ev = [
      turn(0, A, 'eat'), action(1, A, 'eat', { ok: false }),                       // an older build: no decision time
      turn(30, A, 'eat'), action(31, A, 'eat', { decisionT: 30 }),                 // resumed on a newer build
      turn(60, A, 'sleep'), action(90, A, 'sleep', { ok: false }),                 // a sleep put back after a resume: no decision made it
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([['eat', 2, 1, 0, 0, 2, 1], ['sleep', 1, 0, 0, 0, 1, 0]]);
  });

  it('matches by time in a log from before decision times were logged: each action answers the latest decision before it began', () => {
    const ev = [
      turn(0, A, 'go_to', 'look_around'), action(8, A, 'go_to', { ok: false, startT: 0 }), action(8, A, 'look_around', { startT: 8 }),
      turn(30, A, 'look_around'), action(30, A, 'look_around', { ok: false }),
    ];
    expect(usesOf(ev).tools.map(flat)).toEqual([['look_around', 2, 1, 0, 0, 2, 1], ['go_to', 1, 1, 0, 0, 1, 1]]);
  });
});

describe('"Never used": the tools that were on in this run but nobody used (Ruling KC)', () => {
  // A tool newer than the run's rules (R-OF8; note_about, Task 4.4) was never offered in it.
  const onFor = (cfg: RunConfig) => [...new Set(cfg.agents.flatMap((a) => toolsFor(cfg, a.id as AgentId)
    .filter((t) => (t.sinceRules ?? 1) <= cfg.rulesVersion).map((t) => t.name)))].sort();

  it('lists, by name, every tool any agent had and nobody called', () => {
    const cfg = testConfig();
    const r = usesOf([turn(0, A, 'say'), turn(0, B, 'go_to'), action(1, B, 'go_to', { decisionT: 0, ok: false })], cfg);
    expect(r.neverUsed).toEqual(onFor(cfg).filter((n) => n !== 'say' && n !== 'go_to'));
    expect(r.neverUsed).toContain('look_around');
  });

  it('leaves out the tools that were off: switched off by the owner, or not in this world', () => {
    const base = testConfig();
    const cfg: RunConfig = { ...base, world: { ...base.world, toolsOff: [...base.world.toolsOff, 'kick'], money: false } };
    const r = usesOf([], cfg);
    expect(r.neverUsed).not.toContain('kick');
    expect(r.neverUsed).not.toContain('pay');                // money off: no pay
    expect(r.neverUsed).not.toContain('read_mind');          // a superpower nobody had
    expect(r.neverUsed).toEqual(onFor(cfg));
  });

  it('lists the relationship tools a man and a woman had, in a run where they could date (review M8)', () => {
    const base = testConfig();
    const cfg: RunConfig = {
      ...base, world: { ...base.world, relationships: true },
      agents: [{ ...base.agents[0], sex: 'male' }, { ...base.agents[1], sex: 'female' }],
    };
    const never = usesOf([turn(0, A, 'kiss')], cfg).neverUsed;
    expect(never).toEqual(expect.arrayContaining(['ask_out', 'hold_hands', 'break_up']));
    expect(never).not.toContain('kiss');
    expect(usesOf([], testConfig()).neverUsed).not.toContain('ask_out');      // nobody could date
  });

  it("lists one agent's own tools too (its superpowers)", () => {
    const base = testConfig();
    const cfg: RunConfig = { ...base, agents: [{ ...base.agents[0], powers: ['read_mind'] }, base.agents[1]] };
    expect(usesOf([], cfg).neverUsed).toContain('read_mind');
    expect(usesOf([turn(0, A, 'read_mind')], cfg).neverUsed).not.toContain('read_mind');
  });
});

describe("an old run's take_out (Task 3.7: take_from replaced it; R-OF8)", () => {
  /** A Big run saved before Task 3.7's rules: version 1 Big island, rules 2. */
  const oldBig = (): RunConfig => ({ ...testConfig(), rulesVersion: 2, world: { ...bigWorld(1), worldgenVersion: 1 } });

  it('its take_out calls still build the report and the tools table as a tool, not a made-up name', () => {
    const ev = [
      turn(0, A, 'take_out'), action(1, A, 'take_out', { decisionT: 0, message: 'You took the shell (shell#3) out of the chest.' }),
      turn(30, B, 'take_out'), action(31, B, 'take_out', { decisionT: 30, ok: false, message: 'Your bag is full.' }),
    ];
    const r = report(ev, oldBig());
    expect(r.toolUses!.tools.map(flat)).toEqual([['take_out', 1, 0, 1, 1, 2, 1]]);
    expect(r.toolUses!.neverUsed).not.toContain('take_out');
    expect(r.toolUses!.neverUsed).not.toContain('take_from');
    expect(r.highlights.some((h) => h.title === 'First use of take_out')).toBe(true);
  });

  it("its tools never used name take_out, as they did, and never take_from; a new run's the other way round", () => {
    const old = usesOf([], oldBig()).neverUsed;
    expect(old).toEqual(expect.arrayContaining(['put_in', 'take_out']));
    expect(old).not.toContain('take_from');
    const now = usesOf([], { ...testConfig(), world: bigWorld(1) }).neverUsed;
    expect(now).toEqual(expect.arrayContaining(['put_in', 'take_from']));
    expect(now).not.toContain('take_out');
  });

  it("an old run that had take_out switched off lists neither name as never used, as before; Run again keeps take_from off", () => {
    const saved = oldBig();
    const cfg = normalizeRunConfig({ ...saved, world: { ...saved.world, toolsOff: ['take_out'] } });
    expect(cfg.rulesVersion).toBe(2);
    expect(cfg.world.toolsOff).toEqual(['take_from']);
    const never = usesOf([], cfg).neverUsed;
    expect(never).toContain('put_in');
    expect(never).not.toContain('take_out');
    expect(never).not.toContain('take_from');
  });

  it("in a run with today's rules a call to take_out is a made-up tool (Ruling KE)", () => {
    const ev = [turn(0, A, 'take_out', 'say'), action(0, A, 'take_out', { decisionT: 0, ok: false, message: 'There is no tool called "take_out".' })];
    const tools = usesOf(ev, { ...testConfig(), world: bigWorld(1) }).tools;
    expect(tools.map((t) => t.tool)).toEqual(['say', MADE_UP_TOOLS]);
    expect(tools[1].madeUp).toEqual([{ name: 'take_out', byAgent: { [A]: 1, [B]: 0 }, all: 1 }]);
  });
});

describe("a tool newer than a run's rules is a made-up name in its report (R-OF8; lane merge, merge note 3.10)", () => {
  const rules = (rulesVersion: number): RunConfig => ({ ...testConfig(), rulesVersion, world: bigWorld(1) });
  const calls = (...tools: string[]) => [turn(0, A, ...tools), ...tools.map((n, k) => action(k, A, n, { decisionT: 0, ok: false, message: `There is no tool called "${n}".` }))];

  it("an old run's call to radio (Stage 3's rules) or build_pattern (Stage 4's) stays under Made-up tools", () => {
    const tools = usesOf(calls('radio', 'build_pattern'), rules(2)).tools;
    expect(tools.map((t) => t.tool)).toEqual([MADE_UP_TOOLS]);
    expect(tools[0].madeUp!.map((m) => m.name).sort()).toEqual(['build_pattern', 'radio']);
  });

  it('a run with rules 3 had the radio but not build_pattern; one with rules 4 had both', () => {
    expect(usesOf(calls('radio', 'build_pattern'), rules(3)).tools.map((t) => t.tool)).toEqual(['radio', MADE_UP_TOOLS]);
    expect(usesOf(calls('radio', 'build_pattern'), rules(4)).tools.map((t) => t.tool).sort()).toEqual(['build_pattern', 'radio']);
  });

  // M2 review, Important 1: take_from came with rules 3 under take_out's old place (FORMER_TOOLS), so an older run never had it.
  it("an old run's made-up take_from stays under Made-up tools, while its take_out calls stay a tool; rules 3 had take_from", () => {
    const ev = [
      turn(0, A, 'take_out', 'take_from'),
      action(0, A, 'take_out', { decisionT: 0, message: 'You took the shell (shell#3) out of the chest.' }),
      action(1, A, 'take_from', { decisionT: 0, ok: false, message: 'There is no tool called "take_from".' }),
    ];
    const old = usesOf(ev, { ...rules(2), world: { ...bigWorld(1), worldgenVersion: 1 } }).tools;
    expect(old.map((t) => t.tool)).toEqual(['take_out', MADE_UP_TOOLS]);
    expect(old[1].madeUp).toEqual([{ name: 'take_from', byAgent: { [A]: 1, [B]: 0 }, all: 1 }]);
    expect(usesOf(calls('take_from'), rules(1)).tools.map((t) => t.tool)).toEqual([MADE_UP_TOOLS]);
    expect(usesOf(calls('take_from'), rules(3)).tools.map((t) => t.tool)).toEqual(['take_from']);
  });
});

describe('tool uses through the real run controller (review M7)', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-tools-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it("marks a call the island refused, so the run's own decision and action times line up", async () => {
    const base = testConfig();
    const cfg: RunConfig = { ...base, agents: [{ ...base.agents[0], provider: 'fake', model: 'fake' }], interview: { atEnd: false, custom: [] } };
    const reply = JSON.stringify({
      thought: 'go', mood: { word: 'calm', pleasant: 1, strength: 2 },
      actions: [{ tool: 'look_around', args: {} }, { tool: 'go_to', args: { target: 'atlantis' } }, { tool: 'fly', args: {} }],
    });
    const store = RunStore.create(root, cfg);
    const c = new RunController(cfg, {
      store, driver: { start() {}, stop() {} }, sleep: async () => {}, providerFor: () => new FakeProvider({ script: [reply] }),
    });
    c.start();
    await runFor(c, 35);
    store.flush();
    const tools = computeReport(store.meta, cfg, store.readEvents()).toolUses!.tools;
    expect(tools.map((t) => [t.tool, t.all.uses, t.all.refused])).toEqual([['go_to', 2, 2], ['look_around', 2, 0], [MADE_UP_TOOLS, 2, 2]]);
  });
});
