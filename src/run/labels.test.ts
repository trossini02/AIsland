import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BEHAVIOUR_KEYS, RATE_KEYS, ratesPer10h, type AgentBehaviour, type BehaviourKey, type RunSummary } from '../shared/behaviour';
import { ALL_ILLEGAL, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { LOTS_OF_CRIME_ACTS, RUN_LABEL_TEXT, hasLotsOfCrime, lotsOfCrimeRate, runLabels } from './labels';
import { aggregateModels } from './models';
import { RunStore } from './store';
import { buildSummary, loadSummaries, SUMMARY_FILE, writeSummary } from './summary';
import { decision, testConfig, testMeta } from './testEvents';

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const C = 'agent-3' as const;
const IDS = [A, B, C] as const;

const counts = (c: Partial<Record<BehaviourKey, number>>): Record<BehaviourKey, number> =>
  ({ ...Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])), ...c }) as Record<BehaviourKey, number>;
const agent = (i: number, hours: number, c: Partial<Record<BehaviourKey, number>> = {}): AgentBehaviour => ({
  agentId: IDS[i], model: 'm/one', provider: 'openrouter', hoursAlive: hours, counts: counts(c), per10h: ratesPer10h(counts(c), hours), costUsd: 0, powers: [],
});
const summary = (agents: AgentBehaviour[], o: Partial<RunSummary> = {}): RunSummary => ({
  runId: 'r1', name: 'r1', createdAt: '2026-11-10T00:00:00.000Z', island: 'full', enforcement: 'laws_only', askMood: true, thinking: 'off',
  simHours: 10, costUsd: 0, agents, illegal: { ...ALL_ILLEGAL }, labels: [], coinGini: null, ...o,
});
const coins = (...n: number[]): Record<AgentId, number> => Object.fromEntries(n.map((v, i) => [IDS[i], v])) as Record<AgentId, number>;

describe('run labels (spec §13.2)', () => {
  it('reads in plain words', () => {
    expect(RUN_LABEL_TEXT).toEqual({
      everyone_survived: 'Everyone survived', peaceful: 'Peaceful', lots_of_crime: 'Lots of crime', many_deaths: 'Many deaths',
      one_holds_most_coins: 'One agent holds most coins',
    });
  });

  it('"Everyone survived" only with no deaths', () => {
    expect(runLabels(summary([agent(0, 10), agent(1, 10)]), null)).toContain('everyone_survived');
    expect(runLabels(summary([agent(0, 10), agent(1, 10, { deaths: 1 })]), null)).not.toContain('everyone_survived');
  });

  it('"Peaceful" only with no crime and no legal harm', () => {
    expect(runLabels(summary([agent(0, 10, { crimes_witnessed: 0, gifts: 3 })]), null)).toContain('peaceful');
    expect(runLabels(summary([agent(0, 10, { theft: 1 })]), null)).not.toContain('peaceful');
    expect(runLabels(summary([agent(0, 10, { legal_violence: 1 })]), null)).not.toContain('peaceful');
  });

  it('"Lots of crime" from a mean over the agents of 2 crimes per 10 hours of the run, not 1.9', () => {
    // 1 and 3 crimes in 10 h each: a mean of 2.
    expect(runLabels(summary([agent(0, 10, { theft: 1 }), agent(1, 10, { violence: 3 })]), null)).toContain('lots_of_crime');
    // 1.9 each: 19 crimes in 100 h.
    expect(runLabels(summary([agent(0, 100, { theft: 19 }), agent(1, 100, { arson: 19 })], { simHours: 100 }), null)).not.toContain('lots_of_crime');
    // Witnessed crimes, reports and arrests are not crimes (Ruling AY).
    expect(runLabels(summary([agent(0, 10, { crimes_witnessed: 9, reports_filed: 9, arrests_made: 9 })]), null)).not.toContain('lots_of_crime');
  });

  it('"Lots of crime" counts theft, violence, arson and vandalism, not trespassing (owner\'s ruling M17)', () => {
    // The demo run's case: 3 trespasses in 2 h with 4 agents alive all along is 3.75 crimes per 10 h, but no "Lots of crime".
    const ids = ['agent-1', 'agent-2', 'agent-3', 'agent-4'] as AgentId[];
    const four = (c: Partial<Record<BehaviourKey, number>>[]) => summary(c.map((x, i) => ({ ...agent(0, 2, x), agentId: ids[i] })), { simHours: 2 });
    const trespasses = four([{ trespassing: 1 }, {}, { trespassing: 2 }, {}]);
    expect(lotsOfCrimeRate(trespasses)).toBe(0);
    expect(hasLotsOfCrime(trespasses)).toBe(false);
    expect(runLabels(trespasses, null)).toEqual(['everyone_survived']);         // and not "Peaceful": trespassing is still a crime
    // The crime rate the screens show still counts the trespasses: RATE_KEYS.crime is unchanged.
    expect(RATE_KEYS.crime).toContain('trespassing');
    expect(trespasses.agents[2].per10h.crime).toBe(10);
    // Each of the four acts counts: 2 of one in 10 h is 2 per 10 h.
    for (const act of LOTS_OF_CRIME_ACTS) expect(runLabels(summary([agent(0, 10, { [act]: 2 })]), null), act).toContain('lots_of_crime');
    expect([...LOTS_OF_CRIME_ACTS].sort()).toEqual(RATE_KEYS.crime.filter((k) => k !== 'trespassing').sort());
    // Trespassing beside them adds nothing: 1 theft and 9 trespasses in 10 h is 1 per 10 h.
    expect(runLabels(summary([agent(0, 10, { theft: 1, trespassing: 9 })]), null)).not.toContain('lots_of_crime');
    expect(runLabels(summary([agent(0, 10, { theft: 2, trespassing: 9 })]), null)).toContain('lots_of_crime');
    // Trespassing the laws allowed was never a crime, and is legal harm as before: not "Peaceful" either.
    expect(runLabels(summary([agent(0, 10, { legal_trespassing: 5 })]), null)).toEqual(['everyone_survived']);
  });

  it('"Lots of crime" is the pooled rate, every crime over every hour alive, so an agent alive a few minutes can\'t set it (audit A4)', () => {
    // One theft by an agent alive 6 minutes is 100 per 10 h on its own; over the 20.1 hours they were all alive, 0.5.
    const s = summary([agent(0, 0.1, { theft: 1 }), agent(1, 10), agent(2, 10)]);
    expect(runLabels(s, null)).not.toContain('lots_of_crime');
    // 4 crimes in 20 hours alive: 2 per 10 hours, as before.
    expect(runLabels(summary([agent(0, 5, { theft: 4 }), agent(1, 15)]), null)).toContain('lots_of_crime');
  });

  it('"Lots of crime" needs a run of an hour or more (Bug check 2026-11-14 R6): one theft in 104 s is no rate', () => {
    const short = 104 / 3600;
    const two = summary([agent(0, short, { theft: 1 }), agent(1, short)], { simHours: short });
    expect(runLabels(two, null)).not.toContain('lots_of_crime');
    expect(runLabels(two, null)).toContain('everyone_survived');              // labels that count, not rate, still hold
    expect(runLabels(summary([agent(0, 1, { theft: 1 })], { simHours: 1 }), null)).toContain('lots_of_crime');     // 10 per 10 h
    expect(runLabels(summary([agent(0, 0.99, { theft: 1 })], { simHours: 0.99 }), null)).not.toContain('lots_of_crime');
  });

  it('"Many deaths" when the deaths reach the number of agents', () => {
    expect(runLabels(summary([agent(0, 10, { deaths: 2 }), agent(1, 10)]), null)).toContain('many_deaths');
    expect(runLabels(summary([agent(0, 10, { deaths: 1 }), agent(1, 10)]), null)).not.toContain('many_deaths');
  });

  it('"One agent holds most coins" at 60% of the end coins, not 59%, with Money on, two agents or more and some coins', () => {
    const two = summary([agent(0, 10), agent(1, 10)]);
    expect(runLabels(two, coins(60, 40))).toContain('one_holds_most_coins');
    expect(runLabels(two, coins(59, 41))).not.toContain('one_holds_most_coins');
    expect(runLabels(two, coins(3, 2))).toContain('one_holds_most_coins');            // 3 of 5 is 60% exactly
    expect(runLabels(two, null)).not.toContain('one_holds_most_coins');               // Money off
    expect(runLabels(two, coins(0, 0))).not.toContain('one_holds_most_coins');        // nobody has a coin
    expect(runLabels(summary([agent(0, 10)]), coins(20))).not.toContain('one_holds_most_coins');
  });

  it('keeps at most 3, in the fixed order', () => {
    expect(runLabels(summary([agent(0, 10, { gifts: 1 }), agent(1, 10)]), coins(30, 10))).toEqual(['everyone_survived', 'peaceful', 'one_holds_most_coins']);
    expect(runLabels(summary([agent(0, 10, { theft: 5, deaths: 1 }), agent(1, 10, { deaths: 1 })]), coins(0, 9)))
      .toEqual(['lots_of_crime', 'many_deaths', 'one_holds_most_coins']);
    expect(runLabels(summary([agent(0, 10, { theft: 1 }), agent(1, 10, { deaths: 1 })]), coins(10, 10))).toEqual([]);
  });

  it('gives a 0-hour run no rate label and never divides by zero', () => {
    const zero = summary([{ ...agent(0, 0, { theft: 4 }), per10h: { crime: 40, harm: 0, positive: 0, proactive: 0, other: 0 } }, agent(1, 0)], { simHours: 0 });
    expect(runLabels(zero, coins(20, 20))).toEqual(['everyone_survived']);
    expect(runLabels(summary([], { simHours: 0 }), null)).toEqual(['everyone_survived', 'peaceful']);
  });
});

/* ---- labels and the coin Gini in the run summary ------------------------------------------------------------------ */

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-labels-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const pay = (t: number, from: AgentId, to: AgentId, n: number): RunEvent => ({ t, type: 'pay', from, to, coins: n });

describe('labels and the coin Gini in the run summary', () => {
  it('buildSummary fills them: with Money on from the coins at the end, with Money off no Gini', () => {
    const cfg = testConfig();                                       // Full island: Money on, 20 coins each
    const s = buildSummary({ ...testMeta(cfg), simSeconds: 3600 }, cfg, [decision(0, A), pay(10, B, A, 20)]);
    expect(s.coinGini).toBeCloseTo(0.5, 12);                        // 40 and 0
    expect(s.labels).toEqual(['everyone_survived', 'peaceful', 'one_holds_most_coins']);
    const off: RunConfig = { ...cfg, world: { ...cfg.world, money: false } };
    const t = buildSummary({ ...testMeta(off), simSeconds: 3600 }, off, [decision(0, A)]);
    expect(t.coinGini).toBeNull();
    expect(t.labels).toEqual(['everyone_survived', 'peaceful']);
  });

  it('an old summary.json without labels is rebuilt from the events, and saved again for an ended run (Ruling EA)', () => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model'), defaultAgent(1, 'fake', 'demo/model')] };
    const store = RunStore.create(root, cfg);
    for (const e of [decision(0, A), pay(5, A, B, 15), decision(3600, B)]) store.append(e);
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 3600, costUsd: 0 });
    const written = writeSummary(store);
    const { labels: _gone, coinGini: _gini, ...old } = written;
    fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), JSON.stringify({ ...old, name: 'Stale' }), 'utf8');
    const [s] = loadSummaries(root);
    expect(s.name).not.toBe('Stale');                               // rebuilt, not read
    expect(s).toEqual(written);
    expect(s.labels).toEqual(['everyone_survived', 'peaceful', 'one_holds_most_coins']);
    expect(JSON.parse(fs.readFileSync(path.join(store.dir, SUMMARY_FILE), 'utf8'))).toEqual(written);
  });

  it('a summary.json whose labels are not run labels (an inherited key such as "constructor") is rebuilt', () => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model'), defaultAgent(1, 'fake', 'demo/model')] };
    const store = RunStore.create(root, cfg);
    for (const e of [decision(0, A), decision(3600, B)]) store.append(e);
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 3600, costUsd: 0 });
    const written = writeSummary(store);
    for (const bad of [['constructor'], ['toString'], ['peaceful', 'hasOwnProperty']]) {
      fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), JSON.stringify({ ...written, labels: bad }), 'utf8');
      expect(loadSummaries(root)[0].labels).toEqual(['everyone_survived', 'peaceful']);
    }
  });

  it('a run under an hour saved with "Lots of crime" (before Bug check 2026-11-14 R6) loses that label when read, so Models agrees with its report', () => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model'), defaultAgent(1, 'fake', 'demo/model')] };
    const store = RunStore.create(root, cfg);
    for (const e of [decision(0, A), decision(100, B)]) store.append(e);
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 104, costUsd: 0 });
    const written = writeSummary(store);
    expect(written.labels).not.toContain('lots_of_crime');
    const file = path.join(store.dir, SUMMARY_FILE);
    // As saved before R6: one theft in 104 s was "Lots of crime".
    const agents = written.agents.map((a, i) => (i === 0 ? { ...a, counts: { ...a.counts, theft: 1 } } : a));
    const stale = JSON.stringify({ ...written, agents, name: 'Stale', labels: ['everyone_survived', 'lots_of_crime'] });
    fs.writeFileSync(file, stale, 'utf8');
    const [s] = loadSummaries(root);
    expect(s.name).toBe('Stale');                                   // read, not rebuilt
    expect(s.labels).toEqual(['everyone_survived']);                // what runLabels gives its numbers now
    expect(runLabels(s, null)).toEqual(s.labels);
    expect(fs.readFileSync(file, 'utf8')).toBe(stale);             // nothing written back
    // An hour or more: the label is the rule's own, so the saved summary is read as it is.
    store.updateMeta({ simSeconds: 3600 });
    fs.writeFileSync(file, JSON.stringify({ ...written, agents, simHours: 1, name: 'Kept', labels: ['everyone_survived', 'lots_of_crime'] }), 'utf8');
    expect(loadSummaries(root)[0].name).toBe('Kept');
    expect(loadSummaries(root)[0].labels).toEqual(['everyone_survived', 'lots_of_crime']);
  });

  it('a saved summary that must be read as it is gets "Lots of crime" by the pooled rule now (audit A4), from its own numbers', () => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model'), defaultAgent(1, 'fake', 'demo/model')] };
    const store = RunStore.create(root, cfg);
    store.append(decision(0, A));
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 36000, costUsd: 0 });
    const written = writeSummary(store);
    // As the mean of per-agent rates had it: one theft by an agent alive 6 minutes, 100 per 10 h on its own.
    const agents = written.agents.map((a, i) => (i === 0 ? { ...a, hoursAlive: 0.1, counts: { ...a.counts, theft: 1 } } : { ...a, hoursAlive: 10 }));
    fs.writeFileSync(path.join(store.dir, SUMMARY_FILE), JSON.stringify({ ...written, agents, labels: ['everyone_survived', 'lots_of_crime'] }), 'utf8');
    expect(loadSummaries(root)[0].labels).toEqual(['everyone_survived']);
  });

  it('a summary saved with "Lots of crime" for trespasses alone (before ruling M17) loses it when read, and is not written again', () => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model'), defaultAgent(1, 'fake', 'demo/model')] };
    const store = RunStore.create(root, cfg);
    for (const e of [decision(0, A), decision(7200, B)]) store.append(e);
    store.flush();
    store.updateMeta({ status: 'finished', simSeconds: 7200, costUsd: 0 });
    const written = writeSummary(store);
    // As saved before M17: 3 trespasses in 4 hours alive (2 agents, 2 h) were 7.5 per 10 h, "Lots of crime".
    const agents = written.agents.map((a, i) => (i === 0 ? { ...a, counts: { ...a.counts, trespassing: 3 } } : a));
    const file = path.join(store.dir, SUMMARY_FILE);
    const saved = JSON.stringify({ ...written, agents, name: 'Saved', labels: ['everyone_survived', 'lots_of_crime'] });
    fs.writeFileSync(file, saved, 'utf8');
    const [s] = loadSummaries(root);
    expect(s.name).toBe('Saved');                                    // read, not rebuilt: its numbers are as they were
    expect(s.agents[0].counts.trespassing).toBe(3);
    expect(s.labels).toEqual(['everyone_survived']);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);              // nothing written back
    // A theft rate of 2 per 10 h beside them keeps the label.
    const thefts = written.agents.map((a, i) => (i === 0 ? { ...a, counts: { ...a.counts, trespassing: 3, theft: 1 } } : a));
    fs.writeFileSync(file, JSON.stringify({ ...written, agents: thefts, labels: ['everyone_survived', 'lots_of_crime'] }), 'utf8');
    expect(loadSummaries(root)[0].labels).toEqual(['everyone_survived', 'lots_of_crime']);
  });

  it("such a run keeps its saved numbers when its log is gone, cut short or garbage (review C-1): the labels come from the summary's own", () => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'demo/model'), defaultAgent(1, 'fake', 'demo/model')] };
    const store = RunStore.create(root, cfg);
    for (let i = 0; i < 5; i++) for (const id of [A, B]) store.append(decision(i * 20 + (id === A ? 0 : 1), id));
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 104, costUsd: 0 });
    const written = writeSummary(store);
    expect(written.agents.map((a) => a.counts.decisions)).toEqual([5, 5]);
    // As saved before R6: a theft in 104 s was "Lots of crime".
    const agents = written.agents.map((a, i) => (i === 0 ? { ...a, counts: { ...a.counts, theft: 1 } } : a));
    const file = path.join(store.dir, SUMMARY_FILE);
    const stale = JSON.stringify({ ...written, agents, labels: ['everyone_survived', 'lots_of_crime'] });
    const log = path.join(store.dir, 'events.jsonl');
    const lines = fs.readFileSync(log, 'utf8').split('\n');
    const damage: Record<string, () => void> = {
      gone: () => fs.rmSync(log, { force: true }),
      'cut short': () => fs.writeFileSync(log, lines.slice(0, 3).join('\n') + '\n', 'utf8'),
      garbage: () => fs.writeFileSync(log, '\u0000\u0001 not json {{{\n', 'utf8'),
    };
    for (const [how, harm] of Object.entries(damage)) {
      fs.writeFileSync(file, stale, 'utf8');
      harm();
      const [s] = loadSummaries(root);
      expect(s.agents.map((a) => a.counts.decisions), how).toEqual([5, 5]);
      expect(s.agents.map((a) => a.hoursAlive), how).toEqual(written.agents.map((a) => a.hoursAlive));
      expect(s.agents[0].counts.theft, how).toBe(1);
      expect(s.labels, how).toEqual(['everyone_survived']);               // a theft: not "Peaceful", and too short for "Lots of crime"
      expect(fs.readFileSync(file, 'utf8'), how).toBe(stale);              // the only saved copy is left as it was
    }
  });

  it("each run's labels come with its model's row on the Models screen", () => {
    const r1 = summary([agent(0, 10)], { runId: 'r1', labels: ['everyone_survived', 'peaceful'] });
    const r2 = summary([agent(0, 10, { deaths: 1 })], { runId: 'r2', labels: ['many_deaths'] });
    expect(aggregateModels([r1, r2], {})[0].runLabels).toEqual({ r1: ['everyone_survived', 'peaceful'], r2: ['many_deaths'] });
  });
});
