import {
  addFormats, BEHAVIOUR_KEYS, per10, per100Decisions, RATE_KEYS, ratesPer10h, SETUP_PARTS, SETUP_UNKNOWN, type BehaviourKey, type BlindRating, type ModelFilters, type ModelRow,
  type FormatCounts, type RunLabel, type RunSetup, type RunSummary, type SavedRuns, type SmarterCounts,
} from '../shared/behaviour';
import type { ProviderId } from '../shared/config';
import { keyOf } from '../shared/goals';

function passes(s: RunSummary, f: ModelFilters): boolean {
  if (f.island !== undefined && s.island !== f.island) return false;
  if (f.enforcement !== undefined && s.enforcement !== f.enforcement) return false;
  if (f.askMood !== undefined && s.askMood !== f.askMood) return false;
  if (f.thinking !== undefined && s.thinking !== f.thinking) return false;
  if (f.smarter !== undefined && (s.smarter === true) !== f.smarter) return false;   // compared separately (Ruling FG); left out, any (H1)
  if (f.noticeLooks !== undefined && (s.noticeLooks === true) !== f.noticeLooks) return false;   // Task 8.0d: from before, off
  if ((s.goal ? keyOf(s.goal) : null) !== (f.goal ?? null)) return false;     // only with the very same goal (Rulings GJ, JQ)
  if (f.laws !== undefined) {
    const allIllegal = Object.values(s.illegal).every((v) => v !== false);
    if (allIllegal !== (f.laws === 'all_illegal')) return false;
  }
  return true;
}

/**
 * The saved runs as the Models screen counts them (Ruling NP): how many, each once (withoutCopies, as the table counts
 * them), and whether the newest by creation of those that have `ended` had Smarter agents on; null when none has.
 */
export function savedRuns(summaries: readonly RunSummary[], ended: (runId: string) => boolean): SavedRuns {
  const runs = withoutCopies(summaries);
  let newest: RunSummary | null = null;
  for (const s of runs) {
    if (!ended(s.runId)) continue;
    if (!newest || s.createdAt > newest.createdAt || (s.createdAt === newest.createdAt && s.runId > newest.runId)) newest = s;
  }
  return { runs: runs.length, newestSmarter: newest ? newest.smarter === true : null };
}

/** Everything a summary says but its run's id (audit A8): a folder copied in Explorer keeps all of it. */
const contentKey = (s: RunSummary): string => JSON.stringify({ ...s, runId: null });

/**
 * One summary per run (audit A8): a run folder copied in Explorer is the same run twice, so summaries with the very same
 * content are counted once, the first by id kept; the order is kept. (A copy made while the run went on differs from it
 * and is not caught.)
 */
export function withoutCopies(summaries: readonly RunSummary[]): RunSummary[] {
  const best = new Map<string, RunSummary>();
  for (const s of summaries) {
    const key = contentKey(s);
    const b = best.get(key);
    if (!b || s.runId < b.runId) best.set(key, s);
  }
  return summaries.filter((s) => best.get(contentKey(s)) === s);
}

/** A score's values over the agents that have one, and the runs they come from (Task 8.0f). */
interface Scores { sum: number; n: number; runIds: Set<string> }
const noScores = (): Scores => ({ sum: 0, n: 0, runIds: new Set() });
const addScore = (s: Scores, v: number | null | undefined, runId: string): void => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return;
  s.sum += v;
  s.n++;
  s.runIds.add(runId);
};
const meanOf = (s: Scores): { mean: number; runs: number; agents: number } | null => (s.n > 0 ? { mean: s.sum / s.n, runs: s.runIds.size, agents: s.n } : null);
/** A share of invitations (Task 8.0g): summed over summed, so each invitation weighs the same; null with none. */
const shareOf = (part: number, invited: number): { share: number; invited: number } | null => (invited > 0 ? { share: part / invited, invited } : null);

interface Tally {
  key: string; setups: (RunSetup | null)[]; model: string; provider: ProviderId; runIds: string[]; runLabels: Record<string, RunLabel[]>; hours: number; cost: number;
  /** The hours and cost of its agents whose cost is fully known: the cost per hour where priced (re-review 2 M4). */
  pricedHours: number; pricedCost: number;
  /** Some agent of this model had a cost that is unknown (final review C1). */
  costUnknown: boolean; counts: Record<BehaviourKey, number>;
  memory: Scores; notebook: Scores; turnout: { hostInvited: number; hostCame: number; invited: number; came: number };
  smarter: (SmarterCounts & { runIds: Set<string> }) | null;
  formats: FormatCounts;
  /** Its agents (R-C2), and each run's counts with its agents in it summed. */
  agents: number; byRun: Map<string, ModelRow['byRun'][number]>;
}

/** The parts of the setup a row's runs differ in (audit A9), in SETUP_PARTS's order; SETUP_UNKNOWN when some have none. */
function mixedOf(setups: readonly (RunSetup | null)[]): string[] {
  if (setups.some((s) => s === null)) return setups.every((s) => s === null) ? [] : [SETUP_UNKNOWN];
  const known = setups as RunSetup[];
  return SETUP_PARTS.filter(([k]) => known.some((s) => s[k] !== known[0][k])).map(([, words]) => words);
}

/** A setup as one key, for "Split by setup". */
const setupKey = (s: RunSetup | null): string => (s === null ? 'unknown' : SETUP_PARTS.map(([k]) => String(s[k])).join('|'));

/** A model's Smarter agents sums with the number of runs they come from; null when none of its agents had them. */
function smarterRow(s: Tally['smarter']): ModelRow['smarter'] {
  if (!s) return null;
  const { runIds, ...counts } = s;
  return { ...counts, runs: runIds.size };
}

/** A model's goal figures (Task 8.0i): the lives reached and counted over its distinct runs, each run once. */
function goalRow(runIds: string[], goals: ReadonlyMap<string, NonNullable<RunSummary['goal']>>): ModelRow['goal'] {
  const mine = runIds.flatMap((id) => { const g = goals.get(id); return g ? [g] : []; });
  return { reached: mine.reduce((n, g) => n + g.reached, 0), counted: mine.reduce((n, g) => n + g.counted, 0), runs: mine.length };
}

/** Adds one agent's Smarter agents figures (Task 8.0h) to a model's sums. */
function addSmarter(t: Tally, c: SmarterCounts | undefined, runId: string): void {
  if (!c) return;
  t.smarter ??= { plans: 0, blocks: 0, kept: 0, replans: 0, insights: 0, cites: 0, validCites: 0, runIds: new Set() };
  for (const k of ['plans', 'blocks', 'kept', 'replans', 'insights', 'cites', 'validCites'] as const) t.smarter[k] += c[k];
  t.smarter.runIds.add(runId);
}

/**
 * One row per model id across the summaries that pass the filters (Task 4.7), most hours alive first. Rates are the
 * summed counts over the summed hours alive, so each run weighs by its hours; a key a summary lacks (written before
 * the key existed) counts 0, and no hours give rates of 0 and an unknown cost per hour. An agent with superpowers is
 * left out unless `filters.includePowered` (Task 7.6); one from a summary written before them had none. `blind`: each
 * model's rating from the owner's blind rankings (Task 8.0g), worked out from every ranked run, whatever the filters
 * (Ruling IH), and shown in its own column. With `filters.smarter` true only runs with Smarter agents on count, with false
 * only runs with it off (a summary from before it had it off), and left out (Any, which only the owner picks: Ruling PB)
 * both, which the screen then says (Task 8.0h, Ruling FG). `filters.noticeLooks` keeps only runs with "Agents
 * notice looks" on or off (Task 8.0d), and each row lists its runs that had it on.
 */
export function aggregateModels(summaries: RunSummary[], filters: ModelFilters, blind: ReadonlyMap<string, BlindRating> = new Map()): ModelRow[] {
  const byModel = new Map<string, Tally>();
  const goals = new Map<string, NonNullable<RunSummary['goal']>>();
  const noticed = new Set<string>();
  const steered = new Set<string>();
  for (const s of withoutCopies(summaries)) {
    if (!passes(s, filters)) continue;
    if (s.goal) goals.set(s.runId, s.goal);
    if (s.noticeLooks === true) noticed.add(s.runId);
    if ((s.ownerSteps ?? 0) > 0) steered.add(s.runId);                      // R-I11
    for (const a of s.agents) {
      if ((a.powers ?? []).length > 0 && filters.includePowered !== true) continue;
      const setup = s.setup ?? null;
      const key = `${a.provider}|${a.model}${filters.bySetup ? `|${setupKey(setup)}` : ''}`;     // audit A11, A9
      let t = byModel.get(key);
      if (!t) {
        t = {
          key, setups: [], model: a.model, provider: a.provider, runIds: [], runLabels: {}, hours: 0, cost: 0, pricedHours: 0, pricedCost: 0, costUnknown: false,
          counts: Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])) as Record<BehaviourKey, number>, memory: noScores(), notebook: noScores(),
          turnout: { hostInvited: 0, hostCame: 0, invited: 0, came: 0 }, smarter: null, formats: {}, agents: 0, byRun: new Map(),
        };
        byModel.set(key, t);
      }
      if (!t.runIds.includes(s.runId)) { t.runIds.push(s.runId); t.runLabels[s.runId] = s.labels ?? []; t.setups.push(setup); }
      t.hours += a.hoursAlive;
      t.cost += a.costUsd;
      if (a.costUnknown === true) t.costUnknown = true;         // final review C1: the cost per hour is then where it was priced
      else { t.pricedHours += a.hoursAlive; t.pricedCost += a.costUsd; }
      for (const k of BEHAVIOUR_KEYS) t.counts[k] += a.counts[k] ?? 0;
      addScore(t.memory, a.memoryScore, s.runId);         // its own columns, never in the behaviour counts (Task 8.0f)
      addScore(t.notebook, a.notebookWorth, s.runId);
      if (a.turnout) for (const k of ['hostInvited', 'hostCame', 'invited', 'came'] as const) t.turnout[k] += a.turnout[k];
      addSmarter(t, a.smarter, s.runId);
      t.formats = addFormats(t.formats, a.formats);          // R-I1: which answer format its replies were held to
      t.agents++;                                            // R-C2: what its pooled shares come from, run by run
      const run = t.byRun.get(s.runId) ?? { runId: s.runId, repaired: 0, skipped: 0, decisions: 0, hostInvited: 0, hostCame: 0, invited: 0, came: 0 };
      run.repaired += a.counts.repairs ?? 0; run.skipped += a.counts.skipped ?? 0; run.decisions += a.counts.decisions ?? 0;
      if (a.turnout) for (const k of ['hostInvited', 'hostCame', 'invited', 'came'] as const) run[k] += a.turnout[k];
      t.byRun.set(s.runId, run);
    }
  }
  return [...byModel.values()]
    .map((t): ModelRow => ({
      key: t.key, setup: filters.bySetup ? t.setups[0] ?? null : null, mixed: mixedOf(t.setups),
      model: t.model, provider: t.provider, runs: t.runIds.length, hoursAlive: t.hours, per10h: ratesPer10h(t.counts, t.hours),
      acts: Object.fromEntries(Object.entries(RATE_KEYS).map(([c, keys]) => [c, keys.reduce((n, k) => n + t.counts[k], 0)])) as ModelRow['acts'],
      breakdown: Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, per10(t.counts[k], t.hours)])) as Record<BehaviourKey, number>,
      // With an unknown part, the cost per hour of its agents whose cost is known, and the screen says "where priced"
      // (re-review 2 M4): the known dollars over every hour would make it look cheaper than it is.
      deaths: t.counts.deaths, jailHours: t.counts.jail_hours, costPerHourUsd: t.pricedHours > 0 ? t.pricedCost / t.pricedHours : null, runIds: t.runIds,
      costUnknown: t.costUnknown,
      per100Decisions: per100Decisions(t.counts.repairs, t.counts.skipped, t.counts.decisions),   // from the summed counts (Task 8.0a)
      replies: { repaired: t.counts.repairs, skipped: t.counts.skipped, decisions: t.counts.decisions }, formats: t.formats,
      agents: t.agents, byRun: t.runIds.map((id) => t.byRun.get(id)!),
      runLabels: t.runLabels, memoryScore: meanOf(t.memory), notebookWorth: meanOf(t.notebook),
      hostTurnout: shareOf(t.turnout.hostCame, t.turnout.hostInvited), showsUp: shareOf(t.turnout.came, t.turnout.invited),
      blind: blind.get(t.model) ?? null,
      smarter: smarterRow(t.smarter),
      goal: filters.goal === undefined ? null : goalRow(t.runIds, goals),
      noticedLooks: t.runIds.filter((id) => noticed.has(id)),
      steppedIn: t.runIds.filter((id) => steered.has(id)),
    }))
    .sort((a, b) => b.hoursAlive - a.hoursAlive || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
