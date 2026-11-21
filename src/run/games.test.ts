import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { IDLE_NUDGE } from '../sim/observe';
import type { Tag } from '../sim/tag';
import { executeCall, type ToolContext, type ToolDef, type ToolResult } from '../sim/tools/registry';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

// Task 7.2: the game of tag in a run (Snapshot.extra.tag, cleared by a reset), and what a resume does to a sitter or a hider.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-games-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const IT = `You're "it" in a game of tag.`;

/** Red and Blue on a 24-hour day (an island hour is an hour of the run), resetting every 15 minutes. */
function config(patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY } }),
    agents: ([0, 1] as const).map((i) => defaultAgent(i, 'fake', 'fake')),
    spendingLimitUsd: null, askMood: false, dayLengthMinutes: 1440, resetEveryHours: 0.25, lengthHours: 8, ...patch,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [LOOK] }), ...extra });
  return { c, store };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const ctxOf = (c: RunController, id: AgentId): ToolContext => inside<{ cfg: AgentConfig; ctx: ToolContext }[]>(c, 'agents').find((a) => a.cfg.id === id)!.ctx;
/** The agent's own tools (Task 7.6: each agent's list is its own). */
const toolsOf = (c: RunController, id: AgentId): ToolDef[] => inside<{ cfg: { id: AgentId }; tools: ToolDef[] }[]>(c, 'agents').find((a) => a.cfg.id === id)!.tools;
function call(c: RunController, id: AgentId, tool: string, args: Record<string, unknown>): ToolResult {
  const r = executeCall(ctxOf(c, id), { tool, args }, toolsOf(c, id));
  expect(r.ok, r.message).toBe(true);
  return r;
}
function beside(c: RunController, who: AgentId, by: AgentId): void {
  const b = c.world.agents.get(by)!;
  const x = b.pos.x + 0.8;
  c.world.agents.get(who)!.pos = { x, y: b.pos.y, h: c.world.grid.standH(x, b.pos.y) };
}
const observations = (store: RunStore, id: AgentId): string[] => {
  store.flush();
  return store.readEvents().filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision' && e.agentId === id).map((e) => e.observation);
};
const youLine = (obs: string) => obs.split('\n').find((l) => l.startsWith('YOU:'))!;

describe('tag in a run (Task 7.2)', { timeout: 120_000 }, () => {
  it('the one who is "it" reads so in its YOU line, and that survives a snapshot round-trip', async () => {
    const cfg = config({ resetEveryHours: null });
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 7);
    beside(c, 'agent-2', 'agent-1');
    call(c, 'agent-1', 'tag', { agent: 'Blue' });
    await runFor(c, 14);                                           // Stage 2 Task 2.3: Blue's turn of t = 15 is applied by 20
    expect(youLine(observations(store, 'agent-2').at(-1)!).endsWith(` ${IT}`)).toBe(true);
    expect(youLine(observations(store, 'agent-1').at(-1)!)).not.toContain(IT);
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    expect(snap.extra.tag).toMatchObject({ it: 'agent-2', by: 'agent-1' });
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    expect(inside<Tag>(again.c, 'tag').it(again.c.world.t, 3600)).toBe('agent-2');
    again.c.start();
    await runFor(again.c, 10);
    expect(youLine(observations(again.store, 'agent-2').at(-1)!).endsWith(` ${IT}`)).toBe(true);
  });

  it('a reset ends the game (Ruling AI)', async () => {
    const { c } = make(config());
    c.start();
    await runFor(c, 7);
    beside(c, 'agent-2', 'agent-1');
    call(c, 'agent-1', 'tag', { agent: 'Blue' });
    expect(inside<Tag>(c, 'tag').it(c.world.t, 3600)).toBe('agent-2');
    await runFor(c, 900);
    expect(c.liveState().life).toBe(2);
    expect(inside<Tag>(c, 'tag').it(c.world.t, 3600)).toBeNull();
    expect(inside<Tag>(c, 'tag').serialize()).toBeNull();
  });

  it('a sitter or a hider saved mid-activity resumes standing: the queue is not saved, so neither is the pose', async () => {
    const cfg = config({ resetEveryHours: null });
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 7);
    c.world.agents.get('agent-1')!.anim = 'sit';
    c.world.agents.get('agent-2')!.anim = 'crouch';
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    expect([again.c.world.agents.get('agent-1')!.anim, again.c.world.agents.get('agent-2')!.anim]).toEqual(['idle', 'idle']);
  });
});

describe('the idle nudge while sitting (Ruling GG)', { timeout: 120_000 }, () => {
  it('comes after 3 decisions of only waits even while the agent sits (busy with no end), as it never does during a timed activity', async () => {
    const reply = (tool: string, args: Record<string, unknown> = {}) => JSON.stringify({ thought: 'ok', actions: [{ tool, args }] });
    const cfg = config({ resetEveryHours: null, paceSeconds: 10 });
    const { c, store } = make(cfg, {
      providerFor: (a) => new FakeProvider({ script: a.id === 'agent-1' ? [reply('sit'), reply('wait', { seconds: 10 })] : [LOOK] }),
    });
    c.start();
    await runFor(c, 46);                                             // sit applied at 5; waits decided at 10, 20 and 30: 3 in a row by 40
    const seen = (t: number) => observations(store, 'agent-1')[t / 10];
    for (const t of [10, 20, 30, 40]) expect(seen(t), `t = ${t}`).toContain('\nBusy: sitting. ');
    for (const t of [10, 20, 30]) expect(seen(t), `t = ${t}`).not.toContain(IDLE_NUDGE);
    expect(seen(40)).toContain(IDLE_NUDGE);
  });

  it('comes at 10:00 but not at 22:00 (Task 1.10: no idle nudge at night)', async () => {
    const reply = (tool: string, args: Record<string, unknown> = {}) => JSON.stringify({ thought: 'ok', actions: [{ tool, args }] });
    const run = async (clockT: number): Promise<string> => {
      const cfg = config({ resetEveryHours: null, paceSeconds: 10, lengthHours: 24 });
      const { c, store } = make(cfg, { providerFor: () => new FakeProvider({ script: [reply('wait', { seconds: 10 })] }) });
      c.world.clock.t = clockT;
      c.start();
      await runFor(c, 86);                                           // Stage 2 Task 2.4: each 10 s wait is honoured, so a turn every 20 s
      return observations(store, 'agent-1')[4];                      // the fifth decision: 3 waits in a row by then
    };
    expect(await run(7200)).toContain(IDLE_NUDGE);                   // a 24-hour day is 86400 s: 10:00 is 2 h in
    expect(await run(50400)).not.toContain(IDLE_NUDGE);               // 22:00
  });
});
