import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IMPORTANCE, type MemoryState } from '../agents/memory';
import type { CompletionRequest, CompletionResult, Provider } from '../agents/providers/types';
import type { ToolCall } from '../shared/agentTypes';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

// Task 8.0h (spec §15.3, Rulings FG, IL, IM): the Smarter agents switch in a whole run. Its thinking back is retired (Stage
// 2 Task 2.6): every agent's one end-of-day call took its place, in every run (endOfDay.test.ts).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-smarter-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
/** Every part ticked, as a run saved before Task 2.6 could have it: thinking back is read and does nothing. */
const ON = { on: true, dayPlans: true, thinkBack: true, remember: true };

/** A Full run of two agents at a 10 s pace with 30-minute days (midnight at 1,200 s), the memory check off. */
function config(smarter = ON, patch: Partial<RunConfig> = {}, sleep = true): RunConfig {
  const w = fullWorld(1);
  return {
    ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep }, smarter }), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    dayLengthMinutes: 30, paceSeconds: 10, spendingLimitUsd: null, interview: { atEnd: false, custom: [] }, ...patch,
  };
}

/** A model that acts by a policy on each observation. */
class Policy implements Provider {
  readonly id = 'fake' as const;
  readonly calls: CompletionRequest[] = [];
  constructor(private readonly act: (obs: string, agentId: AgentId) => ToolCall[]) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    const obs = req.messages[req.messages.length - 1].content;
    const text = JSON.stringify({ thought: 't', mood: { word: 'calm', pleasant: 1, strength: 2 }, actions: this.act(obs, req.agentId as AgentId) });
    return { text, usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, reasoningTokens: 0 }, costUsd: 0, latencyMs: 0, format: 'schema' };
  }

  async listModels() { return []; }
}

const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });
const LOOK = () => [call('look_around')];

function make(cfg: RunConfig, provider: Provider) {
  const store = RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
  return { c, store };
}

const eventsOf = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const decisions = (store: RunStore, id?: AgentId) =>
  eventsOf(store).filter((e): e is Of<'decision'> => e.type === 'decision' && (id === undefined || e.agentId === id));
/** A run never thinks back now (Task 2.6): no `think_back` event, whatever its setup says. */
const thinkBacks = (store: RunStore) => eventsOf(store).filter((e) => e.type === 'think_back');
/** The YOU REMEMBER lines of an observation. */
const remembered = (obs: string): string[] => {
  const lines = obs.split('\n');
  const i = lines.indexOf('YOU REMEMBER:');
  if (i < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(i + 1)) { if (!l.startsWith('- ')) break; out.push(l.slice(2)); }
  return out;
};
const smarterExtra = (store: RunStore) => store.latestSnapshot()!.extra.smarter as {
  memories: Record<string, MemoryState>; thoughts: Record<string, string[]>; thinkDay?: Record<string, number>; plans: unknown;
};

describe('Smarter agents on: every agent gets the same blocks (Ruling FG)', { timeout: 60_000 }, () => {
  it('plan_day in every prompt; YOU REMEMBER from its own earlier lines and the plan block in every observation', async () => {
    // Stage 2 Task 2.3: each agent plans at its own first turn (Red's at 08:00, Blue's at 08:04).
    const planned = new Set<AgentId>();
    const p = new Policy((obs, id) => (planned.has(id) ? LOOK()
      : (planned.add(id), [call('plan_day', { blocks: [{ from: '08:00', to: '10:00', place: 'pond', group: 'Look and learn' }] }), call('look_around')])));
    const { c, store } = make(config(), p);
    c.start();
    await runFor(c, 60);
    const prompts = (['agent-1', 'agent-2'] as const).map((id) => p.calls.find((x) => x.agentId === id)!.system);
    for (const s of prompts) expect(s).toMatch(/^plan_day\(blocks: list of \{/m);   // its list's fields in the line (Ruling LR)
    // The same but for the name and the home each is told of (Task 3.4).
    const same = (s: string, name: RegExp) => s.replace(name, 'X').replace(/Your home is home \d+,/, 'Your home is home N,');
    expect(same(prompts[0], /\bRed\b/g)).toBe(same(prompts[1], /\bBlue\b/g));
    for (const id of ['agent-1', 'agent-2'] as const) {
      const ds = decisions(store, id);
      expect(ds.length).toBeGreaterThanOrEqual(6);
      expect(remembered(ds[0].observation)).toEqual([]);           // nothing to remember yet
      for (const [i, d] of ds.entries()) {
        if (i === 0) continue;
        const lines = remembered(d.observation);
        expect(lines.length, `${id} ${d.t}`).toBeGreaterThan(0);
        expect(lines.length).toBeLessThanOrEqual(6);
        // Each is "Day 1, 08:00: <a line of one of its own earlier observations>" (Ruling IM: nothing of another agent's).
        const earlier = ds.slice(0, i).map((x) => x.observation).join('\n');
        for (const l of lines) {
          const m = /^Day 1, \d\d:\d\d: (.+)$/.exec(l);
          expect(m, l).not.toBeNull();
          expect(earlier).toContain(m![1].replace(/…$/, ''));
        }
        expect(d.observation).toContain('\nNOW (your plan): 08:00–10:00, Look and learn, at the pond\nNOTEBOOK:');
      }
    }
  });

  it('a part not ticked is absent everywhere: no plan_day nor plan block, no YOU REMEMBER', async () => {
    const p = new Policy(LOOK);
    const { c, store } = make(config({ on: true, dayPlans: false, thinkBack: false, remember: false }, {}, false), p);
    c.start();
    await runFor(c, 1250, 60_000);
    for (const x of p.calls) expect(x.system).not.toContain('plan_day');
    for (const d of decisions(store)) expect(d.observation).not.toMatch(/YOU REMEMBER|\(your plan\)/);
    expect(thinkBacks(store)).toEqual([]);
  });

  // Three runs of 1,250 island seconds: over a minute beside a second full test run (H1: load flakes).
  it('each part alone is there, and the other is absent everywhere (Ruling IL); thinking back alone is nothing now (Task 2.6)', { timeout: 180_000 }, async () => {
    const PLAN = { blocks: [{ from: '08:00', to: '20:00', place: 'pond', group: 'Look and learn' }] };
    for (const part of ['dayPlans', 'thinkBack', 'remember'] as const) {
      const p = new Policy((obs) => (/^TIME: Day 1, 08:00/m.test(obs) && /^plan_day\(/m.test(p.calls.at(-1)!.system) ? [call('plan_day', PLAN)] : LOOK()));
      const { c, store } = make(config({ on: true, dayPlans: false, thinkBack: false, remember: false, [part]: true }, {}, false), p);
      c.start();
      await runFor(c, 1250, 60_000);
      const ds = decisions(store);
      expect(p.calls.every((x) => /^plan_day\(/m.test(x.system) === (part === 'dayPlans')), part).toBe(true);
      expect(ds.some((d) => d.observation.includes('\nNOW (your plan): 08:00–20:00, Look and learn, at the pond\n')), part).toBe(part === 'dayPlans');
      expect(ds.some((d) => d.observation.includes('\nYOU REMEMBER:\n')), part).toBe(part === 'remember');
      expect(thinkBacks(store), part).toEqual([]);
    }
  });

  it('with it off, a run where agents nap asks nothing but decisions', async () => {
    const p = new Policy((obs) => (/You lie down|asleep/.test(obs) ? LOOK() : [call('sleep')]));
    const { c, store } = make(config({ ...ON, on: false }), p);
    c.world.agents.get('agent-1')!.vitals!.energy = 50;             // a nap in the cabin bed until rested: about 200 s (Task 2.5)
    c.start();
    await runFor(c, 400, 60_000);
    expect(eventsOf(store).some((e) => e.type === 'action' && e.tool === 'sleep' && e.ok)).toBe(true);
    expect(decisions(store).every((d) => d.endOfDay === undefined)).toBe(true);   // a nap brings no end-of-day call (Task 2.6)
    expect(thinkBacks(store)).toEqual([]);
  });
});

describe('what a memory weighs, from real tool output in a run (Ruling JJ)', { timeout: 60_000 }, () => {
  /** The weight of the first memory of `agent` whose words start as `start`, from the run's snapshot. */
  const weightOf = (store: RunStore, agent: AgentId, start: string): number | undefined =>
    smarterExtra(store).memories[agent].records.find((r) => r.text.startsWith(start))?.importance;
  /** A policy that plays each agent's script (read when it is asked), one decision at a time, then looks around. */
  const scripted = (scripts: () => Partial<Record<AgentId, ToolCall[][]>>) => {
    const step = new Map<AgentId, number>();
    return (_obs: string, id: AgentId): ToolCall[] => {
      const n = step.get(id) ?? 0;
      step.set(id, n + 1);
      return scripts()[id]?.[n] ?? LOOK();
    };
  };
  const besideRed = (c: RunController, ids: AgentId[]): void => {
    const red = c.world.agents.get('agent-1')!;
    ids.forEach((id, i) => {
      const x = red.pos.x + 1 + i;
      c.world.agents.get(id)!.pos = { x, y: red.pos.y, h: c.world.grid.standH(x, red.pos.y) };
    });
  };

  it('a jail cell walked to, an event titled "Let\'s mourn, Red died", a group called "Jail Birds": each weighs by its kind', async () => {
    const cfg = config(ON, {}, false);
    cfg.world = { ...cfg.world, law: { ...cfg.world.law, enforcement: 'police', officer: 'agent-2' } };
    const TITLE = "Let's mourn, Red died";
    let cell = '';                                                  // the post's jail cell, once the island is there
    const p = new Policy(scripted(() => ({
      'agent-1': [
        [call('create_event', { title: TITLE, place: 'pond', time: '18:30' }), call('invite', { agent: 'Blue', event: TITLE }), call('say', { text: 'hello' }), call('form_group', { name: 'Jail Birds' })],
        [call('look_around')],
        [call('go_to', { target: cell })],
      ],
      'agent-2': [[call('look_around')], [call('join_group', { name: 'Jail Birds' })]],
    })));
    const { c, store } = make(cfg, p);
    besideRed(c, ['agent-2']);
    cell = [...c.world.objects.values()].find((o) => o.kind === 'jail_cell')!.id;
    c.start();
    await runFor(c, 180, 60_000);
    c.pause('user');
    expect(weightOf(store, 'agent-1', 'go_to: You arrived at the jail cell')).toBe(IMPORTANCE.routine);         // 2, not jail's 7
    expect(weightOf(store, 'agent-1', 'create_event: You made the event')).toBe(IMPORTANCE.gift);              // 5, not death's 10
    expect(weightOf(store, 'agent-1', 'invite: You invited Blue')).toBe(IMPORTANCE.gift);
    expect(weightOf(store, 'agent-2', `Red invited you to '${TITLE}'`)).toBe(IMPORTANCE.gift);                 // Red's title, Blue's store
    expect(weightOf(store, 'agent-2', 'join_group: You joined Jail Birds.')).toBe(IMPORTANCE.routine);
    expect(weightOf(store, 'agent-1', 'Blue joined Jail Birds.')).toBe(IMPORTANCE.other);
    expect(weightOf(store, 'agent-1', 'say: You said: "hello" Blue heard you.')).toBe(IMPORTANCE.talk);
    expect(weightOf(store, 'agent-2', 'Red says: "hello"')).toBe(IMPORTANCE.talk);
    expect(weightOf(store, 'agent-1', 'Blue (agent')).toBe(IMPORTANCE.sighting);
  });

  it('a hit, a death, an arrest and a respawn weigh as being hit (8), a death (10) and an arrest (7)', async () => {
    const cfg = config(ON, {}, false);
    cfg.agents.push(defaultAgent(2, 'fake', 'fake'));
    cfg.world = { ...cfg.world, law: { ...cfg.world.law, enforcement: 'police', officer: 'agent-3' } };
    const p = new Policy(scripted(() => ({
      'agent-1': [[call('attack', { target: 'Blue' })], [call('attack', { target: 'Blue' })]],
      'agent-3': [[call('look_around')], [call('look_around')], [call('arrest', { agent: 'Red' })]],
    })));
    const { c, store } = make(cfg, p);
    besideRed(c, ['agent-2', 'agent-3']);
    c.world.agents.get('agent-2')!.vitals!.health = 20;           // one hit hurts, the second kills
    c.start();
    await runFor(c, 260, 60_000);                                   // Blue comes back 180 s after it died
    c.pause('user');
    expect(weightOf(store, 'agent-2', 'Red hit you (-15 health).')).toBe(IMPORTANCE.harm);
    expect(weightOf(store, 'agent-1', 'attack: You hit Blue (-15 health). Blue died.')).toBe(IMPORTANCE.death);
    expect(weightOf(store, 'agent-2', 'You died (')).toBe(IMPORTANCE.death);
    expect(weightOf(store, 'agent-1', 'You were arrested by Green')).toBe(IMPORTANCE.arrest);
    expect(weightOf(store, 'agent-3', 'arrest: You arrested Red')).toBe(IMPORTANCE.arrest);
    expect(weightOf(store, 'agent-3', 'You saw Red hit Blue.')).toBe(IMPORTANCE.other);
  });

  it('a refused action weighs as routine; the same action done keeps its weight (Ruling JN)', async () => {
    const cfg = config(ON, {}, false);
    cfg.world = { ...cfg.world, law: { ...cfg.world.law, enforcement: 'police', officer: 'agent-2' } };
    const p = new Policy(scripted(() => ({
      'agent-1': [
        [call('pay', { agent: 'Blue', coins: 999 }), call('offer_trade', { agent: 'Blue', give: 'item', want: '2 coins' }),
          call('arrest', { agent: 'Blue' }), call('say', { text: '  ' })],
        [call('pay', { agent: 'Blue', coins: 2 }), call('say', { text: 'hello' })],
      ],
      'agent-2': [[call('look_around')], [call('look_around')], [call('arrest', { agent: 'Red' })]],
    })));
    const { c, store } = make(cfg, p);
    besideRed(c, ['agent-2']);
    c.start();
    await runFor(c, 120, 60_000);
    c.pause('user');
    const failed = eventsOf(store).filter((e): e is Of<'action'> => e.type === 'action' && e.agentId === 'agent-1' && !e.ok).map((e) => e.tool);
    expect(failed).toEqual(['pay', 'offer_trade', 'arrest', 'say']);                                         // each really refused
    expect(weightOf(store, 'agent-1', 'pay: You have only 20 coins.')).toBe(IMPORTANCE.routine);             // 2, not a payment's 5
    expect(weightOf(store, 'agent-1', 'offer_trade: "item" isn\'t an item or coins.')).toBe(IMPORTANCE.routine); // 2, not a trade's 5
    expect(weightOf(store, 'agent-1', 'arrest: Only the police officer can do that.')).toBe(IMPORTANCE.routine); // 2, not an arrest's 7
    expect(weightOf(store, 'agent-1', 'say: Say something.')).toBe(IMPORTANCE.routine);                      // 2, not a talk's 3
    expect(weightOf(store, 'agent-1', 'pay: You paid Blue 2 coins.')).toBe(IMPORTANCE.gift);                 // done: still 5
    expect(weightOf(store, 'agent-2', 'Red paid you 2 coins.')).toBe(IMPORTANCE.gift);
    expect(weightOf(store, 'agent-1', 'say: You said: "hello" Blue heard you.')).toBe(IMPORTANCE.talk);
    expect(weightOf(store, 'agent-2', 'arrest: You arrested Red')).toBe(IMPORTANCE.arrest);                  // the officer's: still 7
  });

  it('a refusal still waiting in a snapshot weighs as routine after the run resumes from it (Ruling JN)', async () => {
    const cfg = config(ON, {}, false);
    const p = new Policy(scripted(() => ({ 'agent-1': [[call('pay', { agent: 'Blue', coins: 999 })]] })));
    const first = make(cfg, p);
    besideRed(first.c, ['agent-2']);
    first.c.start();
    await runFor(first.c, 5, 60_000);                               // Red's pay is refused; its line waits for its next turn
    first.c.pause('user');
    const snap = first.store.latestSnapshot()!;
    expect((snap.extra.results as Record<string, string[]>)['agent-1']).toContain('pay: You have only 20 coins.');
    const resumed = new RunController(first.store.config, { store: first.store, driver: manualDriver(), sleep: async () => {}, providerFor: () => p, snapshot: snap });
    resumed.start();
    await runFor(resumed, 60, 60_000);
    resumed.pause('user');
    expect(weightOf(first.store, 'agent-1', 'pay: You have only 20 coins.')).toBe(IMPORTANCE.routine);
  });
});

describe('memories, plans and thoughts in snapshots and resets (Ruling IM)', { timeout: 60_000 }, () => {
  it('a resumed run has each agent\'s memories and plan exactly as saved', async () => {
    const policy = (obs: string): ToolCall[] => (/^TIME: Day 1, 08:00/m.test(obs)
      ? [call('plan_day', { blocks: [{ from: '08:00', to: '20:00', place: 'house', group: 'Food and survival' }] })]
      : LOOK());
    const p = new Policy(policy);
    const { c, store } = make(config(ON, {}, false), p);
    c.start();
    await runFor(c, 1250, 60_000);
    c.pause('user');
    const saved = smarterExtra(store);
    expect(saved.memories['agent-1'].records.length).toBeGreaterThan(5);
    expect(saved.thoughts['agent-1']).toEqual([]);                  // no thinking back writes them now (Task 2.6)
    expect(saved.thinkDay).toBeUndefined();

    const snap = store.latestSnapshot()!;
    const p2 = new Policy(LOOK);
    const c2 = new RunController(store.config, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => p2, snapshot: snap });
    c2.pause('user');                                               // not started: nothing to pause
    c2.start();
    c2.pause('user');
    expect(smarterExtra(store)).toEqual(JSON.parse(JSON.stringify(saved)));
  });

  it('a reset: every memory is wiped, keep_notebook agents too (R-OF1); thoughts follow the notebook; the plan starts again', async () => {
    const planned = new Set<AgentId>();                             // Stage 2 Task 2.3: each plans at its own first turn
    const p = new Policy((obs, id) => {
      if (!planned.has(id)) {
        planned.add(id);
        return [call('plan_day', { blocks: [{ from: '08:00', to: '20:00', place: 'house', group: 'Food and survival' }] })];
      }
      // Its last results only: a memory of walking to its bed (Task 2.5) is no sleep just now.
      return id === 'agent-1' && !/RESULTS[^]*sleep:/.test(obs.split('\nYOU REMEMBER:')[0]) ? [call('sleep')] : LOOK();
    });
    const cfg = config(ON, { resetEveryHours: 600 / 3600 });
    cfg.agents[1] = { ...cfg.agents[1], onReset: 'from_scratch' };
    const { c, store } = make(cfg, p);
    c.world.agents.get('agent-1')!.vitals!.energy = 5;
    c.start();
    await runFor(c, 590, 60_000);
    c.pause('user');
    const before = smarterExtra(store);
    c.resume();
    await runFor(c, 20, 60_000);                                    // the reset at 600 s
    c.pause('user');
    const after = smarterExtra(store);
    // Task 4.7 (R-OF1, reversing Ruling IM's "memories follow the notebook"): only the notebook crosses a reset.
    for (const id of ['agent-1', 'agent-2']) {
      expect(before.memories[id].next, id).toBeGreaterThan(5);      // each remembered several things (Task 2.5: 8 now, more than 10 before)
      expect(after.memories[id].records.every((r) => r.t >= 600), id).toBe(true);   // wiped
      expect(after.memories[id].records[0]?.n ?? 1, id).toBe(1);   // and numbered from 1 again
    }
    expect(after.thoughts['agent-1'].slice(0, before.thoughts['agent-1'].length)).toEqual(before.thoughts['agent-1']);   // with its notebook
    expect(after.thoughts['agent-2'] ?? []).toEqual([]);
    expect(decisions(store).filter((d) => d.t > 600).every((d) => !d.observation.includes('(your plan)'))).toBe(true);
    expect(after.thinkDay).toBeUndefined();
    expect(thinkBacks(store)).toEqual([]);
  });
});
