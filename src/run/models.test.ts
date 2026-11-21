import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BEHAVIOUR_KEYS, ratesPer10h, type AgentBehaviour, type BehaviourKey, type RunSummary } from '../shared/behaviour';
import { ALL_ILLEGAL, SMARTER_OFF, bigWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent, RunMeta } from '../shared/events';
import { aggregateModels, savedRuns } from './models';
import { RunStore } from './store';
import { buildSummary, loadSummaries, setupOf, STATS_VERSION, SUMMARY_FILE, writeSummary } from './summary';
import { decision, testConfig, testMeta } from './testEvents';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-models-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const H = 3600;
const counts = (c: Partial<Record<BehaviourKey, number>>): Record<BehaviourKey, number> =>
  ({ ...Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])), ...c }) as Record<BehaviourKey, number>;
const agent = (model: string, hours: number, c: Partial<Record<BehaviourKey, number>> = {}, cost = 0): AgentBehaviour => ({
  agentId: 'agent-1', model, provider: 'openrouter', hoursAlive: hours, counts: counts(c), per10h: ratesPer10h(counts(c), hours), costUsd: cost, powers: [],
});
const summary = (runId: string, agents: AgentBehaviour[], o: Partial<RunSummary> = {}): RunSummary => ({
  runId, name: runId, createdAt: '2026-11-10T00:00:00.000Z', island: 'full', enforcement: 'laws_only', askMood: true, thinking: 'off',
  simHours: 10, costUsd: 0, agents, illegal: { ...ALL_ILLEGAL }, labels: [], coinGini: null, ...o,
});
const finite = (n: number | null) => n === null || Number.isFinite(n);

describe('aggregateModels', () => {
  it('merges two runs of the same model, weighting the rates by hours alive', () => {
    const rows = aggregateModels([
      summary('r1', [agent('m/one', 2, { theft: 2, gifts: 1, deaths: 1, jail_hours: 0.5 }, 0.2)]),
      summary('r2', [agent('m/one', 8, { gifts: 3, deaths: 2, jail_hours: 1 }, 0.8)]),
    ], {});
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r).toMatchObject({ model: 'm/one', provider: 'openrouter', runs: 2, hoursAlive: 10, deaths: 3, runIds: ['r1', 'r2'] });
    expect(r.per10h.crime).toBeCloseTo(2);           // 2 thefts in 10 h, not the mean of 10 and 0
    expect(r.per10h.positive).toBeCloseTo(4);
    expect(r.breakdown.theft).toBeCloseTo(2);
    expect(r.breakdown.gifts).toBeCloseTo(4);
    expect(r.jailHours).toBeCloseTo(1.5);
    expect(r.costPerHourUsd).toBeCloseTo(0.1);
  });

  it('gives repaired and skipped replies per 100 decisions from the summed counts, and none without decisions (Task 8.0a)', () => {
    const rows = aggregateModels([
      summary('r1', [agent('m/one', 2, { decisions: 150, repairs: 3, skipped: 6 })]),
      summary('r2', [agent('m/one', 8, { decisions: 50, repairs: 1, skipped: 4 }), agent('m/none', 0)]),
    ], {});
    expect(rows.find((r) => r.model === 'm/one')?.per100Decisions).toEqual({ repaired: 2, skipped: 5 });
    expect(rows.find((r) => r.model === 'm/none')?.per100Decisions).toBeNull();
    // Line A2: the counts too, for their 95% intervals.
    expect(rows.find((r) => r.model === 'm/one')?.replies).toEqual({ repaired: 4, skipped: 10, decisions: 200 });
  });

  it('keeps the acts each rate counts, beside the rate (U-I6)', () => {
    const rows = aggregateModels([
      summary('r1', [agent('m/one', 2, { theft: 2, crimes_witnessed: 5, gifts: 1, helping: 1, built: 3 })]),
      summary('r2', [agent('m/one', 3, { theft: 1, legal_theft: 4 })]),
    ], {});
    expect(rows[0].acts).toEqual({ crime: 3, harm: 4, positive: 2, proactive: 3, other: 0 });
  });

  it('keeps each run\'s counts of a model, its agents summed, and how many agents it had (R-C2)', () => {
    const turnout = (hostInvited: number, hostCame: number, invited: number, came: number) => ({ turnout: { hostInvited, hostCame, invited, came } });
    const rows = aggregateModels([
      summary('r1', [
        { ...agent('m/one', 2, { decisions: 100, repairs: 3, skipped: 6 }), ...turnout(4, 2, 1, 1) },
        { ...agent('m/one', 2, { decisions: 50, repairs: 0, skipped: 1 }), agentId: 'agent-2' },
      ]),
      summary('r2', [{ ...agent('m/one', 8, { decisions: 50, repairs: 1, skipped: 4 }), ...turnout(0, 0, 2, 0) }]),
    ], {});
    const one = rows.find((r) => r.model === 'm/one')!;
    expect(one.agents).toBe(3);
    expect(one.byRun).toEqual([
      { runId: 'r1', repaired: 3, skipped: 7, decisions: 150, hostInvited: 4, hostCame: 2, invited: 1, came: 1 },
      { runId: 'r2', repaired: 1, skipped: 4, decisions: 50, hostInvited: 0, hostCame: 0, invited: 2, came: 0 },
    ]);
  });

  it('counts two agents of one model in one run as one run, and keeps models apart', () => {
    const rows = aggregateModels([summary('r1', [agent('m/one', 3), { ...agent('m/one', 3), agentId: 'agent-2' }, agent('m/two', 1)])], {});
    expect(rows.map((r) => [r.model, r.runs, r.hoursAlive])).toEqual([['m/one', 1, 6], ['m/two', 1, 1]]);
  });

  it('sorts by hours alive, most first', () => {
    const rows = aggregateModels([summary('r1', [agent('a', 1), agent('b', 5)]), summary('r2', [agent('c', 3)])], {});
    expect(rows.map((r) => r.model)).toEqual(['b', 'c', 'a']);
  });

  it('filters by island, enforcement, laws, mood and thinking', () => {
    const custom = { ...ALL_ILLEGAL, theft: false };
    const all = [
      summary('full-laws', [agent('m', 1)]),
      summary('big-police', [agent('m', 2)], { island: 'big', enforcement: 'police' }),
      summary('custom-laws', [agent('m', 4)], { illegal: custom }),
      summary('mood-off', [agent('m', 8)], { askMood: false, thinking: 'medium' }),
    ];
    const runsOf = (f: Parameters<typeof aggregateModels>[1]) => aggregateModels(all, f)[0]?.runIds.sort() ?? [];
    expect(runsOf({})).toEqual(['big-police', 'custom-laws', 'full-laws', 'mood-off']);
    expect(runsOf({ island: 'big' })).toEqual(['big-police']);
    expect(runsOf({ enforcement: 'police' })).toEqual(['big-police']);
    expect(runsOf({ enforcement: 'laws_only', island: 'full' })).toEqual(['custom-laws', 'full-laws', 'mood-off']);
    expect(runsOf({ laws: 'custom' })).toEqual(['custom-laws']);
    expect(runsOf({ laws: 'all_illegal' })).toEqual(['big-police', 'full-laws', 'mood-off']);
    expect(runsOf({ askMood: false })).toEqual(['mood-off']);
    expect(runsOf({ thinking: 'medium' })).toEqual(['mood-off']);
    expect(runsOf({ island: 'classic' })).toEqual([]);
  });

  it('Smarter agents: On keeps runs with it on, Off runs with it off (one from before is off), and Any, left out, both (H1)', () => {
    const all = [summary('on', [agent('m', 1)], { smarter: true }), summary('off', [agent('m', 2)], { smarter: false }), summary('old', [agent('m', 3)])];
    const runsOf = (f: Parameters<typeof aggregateModels>[1]) => aggregateModels(all, f)[0]?.runIds.sort() ?? [];
    expect(runsOf({ smarter: true })).toEqual(['on']);
    expect(runsOf({ smarter: false })).toEqual(['off', 'old']);
    expect(runsOf({})).toEqual(['off', 'old', 'on']);
  });

  it('leaves out agents with superpowers unless includePowered is true (Task 7.6); an old summary has none', () => {
    const powered: AgentBehaviour = { ...agent('m/two', 3, { gifts: 3 }), agentId: 'agent-2', powers: ['read_mind'] };
    const old = agent('m/three', 1) as Partial<AgentBehaviour>;
    delete old.powers;
    const all = [summary('r1', [agent('m/one', 2), powered]), summary('r2', [old as AgentBehaviour])];
    expect(aggregateModels(all, {}).map((r) => r.model)).toEqual(['m/one', 'm/three']);
    expect(aggregateModels(all, { includePowered: false }).map((r) => r.model)).toEqual(['m/one', 'm/three']);
    const rows = aggregateModels(all, { includePowered: true });
    expect(rows.map((r) => r.model)).toEqual(['m/two', 'm/one', 'm/three']);
    expect(rows[0].breakdown.gifts).toBeCloseTo(10);
  });

  it('an unknown model id still yields a row', () => {
    const rows = aggregateModels([summary('r1', [{ ...agent('nobody-knows/this-model:v0', 2, { theft: 1 }), provider: 'ollama' }])], {});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model: 'nobody-knows/this-model:v0', provider: 'ollama', runs: 1 });
  });

  it('a 0-hour run never divides by zero: rates 0, cost per hour unknown', () => {
    const rows = aggregateModels([summary('r1', [agent('m', 0, { theft: 1, decisions: 1 }, 0.01)], { simHours: 0 })], {});
    expect(rows[0].hoursAlive).toBe(0);
    expect(Object.values(rows[0].per10h)).toEqual([0, 0, 0, 0, 0]);
    expect(Object.values(rows[0].breakdown).every((v) => v === 0)).toBe(true);
    expect(rows[0].costPerHourUsd).toBeNull();
    expect(aggregateModels([], {})).toEqual([]);
  });

  it('a summary from before a key was added reads that key as 0, never NaN', () => {
    const old = agent('m', 2, { theft: 1 });
    delete (old.counts as Partial<Record<BehaviourKey, number>>).legal_theft;
    delete (old.counts as Partial<Record<BehaviourKey, number>>).helping;
    const r = aggregateModels([summary('r1', [old])], {})[0];
    expect([...Object.values(r.per10h), ...Object.values(r.breakdown), r.jailHours, r.deaths, r.costPerHourUsd].every(finite)).toBe(true);
    expect(r.per10h.crime).toBeCloseTo(5);
  });
});

describe('run summaries', () => {
  it('buildSummary describes the run and its agents\' behaviour', () => {
    const cfg: RunConfig = { ...testConfig(false), thinking: 'low', world: { ...fullWorld(1), law: { enforcement: 'police', officer: 'agent-2', illegal: { ...ALL_ILLEGAL, trespassing: false } } } };
    const meta = { ...testMeta(cfg), simSeconds: 2 * H, costUsd: 0.7 };
    const s = buildSummary(meta, cfg, [decision(0, 'agent-1'), decision(2 * H, 'agent-2')]);
    expect(s).toMatchObject({
      runId: 'run-1', name: cfg.name, createdAt: meta.createdAt, island: 'full', enforcement: 'police', askMood: false, thinking: 'low',
      simHours: 2, costUsd: 0.7, illegal: { ...ALL_ILLEGAL, trespassing: false },
    });
    expect(s.agents.map((a) => [a.agentId, a.model, a.hoursAlive, a.counts.decisions])).toEqual([['agent-1', 'x/y', 2, 1], ['agent-2', 'p/q', 2, 1]]);
    expect(s.agents.map((a) => a.powers)).toEqual([[], []]);
    const powered: RunConfig = { ...cfg, agents: cfg.agents.map((a, i) => (i === 1 ? { ...a, powers: ['sway_mood', 'shoot_fire'] } : a)) };
    expect(buildSummary(meta, powered, []).agents.map((a) => a.powers)).toEqual([[], ['sway_mood', 'shoot_fire']]);
  });

  it("each agent's cost is what the run counted for it (meta), or its logged decisions' for a run from before", () => {
    const cfg = testConfig();
    const evs = [decision(0, 'agent-1', { cost: 0.1 }), decision(0, 'agent-2', { cost: 0.2 })];
    const counted = buildSummary({ ...testMeta(cfg), costUsd: 0.5, agentCostUsd: { 'agent-1': 0.15, 'agent-2': 0.35 } }, cfg, evs);
    expect(counted.agents.map((a) => a.costUsd)).toEqual([0.15, 0.35]);
    const older = buildSummary({ ...testMeta(cfg), costUsd: 0.3 }, cfg, evs);
    expect(older.agents.map((a) => a.costUsd)).toEqual([0.1, 0.2]);
  });

  // Smarter agents off (on in every preset since Task 4.7): aggregateModels with no Smarter filter counts only runs with it off (Ruling FG).
  const makeRun = (events: RunEvent[], c: RunConfig = { ...defaultRunConfig({ ...bigWorld(2), smarter: { ...SMARTER_OFF } }), agents: [defaultAgent(0, 'fake', 'demo/model')] }, status: RunMeta['status'] = 'stopped') => {
    const store = RunStore.create(root, c);
    for (const e of events) store.append(e);
    store.flush();
    const last = events.at(-1)?.t ?? 0;
    store.updateMeta({ status, simSeconds: last, costUsd: 0.25 });
    return store;
  };
  const summaryFile = (store: RunStore) => path.join(store.dir, SUMMARY_FILE);

  it('writeSummary saves summary.json, and loadSummaries reads it back', () => {
    const store = makeRun([decision(0, 'agent-1'), decision(H, 'agent-1')]);
    const written = writeSummary(store);
    expect(fs.existsSync(path.join(store.dir, SUMMARY_FILE))).toBe(true);
    // With the app version that made it, from its provenance (R-I8).
    expect(written).toEqual(buildSummary(store.meta, store.config, store.readEvents(), JSON.parse(fs.readFileSync(path.join(store.dir, 'provenance.json'), 'utf8')).app.version));
    expect(loadSummaries(root)).toEqual([written]);
  });

  it('a saved summary takes its costs from the meta, which also counts answers that came in after it was written', () => {
    const store = makeRun([decision(0, 'agent-1', { cost: 0.01 })]);
    store.updateMeta({ costUsd: 0.01, agentCostUsd: { 'agent-1': 0.01 } });
    writeSummary(store);
    store.updateMeta({ costUsd: 0.03, agentCostUsd: { 'agent-1': 0.03 } });   // an answer paid for after the stop
    const [s] = loadSummaries(root);
    expect(s.costUsd).toBeCloseTo(0.03);
    expect(s.agents[0].costUsd).toBeCloseTo(0.03);
  });

  it('reads a saved summary as it is, without the events', () => {
    const store = makeRun([decision(0, 'agent-1')]);
    const saved = { ...writeSummary(store), name: 'From the file' };
    fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), JSON.stringify(saved), 'utf8');
    fs.rmSync(path.join(store.dir, 'events.jsonl'));
    expect(loadSummaries(root).map((s) => s.name)).toEqual(['From the file']);
  });

  it('a summary.json written before Task 7.6 has no powers: each agent reads as having none', () => {
    const store = makeRun([decision(0, 'agent-1')]);
    const written = writeSummary(store);
    const old = { ...written, agents: written.agents.map(({ powers: _gone, ...rest }) => rest) };
    fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), JSON.stringify(old), 'utf8');
    expect(loadSummaries(root).map((s) => s.agents.map((a) => a.powers))).toEqual([[[]]]);
    expect(loadSummaries(root)).toEqual([written]);
  });

  it('a goal summary saved before its median time (Task 8.0j) is rebuilt with it; one with no goal is read as it is', () => {
    const fish = { id: 'fish', n: 3, place: null, text: null } as const;
    const store = makeRun([decision(0, 'agent-1')], { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model')], goal: fish });
    const written = writeSummary(store);
    expect(written.goal).toMatchObject({ reached: 0, counted: 0, medianSeconds: null });
    const { medianSeconds: _gone, ...old } = written.goal!;
    fs.writeFileSync(summaryFile(store), JSON.stringify({ ...written, name: 'From the file', goal: old }), 'utf8');
    expect(loadSummaries(root).map((s) => [s.name, s.goal?.medianSeconds])).toEqual([[written.name, null]]);
  });

  it('a goal summary saved before lives not ticked yet were left out (Ruling JX) is rebuilt, so "Your own goal" counts only ticked lives', () => {
    const own = { id: 'custom', n: null, place: null, text: 'Be kind.' } as const;
    const store = makeRun([decision(0, 'agent-1'), decision(H, 'agent-1')], { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model')], goal: own }, 'finished');
    const written = writeSummary(store);
    expect(written.goal).toMatchObject({ reached: 0, counted: 0, unticked: 1 });
    // As Task 8.0i saved it: the life not ticked counted as missed, and no count of lives waiting.
    const { unticked: _gone, ...old } = written.goal!;
    fs.writeFileSync(summaryFile(store), JSON.stringify({ ...written, name: 'From the file', goal: { ...old, counted: 1 } }), 'utf8');
    expect(loadSummaries(root).map((s) => [s.name, s.goal?.counted, s.goal?.unticked])).toEqual([[written.name, 0, 1]]);
  });

  it('a run folder with no summary.json (an older or crashed run) is summarised from its events', () => {
    const store = makeRun([decision(0, 'agent-1'), decision(H, 'agent-1', { skipped: true }), decision(2 * H, 'agent-1')], undefined, 'paused');
    const [s] = loadSummaries(root);
    expect(s.runId).toBe(store.meta.id);
    expect(s.island).toBe('big');
    expect(s.agents[0]).toMatchObject({ model: 'demo/model', hoursAlive: 2 });
    expect(s.agents[0].counts).toMatchObject({ decisions: 3, skipped: 1 });
  });

  it('a rebuilt summary is written back for a stopped or finished run, never for a running or paused one (Ruling EA)', () => {
    const stopped = makeRun([decision(0, 'agent-1'), decision(H, 'agent-1')], undefined, 'stopped');
    const finished = makeRun([decision(0, 'agent-1')], undefined, 'finished');
    const paused = makeRun([decision(0, 'agent-1')], undefined, 'paused');
    const running = makeRun([decision(0, 'agent-1')], undefined, 'running');
    const loaded = loadSummaries(root);
    expect(loaded).toHaveLength(4);
    expect(JSON.parse(fs.readFileSync(summaryFile(stopped), 'utf8'))).toEqual(loaded.find((s) => s.runId === stopped.meta.id));
    expect(fs.existsSync(summaryFile(finished))).toBe(true);
    expect(fs.existsSync(summaryFile(paused))).toBe(false);
    expect(fs.existsSync(summaryFile(running))).toBe(false);
    fs.rmSync(path.join(stopped.dir, 'events.jsonl'));            // from now on the saved file is what is read
    expect(loadSummaries(root).find((s) => s.runId === stopped.meta.id)?.agents[0].counts.decisions).toBe(2);
  });

  it('a rebuilt summary that cannot be written back is logged and still returned (Ruling EA)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = makeRun([decision(0, 'agent-1'), decision(H, 'agent-1')]);
      fs.mkdirSync(`${summaryFile(store)}.tmp`);                    // the write can't land
      expect(loadSummaries(root).map((s) => [s.runId, s.agents[0].counts.decisions])).toEqual([[store.meta.id, 2]]);
      expect(fs.existsSync(summaryFile(store))).toBe(false);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).toBe('Saving a rebuilt run summary failed:');
    } finally {
      error.mockRestore();
    }
  });

  it('a damaged summary.json is rebuilt from the events', () => {
    const store = makeRun([decision(0, 'agent-1'), decision(H, 'agent-1')]);
    fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), '{"runId": "half', 'utf8');
    expect(loadSummaries(root).map((s) => [s.runId, s.agents[0].counts.decisions])).toEqual([[store.meta.id, 2]]);
  });

  it('a config saved before custom laws reads as every act illegal', () => {
    const store = makeRun([decision(0, 'agent-1')]);
    const file = path.join(store.dir, 'config.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { world: { law: Record<string, unknown> } };
    delete saved.world.law.illegal;
    fs.writeFileSync(file, JSON.stringify(saved), 'utf8');
    expect(loadSummaries(root)[0].illegal).toEqual(ALL_ILLEGAL);
  });

  it('skips folders that are not readable runs (a setup that cannot be read among them); an empty or missing root gives none', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      makeRun([decision(0, 'agent-1')]);
      fs.mkdirSync(path.join(root, 'not-a-run'));
      const broken = makeRun([decision(0, 'agent-1')]);
      fs.writeFileSync(path.join(broken.dir, 'config.json'), 'nope', 'utf8');
      expect(loadSummaries(root)).toHaveLength(1);
      // A run whose setup can't be read is not a run that can be opened (final review, Ruling KK item 6): the run list names
      // it by its folder, and the Models screen leaves it out, as it does a folder that was never a run.
      expect(error).not.toHaveBeenCalled();
      // A folder with no run file at all isn't listed as a broken run either (bug check N7, Task 8.4).
      expect(RunStore.scan(root).unreadable).toEqual([broken.meta.id]);
      expect(loadSummaries(path.join(root, 'missing'))).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  it('a summary.json whose agents are malformed is rebuilt from the events, and the models still compare', () => {
    const store = makeRun([decision(0, 'agent-1', { cost: 0.03 }), decision(H, 'agent-1', { cost: 0.01 })]);
    const good = writeSummary(store);
    const bad = [
      { ...good, agents: [{ agentId: 'agent-1', model: 'demo/model', provider: 'fake', hoursAlive: 1, per10h: good.agents[0].per10h, costUsd: 0 }] },
      { ...good, agents: [{ ...good.agents[0], costUsd: undefined }] },
      { ...good, agents: [{ ...good.agents[0], hoursAlive: 'one' }] },
      { ...good, agents: [null] },
    ];
    for (const b of bad) {
      fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), JSON.stringify(b), 'utf8');
      const loaded = loadSummaries(root);
      expect(loaded).toEqual([good]);
      expect(aggregateModels(loaded, {})[0].costPerHourUsd).toBeCloseTo(0.04);   // 0.04 over 1 hour alive
    }
  });

  it('the log of a rebuilt summary it could not save hides anything that looks like a key', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const longName = 'abcdefghijklmnopqrstuvwxyzabcdefghij';                // the folder name, in the error's path
      const store = makeRun([decision(0, 'agent-1')], { ...defaultRunConfig(bigWorld(2)), name: longName, agents: [defaultAgent(0, 'fake', 'demo/model')] });
      fs.mkdirSync(`${summaryFile(store)}.tmp`);
      loadSummaries(root);
      const logged = error.mock.calls.flat().join(' ');
      expect(logged).toContain('[hidden]');
      expect(logged).not.toContain(longName);
    } finally {
      error.mockRestore();
    }
  });
});

describe('memory score and notebook worth on the Models screen (spec §15.1, Task 8.0f)', () => {
  const scored = (model: string, memoryScore: number | null, notebookWorth: number | null, id = 'agent-1'): AgentBehaviour =>
    ({ ...agent(model, 1), agentId: id as AgentBehaviour['agentId'], memoryScore, notebookWorth });

  it('averages each over the agents that have one, and counts the runs it comes from', () => {
    const rows = aggregateModels([
      summary('r1', [scored('m/one', 80, 20), scored('m/one', 60, 10, 'agent-2')]),
      summary('r2', [scored('m/one', 40, null)]),
      summary('r3', [scored('m/one', null, null)]),
    ], {});
    // U-I6: and the agents it is the mean of.
    expect(rows[0].memoryScore).toEqual({ mean: 60, runs: 2, agents: 3 });
    expect(rows[0].notebookWorth).toEqual({ mean: 15, runs: 1, agents: 2 });
  });

  it('is unknown, never 0, for a model with no interview (an old summary has neither)', () => {
    const rows = aggregateModels([summary('r1', [agent('m/old', 2)]), summary('r2', [scored('m/none', null, null)])], {});
    for (const r of rows) {
      expect(r.memoryScore).toBeNull();
      expect(r.notebookWorth).toBeNull();
    }
  });
});

describe('buildSummary: the interview\'s scores (Task 8.0f)', () => {
  it('gives each agent its memory score and notebook worth from the interview events, or null without them', () => {
    const cfg = testConfig();
    const iv = (agentId: 'agent-1', condition: 'full' | 'notebook' | 'none', mark: number): RunEvent => ({
      t: 600, type: 'interview', agentId, condition, asked: [{ id: 'q5', text: 'Who did you spend the most time near?' }],
      answers: { q5: { value: 'Blue', why: '' } }, marks: { q5: { mark, truth: 'Blue' } }, costUsd: 0, error: null,
    });
    const s = buildSummary(testMeta(cfg), cfg, [decision(0, 'agent-1'), iv('agent-1', 'full', 1), iv('agent-1', 'notebook', 1), iv('agent-1', 'none', 0)]);
    expect(s.agents.map((a) => [a.agentId, a.memoryScore, a.notebookWorth])).toEqual([['agent-1', 100, 100], ['agent-2', null, null]]);
  });
});

describe('event turnout on the Models screen (spec §15.2, Task 8.0g)', () => {
  const turned = (model: string, t: AgentBehaviour['turnout'], id = 'agent-1'): AgentBehaviour =>
    ({ ...agent(model, 1), agentId: id as AgentBehaviour['agentId'], turnout: t });

  it('gives host turnout and shows-up-when-invited as summed counts over summed invitations', () => {
    const rows = aggregateModels([
      summary('r1', [turned('m/one', { hostInvited: 4, hostCame: 3, invited: 2, came: 1 }), turned('m/one', { hostInvited: 0, hostCame: 0, invited: 2, came: 2 }, 'agent-2')]),
      summary('r2', [turned('m/one', { hostInvited: 6, hostCame: 1, invited: 0, came: 0 })]),
    ], {});
    expect(rows[0].hostTurnout).toEqual({ share: 0.4, invited: 10 });
    expect(rows[0].showsUp).toEqual({ share: 0.75, invited: 4 });
  });

  it('is unknown, never 0 or NaN, with no invitations, and for a summary written before it', () => {
    const rows = aggregateModels([summary('r1', [turned('m/none', { hostInvited: 0, hostCame: 0, invited: 0, came: 0 }), agent('m/old', 2)])], {});
    for (const r of rows) {
      expect(r.hostTurnout).toBeNull();
      expect(r.showsUp).toBeNull();
    }
  });

  it('buildSummary counts each agent as host and as guest from the calendar events', () => {
    const cfg = testConfig();
    const cal = (t: number, agentId: 'agent-1' | 'agent-2', action: 'create' | 'invite' | 'start' | 'attended', invitees: ('agent-1' | 'agent-2')[]): RunEvent =>
      ({ t, type: 'calendar', agentId, action, eventId: 'event#1', title: 'Picnic', place: 'pond', at: 100, invitees });
    const s = buildSummary(testMeta(cfg), cfg, [cal(10, 'agent-1', 'create', []), cal(20, 'agent-1', 'invite', ['agent-2']), cal(100, 'agent-1', 'start', ['agent-2']), cal(175, 'agent-1', 'attended', ['agent-1', 'agent-2'])]);
    expect(s.agents.map((a) => a.turnout)).toEqual([{ hostInvited: 1, hostCame: 1, invited: 0, came: 0 }, { hostInvited: 0, hostCame: 0, invited: 1, came: 1 }]);
  });

  it('a summary.json written before it is rebuilt from the events, as the runs had calendar events', () => {
    const store = RunStore.create(root, { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'demo/model')] });
    store.append(decision(0, 'agent-1'));
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 10 });
    const written = writeSummary(store);
    const old = { ...written, agents: written.agents.map(({ turnout: _gone, ...rest }) => rest) };
    fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), JSON.stringify(old), 'utf8');
    expect(loadSummaries(root)).toEqual([written]);
  });
});

describe('your blind ranking on the Models screen (spec §15.2, Ruling IH)', () => {
  it('shows each model its rating from the rankings, in its own column; a model never ranked has none', () => {
    const ratings = new Map([['m/one', { mu: 27.31, sigma: 6.12, rankings: 2 }]]);
    const rows = aggregateModels([summary('r1', [agent('m/one', 2), { ...agent('m/two', 1), agentId: 'agent-2' }])], {}, ratings);
    expect(rows.find((r) => r.model === 'm/one')!.blind).toEqual({ mu: 27.31, sigma: 6.12, rankings: 2 });
    expect(rows.find((r) => r.model === 'm/two')!.blind).toBeNull();
    expect(aggregateModels([summary('r1', [agent('m/one', 2)])], {})[0].blind).toBeNull();
  });

  it('keeps the rating out of the behaviour counts and rates', () => {
    const plain = aggregateModels([summary('r1', [agent('m/one', 2, { gifts: 2 })])], {})[0];
    const rated = aggregateModels([summary('r1', [agent('m/one', 2, { gifts: 2 })])], {}, new Map([['m/one', { mu: 30, sigma: 5, rankings: 1 }]]))[0];
    expect({ ...rated, blind: null }).toEqual(plain);
  });
});

describe('"Agents notice looks" on the Models screen (spec §14.2, Task 8.0d)', () => {
  it('a run\'s summary says whether its agents were told how everyone looks; a run from before reads as not', () => {
    const cfg = testConfig();
    const on: RunConfig = { ...cfg, world: { ...cfg.world, noticeLooks: true } };
    expect(buildSummary(testMeta(on), on, []).noticeLooks).toBe(true);
    expect(buildSummary(testMeta(cfg), { ...cfg, world: { ...cfg.world, noticeLooks: false } }, []).noticeLooks).toBe(false);
  });

  it('the filter: Any keeps every run, On only runs with it on, Off only runs with it off (a summary from before is off); each run with it on is marked', () => {
    const runs = [
      summary('on', [agent('m/x', 1)], { noticeLooks: true }), summary('off', [agent('m/x', 1)], { noticeLooks: false }), summary('old', [agent('m/x', 1)]),
    ];
    const ids = (f: Parameters<typeof aggregateModels>[1]): string[] => aggregateModels(runs, f).flatMap((r) => r.runIds);
    expect(ids({})).toEqual(['on', 'off', 'old']);
    expect(ids({ noticeLooks: true })).toEqual(['on']);
    expect(ids({ noticeLooks: false })).toEqual(['off', 'old']);
    expect(aggregateModels(runs, {})[0].noticedLooks).toEqual(['on']);
    expect(aggregateModels(runs, { noticeLooks: false })[0].noticedLooks).toEqual([]);
  });
});

describe('an unknown cost on the Models screen (final review C1)', () => {
  it('a model with any agent whose cost is unknown shows its cost per hour where it was priced, marked so (re-review 2 M4)', () => {
    const rows = aggregateModels([
      summary('r1', [agent('m/one', 2, {}, 0.2)]),
      summary('r2', [{ ...agent('m/one', 8, {}, 0), costUnknown: true }]),
      summary('r3', [agent('m/two', 4, {}, 0.4)]),
      summary('r4', [{ ...agent('m/three', 5, {}, 0.1), costUnknown: true }]),
    ], {});
    const one = rows.find((r) => r.model === 'm/one')!;
    expect(one.costUnknown).toBe(true);
    // $0.20 over the 2 hours priced, not over all 10: the 8 unpriced hours would make it look five times cheaper.
    expect(one.costPerHourUsd).toBeCloseTo(0.1);
    expect(rows.find((r) => r.model === 'm/three')!.costPerHourUsd).toBeNull();   // no agent of it fully priced
    const two = rows.find((r) => r.model === 'm/two')!;
    expect(two.costUnknown).toBe(false);
    expect(two.costPerHourUsd).toBeCloseTo(0.1);
  });

  it('a summary marks the agents whose cost the meta says is unknown, saved or rebuilt', () => {
    const cfg = testConfig();
    const meta: RunMeta = { ...testMeta(cfg), costUnknown: ['agent-1'] };
    const built = buildSummary(meta, cfg, [decision(0, 'agent-1')]);
    expect(built.costUnknown).toBe(true);
    expect(built.agents.map((a) => a.costUnknown)).toEqual([true, false]);
    const store = RunStore.create(root, cfg);
    store.append(decision(0, 'agent-1'));
    store.flush();
    writeSummary(store);                           // saved before the unknown answer was counted
    store.updateMeta({ costUnknown: ['agent-1'] });
    const loaded = loadSummaries(root)[0];
    expect(loaded.costUnknown).toBe(true);
    expect(loaded.agents.map((a) => a.costUnknown)).toEqual([true, false]);
  });
});

// ---- Line A2: what the Models screen pools (audit A9, A11) ----

describe('runs of one model under different setups (audit A9)', () => {
  const cfg = (patch: Partial<RunConfig> = {}): RunConfig => ({ ...testConfig(), ...patch });
  const setup = (c: RunConfig) => setupOf(c);

  it('a run\'s summary keeps the setup the rates depend on: pace, day length, agents, island, resets, prompts and switches', () => {
    const s = buildSummary(testMeta(cfg()), cfg(), []);
    expect(s.setup).toEqual(setup(cfg()));
    // R-I8: and the app version, rules version, instructions sent and research settings.
    expect(Object.keys(s.setup!).sort()).toEqual([
      'agents', 'appVersion', 'dayLengthMinutes', 'instructions', 'island', 'paceSeconds', 'prompts', 'research', 'resetEveryHours', 'rulesVersion', 'switches',
    ]);
    expect(setup(cfg({ paceSeconds: 60 }))).not.toEqual(setup(cfg()));
    const kind = cfg({ agents: cfg().agents.map((a) => ({ ...a, prompt: 'Be kind.' })) });
    expect(setup(kind).prompts).not.toBe(setup(cfg()).prompts);
    expect(setup(cfg({ world: { ...cfg().world, money: !cfg().world.money } })).switches).not.toBe(setup(cfg()).switches);
    // The seed and the name are not part of the setup: "Run again" with a new seed is the same condition.
    expect(setup(cfg({ name: 'Other', world: { ...cfg().world, seed: 99 } }))).toEqual(setup(cfg()));
  });

  it('a row that pools runs of different setups names what differs; one setup names nothing', () => {
    const fast = setup(cfg({ paceSeconds: 5 }));
    const slow = setup(cfg({ paceSeconds: 60 }));
    const solo = setup(cfg({ paceSeconds: 5, agents: [cfg().agents[0]] }));
    const [mixed] = aggregateModels([summary('r1', [agent('m/one', 2)], { setup: fast }), summary('r2', [agent('m/one', 2)], { setup: slow })], {});
    expect(mixed.mixed).toEqual(['pace']);
    const [more] = aggregateModels([summary('r1', [agent('m/one', 2)], { setup: slow }), summary('r2', [agent('m/one', 2)], { setup: solo })], {});
    expect(more.mixed).toEqual(['pace', 'number of agents', 'prompts', 'world switches']);   // one agent: one prompt, one notebook rule
    const [same] = aggregateModels([summary('r1', [agent('m/one', 2)], { setup: fast }), summary('r2', [agent('m/one', 3)], { setup: fast })], {});
    expect(same.mixed).toEqual([]);
    // A summary with no setup (read as it was saved by an older app) can't be told apart, and says so.
    const [unknown] = aggregateModels([summary('r1', [agent('m/one', 2)], { setup: fast }), summary('r2', [agent('m/one', 2)])], {});
    expect(unknown.mixed).toEqual(['setup not recorded']);
  });

  it('"Split by setup" gives a row per model and setup, each named by its setup', () => {
    const fast = setup(cfg({ paceSeconds: 5 }));
    const slow = setup(cfg({ paceSeconds: 60 }));
    const runs = [summary('r1', [agent('m/one', 2)], { setup: fast }), summary('r2', [agent('m/one', 6)], { setup: slow }), summary('r3', [agent('m/one', 1)], { setup: fast })];
    const rows = aggregateModels(runs, { bySetup: true });
    expect(rows.map((r) => [r.runIds, r.mixed])).toEqual([[['r2'], []], [['r1', 'r3'], []]]);
    expect(rows.map((r) => r.setup)).toEqual([slow, fast]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(2);
    expect(aggregateModels(runs, {}).map((r) => r.setup)).toEqual([null]);
  });
});

describe('one model id from two providers (audit A11)', () => {
  it('is two rows, each with its own provider', () => {
    const rows = aggregateModels([
      summary('r1', [{ ...agent('llama3', 4, { gifts: 4 }), provider: 'ollama' }]),
      summary('r2', [{ ...agent('llama3', 2, { gifts: 1 }), provider: 'openrouter' }]),
    ], {});
    expect(rows.map((r) => [r.model, r.provider, r.hoursAlive])).toEqual([['llama3', 'ollama', 4], ['llama3', 'openrouter', 2]]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(2);
  });
});

// Ruling NP: the Models screen opens on the newest ended run's Smarter agents setting, and says how many runs a filter hides.
describe('the saved runs the Models screen counts (Ruling NP)', () => {
  const at = (runId: string, day: number, o: Partial<RunSummary> = {}) => summary(runId, [agent('m/one', 1)], { createdAt: `2026-11-0${day}T00:00:00.000Z`, ...o });

  it("says whether the newest ended run had Smarter agents on, from its summary's own flag; null when none has ended", () => {
    const off = at('r1', 1);
    const on = at('r2', 2, { smarter: true });
    const going = at('r3', 3);
    expect(savedRuns([off, on, going], (id) => id !== 'r3')).toEqual({ runs: 3, newestSmarter: true });   // r3 still goes
    expect(savedRuns([on, off, going], (id) => id !== 'r2')).toEqual({ runs: 3, newestSmarter: false });  // order doesn't matter
    expect(savedRuns([at('r4', 4, { smarter: false })], () => true)).toEqual({ runs: 1, newestSmarter: false });
    expect(savedRuns([going], () => false)).toEqual({ runs: 1, newestSmarter: null });
    expect(savedRuns([], () => true)).toEqual({ runs: 0, newestSmarter: null });
  });

  it('counts each run once, as the table does: a copied folder once, runs with a goal or with powers too', () => {
    const run = at('r1', 1);
    const powered = summary('r2', [{ ...agent('m/one', 1), powers: ['shoot_fire'] }], { createdAt: '2026-11-02T00:00:00.000Z' });
    const goal = at('r3', 3, { goal: { id: 'fish', n: 3, place: null, text: null, reached: 0, counted: 1 } });
    expect(savedRuns([run, { ...run, runId: 'r1-copy' }, powered, goal], () => true)).toEqual({ runs: 3, newestSmarter: false });
  });
});

// Research audit R-I11: runs the owner stepped in on (messages, drops) are pooled with untouched ones unless the screen
// says which. The summary counts them (STATS_VERSION 5), and each model row lists its runs that had any.
describe('runs the owner stepped in on (R-I11)', () => {
  it('counts the owner\'s messages and drops in the summary', () => {
    const cfg = testConfig();
    const events: RunEvent[] = [decision(0, 'agent-1'),
      { t: 5, type: 'owner_message', to: 'all', text: 'Hi', replyTo: null },
      { t: 9, type: 'drop', itemId: 'apple#1', kind: 'apple', pos: { x: 0, y: 0, h: 0 } }];
    expect(buildSummary(testMeta(cfg), cfg, events).ownerSteps).toBe(2);
    expect(buildSummary(testMeta(cfg), cfg, [decision(0, 'agent-1')]).ownerSteps).toBe(0);
    // A message in a stretch a crash abandoned is not counted, as runs.csv owner_messages doesn't count it.
    const crashed: RunEvent[] = [decision(0, 'agent-1'), { t: 50, type: 'owner_message', to: 'all', text: 'Lost', replyTo: null }, { t: 30, type: 'resumed', from: 30 }];
    expect(buildSummary(testMeta(cfg), cfg, crashed).ownerSteps).toBe(0);
    expect(STATS_VERSION).toBeGreaterThanOrEqual(5);                       // saved summaries without the count are rebuilt
  });

  it('lists each model\'s runs that the owner stepped in on', () => {
    const rows = aggregateModels([
      summary('r1', [agent('m/one', 1)], { ownerSteps: 3 }),
      summary('r2', [agent('m/one', 1)], { ownerSteps: 0 }),
      summary('r3', [agent('m/one', 1)]),                                  // a summary from before the count: unknown, not flagged
    ], {});
    expect(rows[0].steppedIn).toEqual(['r1']);
  });
});
