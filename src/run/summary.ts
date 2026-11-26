import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RUN_LABEL_TEXT, type AgentBehaviour, type AgentTurnout, type FormatCounts, type RunLabel, type RunSetup, type RunSummary } from '../shared/behaviour';
import { ALL_ILLEGAL, type AgentId, type RunConfig } from '../shared/config';
import { researchOf, type SamplingSettings } from '../shared/sampling';
import { unshuffledSlots } from '../shared/slots';
import { readProvenance } from './provenance';
import type { RunEvent, RunMeta } from '../shared/events';
import { redactedError } from '../shared/redact';
import { cleanEvents } from './highlights';
import { interviewScores } from './interview';
import { goalKey } from '../shared/goals';
import { goalOf } from './goalReport';
import { hasLotsOfCrime, runLabels } from './labels';
import { eventTurnout, funnelsOf } from './social';
import { smarterCounts } from './smarterReport';
import { RunStore } from './store';
import { computeBehaviour } from './trackers';
import { coinBalances, gini } from './trends';
import { renameRetrying } from './atomic';

export const SUMMARY_FILE = 'summary.json';

/**
 * The rules a summary's numbers were worked out by (Line A2). 2: a goal counts only full lives (audit A1/A2), and "Lots of
 * crime" is the pooled rate (audit A4). 3: each agent's decisions by answer format (research audit R-I1). 4: the setup has the app version, rules version,
 * instructions and research settings (R-I8). 5: how many times the owner stepped in (R-I11). A saved summary with another version (none: an older app) is rebuilt from the log,
 * so the Models screen and comparisons never mix numbers from older rules with newer ones.
 */
export const STATS_VERSION = 5;

/**
 * One run's summary from what is already worked out: each agent's behaviour, and with Money on its coins at the end
 * (null with it off). The report's header uses the same, so its labels and coin Gini are the summary's (Task 8.0b).
 */
export function summaryOf(meta: RunMeta, cfg: RunConfig, agents: AgentBehaviour[], endCoins: Record<AgentId, number> | null, made: SetupMade = {}): RunSummary {
  const s: RunSummary = {
    runId: meta.id, name: meta.name, createdAt: meta.createdAt, island: cfg.world.island, enforcement: cfg.world.law.enforcement,
    askMood: cfg.askMood, thinking: cfg.thinking, simHours: meta.simSeconds / 3600, costUsd: meta.costUsd,
    agents, illegal: { ...ALL_ILLEGAL, ...cfg.world.law.illegal }, labels: [], coinGini: endCoins ? gini(Object.values(endCoins)) : null,
    smarter: cfg.world.smarter?.on === true, noticeLooks: cfg.world.noticeLooks === true, statsVersion: STATS_VERSION,
    setup: setupOf(cfg, made),
    // R-I11: the owner's messages and drops, so the Models screen can say which pooled runs were steered.
    ...(made.events ? { ownerSteps: cleanEvents([...made.events]).filter((e) => e.type === 'owner_message' || e.type === 'drop').length } : {}),
  };
  return { ...s, labels: runLabels(s, endCoins) };
}

/** JSON with every object's keys in order, so one setup always gives one text whatever order its file had. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
const fingerprint = (v: unknown): string => createHash('sha256').update(stableJson(v)).digest('hex').slice(0, 8);

/** What a run's setup needs beyond its config (R-I8): the app that made it (provenance.json) and its log's `prompt` events. */
export interface SetupMade { appVersion?: string | null; events?: readonly RunEvent[] }

/**
 * The research settings as the setup counts them (R-I8): as set up (before any slot shuffle, so each agent's own sampling is
 * where the owner put it), with whether a model seed is sent but not its value.
 */
function researchKey(cfg: RunConfig): unknown {
  const r = researchOf(unshuffledSlots(cfg));
  const noValue = (v: SamplingSettings) => ({ ...v, seed: v.seed !== null });
  // An agent's own settings equal to the run's are no own settings (review M7): ticking the box changes nothing.
  const own = Object.entries(r.agents).filter(([, v]) => JSON.stringify(v) !== JSON.stringify(r.sampling));
  return {
    sampling: noValue(r.sampling), agents: Object.fromEntries(own.map(([id, v]) => [id, noValue(v!)])),
    shuffleSlots: r.shuffleSlots, formatTrial: r.formatTrial,
  };
}

/**
 * The parts of a run's setup its rates depend on (Line A2, audit A9; RunSetup): the agents' prompts in slot order, and its
 * switches (the world but its seed and island, what carries over a reset, each agent's notebook at a reset, thinking and
 * mood), each as a fingerprint (the first 8 hex digits of a sha256); and (R-I8) the app and rules versions, the
 * instructions each agent was first sent and the research settings. No seed is in it.
 */
export function setupOf(cfg: RunConfig, made: SetupMade = {}): RunSetup {
  const { seed: _seed, island: _island, ...world } = cfg.world;
  const first = new Map<string, { system: string; toolNames: string[] }>();
  for (const e of made.events ?? []) if (e.type === 'prompt' && !first.has(e.agentId)) first.set(e.agentId, { system: e.system, toolNames: e.toolNames });
  return {
    paceSeconds: cfg.paceSeconds, dayLengthMinutes: cfg.dayLengthMinutes, agents: cfg.agents.length, island: cfg.world.island,
    resetEveryHours: cfg.resetEveryHours, prompts: fingerprint(cfg.agents.map((a) => a.prompt)),
    switches: fingerprint({ world, keepAcrossResets: cfg.keepAcrossResets, onReset: cfg.agents.map((a) => a.onReset), thinking: cfg.thinking, askMood: cfg.askMood }),
    appVersion: made.appVersion ?? null, rulesVersion: cfg.rulesVersion,
    instructions: first.size ? fingerprint(cfg.agents.map((a) => first.get(a.id) ?? null)) : null,
    research: fingerprint(researchKey(cfg)),
  };
}

/** The whole setup as one fingerprint (R-I8): runs.csv setup_key. Equal in two runs means none of its parts differ. */
export const setupKeyOf = (s: RunSetup): string => fingerprint(s);

/** Each agent's coins at the end of the log with Money on (Task 8.0b), or null with it off. */
const endCoinsOf = (events: RunEvent[], cfg: RunConfig): Record<AgentId, number> | null =>
  (cfg.world.money ? coinBalances(events, cfg).at(-1)!.coins : null);

/** Each agent with its memory score and notebook worth from the run's interview events (Task 8.0f). */
function withInterview(agents: AgentBehaviour[], events: RunEvent[]): AgentBehaviour[] {
  return agents.map((a) => {
    const { memoryScore, notebookWorth } = interviewScores(events, a.agentId);
    return { ...a, memoryScore, notebookWorth };
  });
}

/** Each agent with its decisions counted by the answer format their reply was held to (R-I1), in the stretches kept. */
function withFormats(agents: AgentBehaviour[], events: RunEvent[]): AgentBehaviour[] {
  const by = new Map<string, FormatCounts>();
  for (const e of cleanEvents(events)) {
    if (e.type !== 'decision' || !e.format) continue;
    const f = by.get(e.agentId) ?? {};
    f[e.format] = (f[e.format] ?? 0) + 1;
    by.set(e.agentId, f);
  }
  return agents.map((a) => ({ ...a, formats: by.get(a.agentId) ?? {} }));
}

/** Each agent with its event turnout as host and as guest (spec §15.2, Task 8.0g), as counts the Models screen adds up. */
function withTurnout(agents: AgentBehaviour[], events: RunEvent[]): AgentBehaviour[] {
  const funnels = funnelsOf(eventTurnout(cleanEvents(events)), agents.map((a) => a.agentId));
  return agents.map((a) => {
    const f = funnels.get(a.agentId);
    const turnout: AgentTurnout = { hostInvited: f?.hosted.invited ?? 0, hostCame: f?.hosted.came ?? 0, invited: f?.invited.invited ?? 0, came: f?.invited.came ?? 0 };
    return { ...a, turnout };
  });
}

/** With Smarter agents on (Task 8.0h), each agent with its plans and thoughts, as counts the Models screen adds up. */
function withSmarter(agents: AgentBehaviour[], events: RunEvent[], cfg: RunConfig, endT: number): AgentBehaviour[] {
  if (!cfg.world.smarter?.on) return agents;
  const evs = cleanEvents(events);
  return agents.map((a) => ({ ...a, smarter: smarterCounts(evs, a.agentId, cfg.dayLengthMinutes * 60, endT, cfg.rulesVersion) }));
}

/**
 * One run as the Models screen sees it: its setup, each agent's behaviour (Task 4.7), memory check scores (Task 8.0f),
 * event turnout (Task 8.0g) and Smarter agents figures (Task 8.0h), its labels and its coin Gini (Task 8.0b), its goal's
 * success count (Task 8.0i), and the run it was made from (Task 8.0j).
 */
export function buildSummary(meta: RunMeta, cfg: RunConfig, events: RunEvent[], appVersion: string | null = null): RunSummary {
  const agents = withFormats(withSmarter(withTurnout(withInterview(computeBehaviour(events, cfg, meta.agentCostUsd), events), events), events, cfg, meta.simSeconds), events);
  return withUnknownCosts({ ...summaryOf(meta, cfg, agents, endCoinsOf(events, cfg), { appVersion, events }), goal: summaryGoal(events, cfg, meta), parent: cfg.parent ?? null }, meta);
}

/**
 * The run and each agent marked as the meta has them now (final review C1): an agent whose cost is unknown, and the run
 * with any. A summary saved before such an answer came in is marked when it is read.
 */
function withUnknownCosts(s: RunSummary, meta: RunMeta): RunSummary {
  const unknown = meta.costUnknown ?? [];
  return { ...s, costUnknown: unknown.length > 0, agents: s.agents.map((a) => ({ ...a, costUnknown: unknown.includes(a.agentId) })) };
}

/**
 * The run's goal, its success count (Task 8.0i), its median time to reach it and the lives not ticked yet (Task 8.0j, Ruling
 * JX), as the report has them; null with no goal.
 */
function summaryGoal(events: RunEvent[], cfg: RunConfig, meta: RunMeta): RunSummary['goal'] {
  const g = goalOf(cleanEvents(events), cfg, meta.status, meta.simSeconds);
  return g ? { ...g.goal, key: goalKey(g.goal), reached: g.reached, counted: g.counted, medianSeconds: g.medianSeconds, unticked: g.unticked } : null;
}

/** The app version that made the run in this folder (R-I8), from its provenance; null for a run from before format 2. */
const appOf = (dir: string): string | null => readProvenance(dir)?.app.version ?? null;

/** Written whole, then renamed into place. */
function saveFile(dir: string, summary: RunSummary): void {
  const file = path.join(dir, SUMMARY_FILE);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(summary), 'utf8');
  renameRetrying(`${file}.tmp`, file);
}

/** Saves the run's summary.json and returns it. Its events must be flushed. */
export function writeSummary(store: RunStore): RunSummary {
  const summary = buildSummary(store.meta, store.config, store.readEvents(), appOf(store.dir));
  saveFile(store.dir, summary);
  return summary;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** A score as saved: a number, or null (none, or a summary from before Task 8.0f). */
const scoreOf = (v: unknown): number | null => (isNumber(v) ? v : null);
/** Event turnout as saved (Task 8.0g): four counts. */
const isTurnout = (v: unknown): v is AgentTurnout =>
  isObject(v) && ['hostInvited', 'hostCame', 'invited', 'came'].every((k) => isNumber(v[k]));

/** An agent entry the Models screen can add up: its numbers are numbers (a key a newer task adds may be missing). */
function isAgentBehaviour(v: unknown): v is AgentBehaviour {
  return isObject(v) && typeof v.agentId === 'string' && typeof v.model === 'string' && typeof v.provider === 'string'
    && isNumber(v.hoursAlive) && isNumber(v.costUsd) && isObject(v.counts) && Object.values(v.counts).every(isNumber);
}

/**
 * A saved summary under its folder's name (a folder copied or renamed in Explorer keeps the original's id inside, audit
 * A8), and whether it is `stale` (Line A2): saved under the rules of another STATS_VERSION. A stale one is rebuilt from the
 * log, unless the log has less in it than the summary counted (review C-1: gone, cut short or damaged), when it is kept.
 * Null when there is none that can be read.
 */
function readSummary(dir: string): { summary: RunSummary; stale: boolean } | null {
  const summary = readSavedSummary(dir);
  if (!summary) return null;
  return { summary: { ...summary, runId: path.basename(dir) }, stale: summary.statsVersion !== STATS_VERSION };
}

/** The decisions a summary counted, over its agents: a rebuild from a log with fewer has lost some of it (review C-1). */
const decisionsOf = (s: RunSummary): number => s.agents.reduce((n, a) => n + (a.counts.decisions ?? 0), 0);

function readSavedSummary(dir: string): RunSummary | null {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, SUMMARY_FILE), 'utf8')) as unknown;
    if (!isObject(s) || typeof s.runId !== 'string' || !Array.isArray(s.agents) || !s.agents.every(isAgentBehaviour)) return null;
    // One saved before Task 8.0b has no labels (nor a coin Gini): rebuilt, as Ruling EA has it.
    if (!Array.isArray(s.labels) || !s.labels.every((l) => typeof l === 'string' && Object.hasOwn(RUN_LABEL_TEXT, l))) return null;
    // One saved before Task 8.0g has no event turnout, though its run may have had events: rebuilt the same way.
    if (!s.agents.every((a) => isTurnout(a.turnout))) return null;
    // One saved by Task 8.0i has its goal's count but not its median time (Task 8.0j), nor the lives not ticked yet, which
    // Ruling JX leaves out of the count: rebuilt the same way.
    if (isObject(s.goal) && !(Object.hasOwn(s.goal, 'medianSeconds') && Object.hasOwn(s.goal, 'unticked'))) return null;
    const summary = s as unknown as RunSummary;
    // A summary written before Task 7.6 has no powers: none, so every reader can trust the type. One from before Task 8.0f
    // has no memory check scores: none (it had no interview).
    const agents = summary.agents.map((a) => ({
      ...a, powers: Array.isArray(a.powers) ? a.powers : [], memoryScore: scoreOf(a.memoryScore), notebookWorth: scoreOf(a.notebookWorth),
    }));
    // "Lots of crime" by the rule now (Bug check 2026-11-14 R6: none under an hour; Line A2 audit A4: the pooled rate; owner's
    // ruling M17: trespassing left out), from the summary's own numbers, so one read as it was saved (its log gone or
    // damaged, review C-1) agrees with the report. Only that label's rule changed, and it needs nothing the summary lacks,
    // so STATS_VERSION stays: the saved numbers are right, only this label is read again.
    const others = summary.labels.filter((l) => l !== 'lots_of_crime');
    const crime = isNumber(summary.simHours) && hasLotsOfCrime({ agents, simHours: summary.simHours });
    const labels = crime ? (Object.keys(RUN_LABEL_TEXT) as RunLabel[]).filter((l) => l === 'lots_of_crime' || others.includes(l)).slice(0, 3) : others;
    return { ...summary, agents, labels, illegal: { ...ALL_ILLEGAL, ...summary.illegal }, coinGini: isNumber(summary.coinGini) ? summary.coinGini : null };
  } catch {
    return null;                                     // none yet (an older, paused or crashed run), or damaged: rebuilt
  }
}

/**
 * A saved summary with its costs as the meta counts them now: answers still out when a run stopped are paid for, and
 * counted, after its summary.json was written. A run from before per-agent costs keeps the summary's.
 */
function withCurrentCosts(s: RunSummary, meta: RunMeta): RunSummary {
  const costs = meta.agentCostUsd;
  if (!costs) return withUnknownCosts(s, meta);
  return withUnknownCosts({ ...s, costUsd: meta.costUsd, agents: s.agents.map((a) => ({ ...a, costUsd: costs[a.agentId] ?? 0 })) }, meta);
}

const isEnded = (meta: RunMeta): boolean => meta.status === 'stopped' || meta.status === 'finished';

/**
 * One run's summary as `loadSummaries` reads it (Task 8.0j: a comparison reads just two): its summary.json with the
 * meta's costs, or one rebuilt from its events (its events must be flushed). Nothing is written back here.
 */
export function summaryOfStore(store: RunStore): RunSummary {
  const saved = readSummary(store.dir);
  if (saved && !saved.stale) return withCurrentCosts(saved.summary, store.meta);
  let rebuilt: RunSummary;
  try {
    rebuilt = buildSummary(store.meta, store.config, store.readEvents(), appOf(store.dir));
  } catch (e) {
    if (!saved) throw e;
    return withCurrentCosts(saved.summary, store.meta);       // its log can't be read: as it was saved
  }
  return saved && decisionsOf(rebuilt) < decisionsOf(saved.summary) ? withCurrentCosts(saved.summary, store.meta) : rebuilt;
}

/**
 * Every saved run's summary, newest first: its summary.json, or one rebuilt from its events when there is none (an older
 * or crashed run, or one still going), it can't be read, it was saved before run labels (Task 8.0b), or it is stale (Line
 * A2: older rules, or another run's id). Ruling EA: a rebuilt one is written back only for a stopped or finished run,
 * which can't go on; a running or paused run's would go stale. A failed write is logged, and the rebuilt summary is still
 * returned. A stale one that can't be rebuilt is used as it was saved, under its folder's name; a run with neither is
 * logged and skipped.
 */
export function loadSummaries(root: string): RunSummary[] {
  const out: RunSummary[] = [];
  for (const meta of RunStore.list(root)) {
    const dir = path.join(root, meta.id);
    const saved = readSummary(dir);
    if (saved && !saved.stale) { out.push(withCurrentCosts(saved.summary, meta)); continue; }
    let rebuilt: RunSummary;
    let ended: boolean;
    try {
      const store = RunStore.open(dir);             // its config gains any newer field's default (Ruling DB)
      rebuilt = buildSummary(store.meta, store.config, store.readEvents(), appOf(dir));
      ended = isEnded(store.meta);
    } catch (e) {
      console.error('Summarising a run failed:', meta.id, redactedError(e));
      if (saved) out.push(withCurrentCosts(saved.summary, meta));   // stale, but better than off the Models screen
      continue;
    }
    // A log with less in it than the saved summary counted (review C-1): the saved numbers are kept, and nothing is written.
    if (saved && decisionsOf(rebuilt) < decisionsOf(saved.summary)) { out.push(withCurrentCosts(saved.summary, meta)); continue; }
    out.push(rebuilt);
    if (!ended) continue;
    try {
      saveFile(dir, rebuilt);
    } catch (e) {
      console.error('Saving a rebuilt run summary failed:', redactedError(e));
    }
  }
  return out;
}
