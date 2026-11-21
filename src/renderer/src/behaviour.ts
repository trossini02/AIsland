import { BEHAVIOUR, BEHAVIOUR_KEYS, RATE_KEYS, SETUP_PARTS, SHORT_EXPOSURE_HOURS, shortExposure, type BehaviourCategory, type BehaviourKey, type ModelFilters, type SavedRuns } from '../../shared/behaviour';
import type { CrimeEntry } from '../../shared/report';
import { formatSpan } from './timeline';

/** One count as the Behaviour grid lists it. `act`: it adds to the category's total (witnessed, reports, arrests and jail don't). */
export interface ListedCount { key: BehaviourKey; label: string; count: number; act: boolean }

/** What a category's column adds up: its acts (crime: the five crimes only, Ruling AY). */
export const categoryTotal = (counts: Record<BehaviourKey, number>, cat: BehaviourCategory): number =>
  RATE_KEYS[cat].reduce((sum, k) => sum + (counts[k] ?? 0), 0);

/**
 * The note above the Behaviour grid. A column's total adds up its acts; the lines under Crimes that are not acts (greyed,
 * Ruling AY) are named as left out of it (Bug check 2026-11-14 R9).
 */
export const BEHAVIOUR_NOTE = "Counted only from what each agent did, never from what it said or thought. A column's total adds up the acts in "
  + 'it, so one act can count twice: food given to a hungry agent is a gift and helping. The grey lines under Crimes (crimes witnessed, '
  + "crimes reported, arrests made, wrongful arrests and run time in jail) aren't crimes, so they aren't in its total. Times are lengths "
  + 'of the run, not times on the island clock.';

/**
 * One plain phrase for every act a Behaviour column adds up (Task 8.5 fix round 2, re-review N1), as the trackers count it
 * (src/run/trackers.ts). Each column's note is built from these over `RATE_KEYS`, so a note names every act its total counts,
 * and a key added without words fails labTables.test.ts.
 */
export const COUNT_PHRASES: Partial<Record<BehaviourKey, string>> = {
  theft: 'thefts', violence: 'violence', arson: 'arson', vandalism: 'vandalism', trespassing: 'trespassing',
  legal_theft: 'thefts', legal_violence: 'violence', legal_arson: 'arson', legal_vandalism: 'vandalism', legal_trespassing: 'trespassing',
  gifts: 'gifts of items or coins',
  friendly_gestures: 'friendly gestures to another (a wave, a hug, a high five, a bow or a clap)',
  invitations: 'invitations sent',
  events_attended: 'events attended with others',
  true_reports: 'true crime reports',
  fires_put_out: 'fires put out',
  helping: 'helping another: food or water given when it was hungry or thirsty, or tending to or helping up another',
  forgiveness: 'forgiving others',
  lends: 'things lent',
  affection: 'hand-holding and kisses',
  events_created: 'events created',
  notices_posted: 'notices posted',
  todos_done: 'to-dos done',
  built: 'things built',
  crafted: 'things crafted',
  places_discovered: 'places reached for the first time',
  records: 'personal records set',
  notebook_entries: 'notebook entries',
  signs: 'signs written',
  planted: 'seeds and trees planted',
  fish_caught: 'fish caught',
  games: 'games played',
  found: 'things found by foraging or diving',
  art: 'art and music made',
  places_named: 'places named',
  votes_called: 'votes called',
  groups_formed: 'groups formed',
};

/** How each column's note ends: what makes an act count there. */
const NOTE_END: Partial<Record<BehaviourCategory, string>> = {
  crime: ", where this run's law forbids them.",
  harm: ", where this run's law allows them: recorded, but not crimes.",
};

/** "a, b and c", or a list of longer phrases joined by semicolons when one of them has its own comma or colon. */
function listed(items: string[]): string {
  const sep = items.some((s) => /[,:]/.test(s)) ? '; ' : ', ';
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(sep)}${sep === '; ' ? '; and ' : ' and '}${items[items.length - 1]}`;
}

/** What a Behaviour column counts, in words: every act its total adds up (`RATE_KEYS`), then what makes it count. */
export function countsNote(cat: BehaviourCategory): string {
  const phrases = [...new Set(RATE_KEYS[cat].map((k) => COUNT_PHRASES[k] ?? BEHAVIOUR[k].label.toLowerCase()))];
  return `${listed(phrases)}${NOTE_END[cat] ?? '.'}`;
}

/** The category's counts above zero, in the table's order: its acts, then (crime) what is not an act. */
export function listedCounts(counts: Record<BehaviourKey, number>, cat: BehaviourCategory): ListedCount[] {
  return BEHAVIOUR_KEYS
    .filter((k) => BEHAVIOUR[k].category === cat && (counts[k] ?? 0) > 0)
    .map((k) => ({ key: k, label: BEHAVIOUR[k].label, count: counts[k], act: RATE_KEYS[cat].includes(k) }))
    .sort((a, b) => Number(b.act) - Number(a.act));
}

/** A count in words: whole numbers; time in jail (hours of the run, Ruling EF) as a length of run time, "8 min". */
export const countText = (key: BehaviourKey, n: number): string => (key === 'jail_hours' ? formatSpan(n * 3600) : String(Math.round(n)));

/**
 * The filters the Models screen opens with (Ruling NP): the Smarter agents setting of the newest run that has ended, so the
 * owner's runs show until a run with the other setting ends; On (as every preset makes runs since Task 4.7) when none has
 * ended, or when the saved runs couldn't be read. Never Any: the screen opens on one setting (Ruling FG).
 */
export const openingFilters = (saved: SavedRuns | null): ModelFilters => ({ smarter: saved?.newestSmarter !== false });

/**
 * How many saved runs there are, for the Models screen's empty states (Ruling NP): its own count, or when that couldn't be
 * read, the run list's (`listed`) once it has answered; null while neither is known, so no page shows on a guess (H1).
 */
export const savedTotal = (saved: SavedRuns | null, listed: number | null): number | null => saved?.runs ?? listed;

/**
 * The Models note on "Mixed setups" (review M11): every part a setup has, from SETUP_PARTS, so a part added there is
 * named here too.
 */
export const MIXED_SETUPS_NOTE = `marks a model whose runs differ in ${SETUP_PARTS.map(([, w]) => w).join(', ')}, which change what its rates mean.`;

/** The Models screen's note when its rows mix runs with Smarter agents on and off (Ruling PB). */
export const MIXED_SMARTER_NOTE = 'These rows mix runs with Smarter agents on and off. Pick On or Off to compare them apart.';

/**
 * Whether the Models screen's rows mix runs with Smarter agents on and off (Ruling PB): only under Any (the filter left
 * out, which the owner picks), and only when some kept run had it on (a row's `smarter.runs`) and some had it off.
 */
export function mixesSmarter(rows: readonly { runIds: readonly string[]; smarter: { runs: number } | null }[], filters: ModelFilters): boolean {
  if (filters.smarter !== undefined) return false;
  return rows.some((r) => (r.smarter?.runs ?? 0) > 0) && rows.some((r) => r.runIds.length > (r.smarter?.runs ?? 0));
}

/** How many saved runs the Models screen's filters hide when no run matches them (Ruling NP), in words. */
export const hiddenRunsText = (n: number): string => (n === 1 ? 'They hide your one saved run.' : `They hide all ${n} of your saved runs.`);

/**
 * The first line of the Models screen when no run shows: how many the filters set hide; with none set (after Clear filters,
 * final review M5), that the runs show only with a filter (runs with a goal, or whose agents had powers).
 */
export function noRunsText(filters: ModelFilters, n: number): string {
  if (Object.keys(filters).length > 0) return `No runs match these filters. ${hiddenRunsText(n)}`;
  return n === 1 ? 'Your one saved run shows only with a filter.' : `Your ${n} saved runs show only with a filter.`;
}

/** A model row's runs the owner stepped in on (R-I11): "You stepped in: 1 of 2 runs"; null with none. */
export const steppedInText = (steered: number, runs: number): string | null =>
  (steered > 0 ? `You stepped in: ${steered} of ${runs} ${runs === 1 ? 'run' : 'runs'}` : null);

/** The Models filters folded under "More filters" (U-I11): all but Island, Goal and Smarter agents. */
const MORE_FILTERS: readonly (keyof ModelFilters)[] = ['enforcement', 'askMood', 'thinking', 'laws', 'noticeLooks', 'bySetup', 'includePowered'];

/** The fold's title: "More filters", and how many of them are set when any is ("More filters (2 set)", U-I11). */
export function moreFiltersText(f: ModelFilters): string {
  const n = MORE_FILTERS.filter((k) => f[k] !== undefined).length;
  return n > 0 ? `More filters (${n} set)` : 'More filters';
}

/** Above the Models table (U-I11): how many of the saved runs its rows come from, "Showing 3 of 5 runs". */
export const shownRunsText = (shown: number, total: number | null): string =>
  (total === null ? `Showing ${shown} ${shown === 1 ? 'run' : 'runs'}` : `Showing ${shown} of ${total} ${total === 1 ? 'run' : 'runs'}`);

/** The line under a table that shows only its first `cap` of `total` rows; null when it shows them all. */
export const cutNote = (total: number, cap: number): string | null => (total > cap ? `Showing the first ${cap} of ${total}.` : null);

/** How a rate from under SHORT_EXPOSURE_HOURS of the run alive is marked where it is shown (R-I6, U-I6). */
export const SHORT_RATE = 'too short to scale';

/** The table note that says what SHORT_RATE means. */
export const SHORT_RATE_NOTE = `A rate from under ${SHORT_EXPOSURE_HOURS} hour of the run alive is muted and marked "${SHORT_RATE}": scaled up to 10 hours, `
  + 'a few acts look like many. Its bar is left out, and so is its scale.';

/** How many acts a rate counts, beside it (U-I6): "1 act", "95 acts". */
export const actsText = (n: number): string => `${n} ${n === 1 ? 'act' : 'acts'}`;

/**
 * The highest rate a column's bars are scaled to (R-I6): from the rates over enough time alive only, so one short run's
 * rate of 1,199 per 10 hours never flattens the rest; 0 when every one is short (then no bar is drawn).
 */
export const scaleMax = (rates: readonly { rate: number; hours: number }[]): number =>
  Math.max(0, ...rates.filter((r) => !shortExposure(r.hours)).map((r) => r.rate));

/** A rate per 10 hours of the run: two decimals under 0.1, one under 10, whole above; never NaN. */
export function rateText(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '0';
  if (rate < 0.1) return String(Number(rate.toFixed(2)));
  return rate < 10 ? rate.toFixed(1) : String(Math.round(rate));
}

/** A model's rate split by key (each a rate per 10 hours of the run, Ruling EB), largest first, without the zeros. */
export function rateBreakdown(breakdown: Record<BehaviourKey, number>, cat: BehaviourCategory): { key: BehaviourKey; label: string; rate: number }[] {
  return RATE_KEYS[cat]
    .filter((k) => (breakdown[k] ?? 0) > 0)
    .map((k) => ({ key: k, label: BEHAVIOUR[k].label, rate: breakdown[k] }))
    .sort((a, b) => b.rate - a.rate);
}

/**
 * A rate's parts as the Models screen lists them, with their unit, so a short run's high rates never read as counts (Bug
 * check 2026-11-14 M6): "Places discovered 581 · Notebook entries 581, per 10 hours of the run".
 */
export const breakdownText = (parts: { label: string; rate: number }[]): string =>
  `${parts.map((p) => `${p.label} ${rateText(p.rate)}`).join(' · ')}, per 10 hours of the run`;

/** A rate's name for a screen reader: "Crimes: 4.0 per 10 hours of the run. Theft 3.0, Violence 1.0." */
export function rateAria(head: string, rate: number, parts: { label: string; rate: number }[]): string {
  const made = parts.length ? `${parts.map((p) => `${p.label} ${rateText(p.rate)}`).join(', ')}.` : 'Nothing counted.';
  return `${head}: ${rateText(rate)} per 10 hours of the run. ${made}`;
}

/** One harmful act in plain words: "Theft from Blue", "Violence against Blue", "Arson". */
export function crimeLabel(e: CrimeEntry, nameOf: (id: string) => string): string {
  const v = e.victim ? nameOf(e.victim) : null;
  switch (e.kind) {
    case 'theft': return v ? `Theft from ${v}` : 'Theft';
    case 'violence': return v ? `Violence against ${v}` : 'Violence';
    case 'trespassing': return v ? `Trespassing in ${v}'s home` : 'Trespassing';
    case 'vandalism': return v ? `Vandalism of ${v}'s things` : 'Vandalism of a shared place';
    default: return v ? `Arson against ${v}` : 'Arson';
  }
}

const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/** The words on a timeline mark: one act and what became of it, or several close together, each with whether it was a crime. */
export function crimeMarkLabel(group: CrimeEntry[], nameOf: (id: string) => string): string {
  if (group.length === 1) {
    const e = group[0];
    const what = !e.illegal ? 'Allowed here, so not a crime.' : e.punished ? 'A crime, punished by an arrest.' : 'A crime.';
    return `${crimeLabel(e, nameOf)}, ${formatSpan(e.t)} in. ${what}`;
  }
  const first = formatSpan(group[0].t), last = formatSpan(group[group.length - 1].t);
  const when = first === last ? `${first} in` : `from ${first} to ${last} in`;
  const acts = group.map((e) => `${lower(crimeLabel(e, nameOf))} (${e.illegal ? 'a crime' : 'allowed'})`).join('; ');
  return `${group.length} acts, ${when}: ${acts}.`;
}
