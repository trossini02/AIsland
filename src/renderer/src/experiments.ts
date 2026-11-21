import type { RunConfig } from '../../shared/config';
import type { RunMeta } from '../../shared/events';
import { EXAMPLE_GONE, isExampleRun, linksTo } from '../../shared/example';
import { goalPlaceGone } from '../../shared/goals';

/**
 * Experiment pairs and comparisons as the run list and the report show them (Task 8.0j, spec §16.3-§16.4). The
 * comparison itself is worked out by the main process (src/run/experiments.ts); this only reads the run list.
 */

/** One experiment pair: a run, the run made from it with "Run again", and whether that one's setup changed. */
export interface Pair { first: RunMeta; second: RunMeta; changed: boolean }

const byStart = (a: RunMeta, b: RunMeta): number => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * A run's pairs (spec §16.3): the one it was made from, then each made from it, oldest first. Pairs chain, so a run can
 * be in both. A pair whose other run was deleted is left out (the report says the first run was deleted), and so is one
 * made from another example run than the one listed (review M6, `linksTo`).
 */
export function pairsOf(runs: RunMeta[], runId: string): Pair[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const me = byId.get(runId);
  if (!me) return [];
  const out: Pair[] = [];
  const parent = me.parent ? byId.get(me.parent.runId) : undefined;
  if (me.parent && parent && linksTo(me.parent, parent)) out.push({ first: parent, second: me, changed: me.parent.changed });
  for (const r of [...runs].sort(byStart)) if (r.parent && linksTo(r.parent, me)) out.push({ first: me, second: r, changed: r.parent.changed });
  return out;
}

/** Two runs in the order a comparison reads them: the older one is A. */
export const inOrder = (x: RunMeta, y: RunMeta): [RunMeta, RunMeta] => (byStart(x, y) <= 0 ? [x, y] : [y, x]);

/**
 * What a run's "Compared with" says when the run it was made from isn't in the run list (review N5): its folder is still
 * there but can't be opened, or it was deleted; for one made from an example run, that this app's example is another
 * one, or that it has none (review M6).
 */
export const firstRunGone = (firstId: string, unreadable: readonly string[]): string =>
  (isExampleRun(firstId) ? EXAMPLE_GONE : unreadable.includes(firstId) ? "The first run can't be opened." : 'The first run was deleted.');

/** Only runs that have ended can be compared, so the numbers don't move while the owner reads them (Ruling IQ). */
export const canCompare = (r: Pick<RunMeta, 'status'>): boolean => r.status === 'stopped' || r.status === 'finished';

/** The run list's line beside Compare, for how many runs are ticked. */
export function tickHint(ticked: number): string {
  if (ticked === 0) return 'Tick two finished or stopped runs to compare them.';
  if (ticked === 1) return 'Tick one more run to compare.';
  return ticked === 2 ? 'Two runs ticked.' : 'Tick only two runs to compare them.';
}

/**
 * A chance verdict cut into pieces, its test figures ("p = 0.03", "p < 0.001") marked `whole` so the page sets each on one
 * line (Task 8.5, Taste: a number never breaks from its unit). The pieces join back into the very same text.
 */
export function keepFigures(text: string): { text: string; whole: boolean }[] {
  return text.split(/(\bp [=<] [\d.]*\d)/).filter((t) => t !== '').map((t) => ({ text: t, whole: /^p [=<] [\d.]*\d$/.test(t) }));
}

/** English everywhere (spec §12): the day and month in English whatever the computer's language; times on the 24-hour clock. */
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const TIME_S = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** "Started 13 Nov, 10:32" (the run list's line), to the second with `seconds`; '' for a date that can't be read. */
export function startedLabel(iso: string, seconds = false): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `Started ${DATE.format(d)}, ${(seconds ? TIME_S : TIME).format(d)}`;
}

/**
 * Each run's start line, told apart (review M3): to the minute, and to the second where runs of one name (a "Run again"
 * keeps the name) started in the same minute.
 */
export function startedLabels(runs: readonly Pick<RunMeta, 'id' | 'name' | 'createdAt'>[]): Map<string, string> {
  const key = (r: Pick<RunMeta, 'name' | 'createdAt'>): string => `${r.name}\n${startedLabel(r.createdAt)}`;
  const seen = new Map<string, number>();
  for (const r of runs) seen.set(key(r), (seen.get(key(r)) ?? 0) + 1);
  return new Map(runs.map((r) => [r.id, startedLabel(r.createdAt, (seen.get(key(r)) ?? 0) > 1)]));
}

/**
 * Why "Run again unchanged" can't make this run's setup again, in plain words, or null when it can (Task TR fix round 1):
 * its goal was to meet at a place new islands don't have (`goalPlaceGone`: the running track, Full's track bridge), so
 * only "Run again with a change" can, with another place.
 */
export function unchangedBlocked(config: RunConfig): string | null {
  const place = goalPlaceGone(config);
  return place === null ? null
    : `This run’s goal was to meet at the ${place}, which new islands don’t have. Use “Run again with a change” to pick another place.`;
}
