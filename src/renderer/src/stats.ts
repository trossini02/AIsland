import type { RunSetup } from '../../shared/behaviour';
import { wilson } from '../../shared/stats';

/**
 * The uncertainty beside the shares the report and the Models screen show (Line A2): the 95% Wilson interval, in whole per
 * cents, and the plain notes that go with it.
 */

/**
 * A share as per cents, without the sign: whole, but with one decimal under 1% and over 99% (review M1), so an interval
 * never reads "0–0%"; under 0.05% (not 0) "<0.1", over 99.95% (not 100) ">99.9".
 */
function pc(v: number): string {
  const p = v * 100;
  if (p > 0 && p < 1) return p < 0.05 ? '<0.1' : p.toFixed(1);
  if (p > 99 && p < 100) return p > 99.95 ? '>99.9' : p.toFixed(1);
  return String(Math.round(p));
}

/** "95% CI 21–57%"; null with nothing counted. */
export function ciText(x: number, n: number): string | null {
  const ci = wilson(x, n);
  return ci ? `95% CI ${pc(ci.low)}–${pc(ci.high)}%` : null;
}

/** "2 of 3 (67%; 95% CI 21–94%)"; null with nothing counted (shown as "none"). */
export function shareWithCi(x: number, n: number): string | null {
  return n > 0 ? `${x} of ${n} (${pc(x / n)}%; ${ciText(x, n)})` : null;
}

const livesWord = (n: number): string => `${n} ${n === 1 ? 'life' : 'lives'}`;

/**
 * The goal's interval, said with what it is over: "95% confidence interval (Wilson): 21–57%, from 24 lives." With `runs`
 * (the Models screen, which adds up lives from several runs), it says how many, and that it treats every life as an
 * independent try. Null with no life counted.
 */
export function goalCiText(g: { reached: number; counted: number; runs?: number }): string | null {
  const ci = wilson(g.reached, g.counted);
  if (!ci) return null;
  const head = `95% confidence interval (Wilson): ${pc(ci.low)}–${pc(ci.high)}%, from ${livesWord(g.counted)}`;
  // R-C2: lives of one run share the island and, by default, the notebooks, so even one run's interval is too narrow.
  if (g.runs === undefined) return `${head}. It treats every life as an independent try, which lives in one run are not, so the true range is likely wider.`;
  return `${head} in ${g.runs} ${g.runs === 1 ? 'run' : 'runs'}. It treats every life as an independent try, so the true range is likely wider.`;
}

/**
 * The note beside one run's shares (R-C2): an agent's invitations, conversations or plan blocks in one run are not
 * independent tries, so its intervals look surer than they are. `what`: one try, in the singular ("invitation").
 */
export const independentNote = (what: string): string =>
  `Each 95% interval treats every ${what} as an independent try, which in one run they are not, so the true range is likely wider.`;

/**
 * The note beside the Models screen's shares, which pool a model's decisions and invitations over its agents and runs
 * (R-C2): those come from a few agents in a few runs, so the interval is far too narrow with few runs.
 */
export const POOLED_NOTE = 'Each 95% interval treats every decision or invitation as an independent try. They come from a few agents in a few runs, '
  + 'so with few runs the interval is too narrow; the spread between runs shows how much runs differ.';

/**
 * A share's spread between runs (R-C2): each run's own share, its agents summed, each end with what it is of (review M2:
 * a run with 1 invitation reads "0% (of 1)", never a bare 0%). None from fewer than two runs (a run with nothing to count
 * is left out): "per run: 3% (of 100) and 7% (of 100)" from two, "per run: 2% (of 50) to 9% (of 100) across 3 runs" from
 * more. It shows how much runs differ; it is no interval for the pooled share.
 */
export function perRunSpread(runs: readonly { x: number; n: number }[]): string | null {
  const ends = runs.filter((r) => r.n > 0).sort((a, b) => a.x / a.n - b.x / b.n || a.n - b.n);
  if (ends.length < 2) return null;
  const end = (r: { x: number; n: number }): string => `${pc(r.x / r.n)}% (of ${r.n})`;
  if (ends.length === 2) return `per run: ${end(ends[0])} and ${end(ends[1])}`;
  return `per run: ${end(ends[0])} to ${end(ends[ends.length - 1])} across ${ends.length} runs`;
}

/** Wherever many numbers are compared side by side (audit B13). */
export const MANY_COMPARISONS = 'Many numbers are compared here, so expect some to look different by chance alone.';

/**
 * The same note with how many rates are set side by side (research audit N12), and that nothing adjusts for them; the
 * plain note with one or none. `between` (Compare, review M4): the rates are compared between two runs, one comparison each.
 */
export const comparisonsText = (n: number, between?: string): string => {
  if (n <= 1) return MANY_COMPARISONS;
  const how = between ? `compared ${between}` : 'set side by side';
  return `${n} rates are ${how} here, so expect some to look different by chance alone; nothing adjusts for that.`;
};

const ISLAND: Record<RunSetup['island'], string> = { classic: 'Classic island', full: 'Full island', big: 'Big island' };

/** A setup in words (audit A9): "10 s pace · 20 min days · 3 agents · Full island · reset every 2 h · prompts … · switches …". */
export function setupText(s: RunSetup): string {
  return [
    `${s.paceSeconds} s pace`, `${s.dayLengthMinutes} min days`, `${s.agents} ${s.agents === 1 ? 'agent' : 'agents'}`, ISLAND[s.island] ?? s.island,
    s.resetEveryHours === null ? 'no resets' : `reset every ${Number(s.resetEveryHours.toFixed(4))} h`, `prompts ${s.prompts}`, `switches ${s.switches}`,
    // R-I8: the app, its rules, what the agents were sent and the research settings, where the summary has them.
    s.appVersion !== undefined ? `app ${s.appVersion ?? 'unknown'}` : null, s.rulesVersion !== undefined ? `rules ${s.rulesVersion}` : null,
    s.instructions !== undefined ? `instructions ${s.instructions ?? 'not recorded'}` : null, s.research !== undefined ? `research ${s.research}` : null,
  ].filter((p): p is string => p !== null).join(' · ');
}
