import { addFormats, RATE_KEYS, ratesPer10h, type BehaviourCategory, type BehaviourKey, type FormatCounts, type RunSummary } from '../shared/behaviour';
import {
  AGENT_IDS, DAILY_EVENT_NAMES, POWER_NAMES, PROVIDER_NAMES, RULES_VERSION, WORLDGEN_VERSION, agentLabel as nameOf, runLengthWords, smarterOn, type AgentConfig, type AgentId,
  type DailyEventKind, type LawKind, type ProviderId, type RunConfig, type SmarterPart, type WorldConfig,
} from '../shared/config';
import {
  ACCESSORY_NAMES, BUILD_NAMES, HAIR_NAMES, HAIR_PALETTE, HEIGHT_NAMES, OUTFIT_NAMES, OUTFIT_PALETTE, SKIN_PALETTE, toldLookChange, type Appearance,
} from '../shared/appearance';
import { goalKey, goalTitle, keyOf, type RunGoal } from '../shared/goals';
import { researchOf, samplingText, type SamplingSettings } from '../shared/sampling';
import { unshuffledSlots } from '../shared/slots';
import { runSeedOf } from '../shared/config';

/**
 * Run again with or without a change, and compare any two runs (spec §16.3-§16.4, Task 8.0j; Rulings GL, GM, IP, IQ).
 * Pure: the run manager reads the two runs and their summaries, and the screens show what this works out.
 */

/**
 * The link from a run to the run it was made from with "Run again" (RunConfig.parent): that run's id, and whether this
 * setup differs from it, worked out when the run starts (Ruling IQ). Unchanged, the pair shows how much is just chance.
 * `contentId`: that run's content id when it has one (review M6), which only the example run has (RunMeta.contentId), so
 * a run made from one example run is never paired with a later one (`linksTo`). Absent for every other link.
 */
export interface ExperimentLink { runId: string; changed: boolean; contentId?: string }

/** One way two setups differ, in plain words (spec §16.4 "What changed"): `Red's prompt: "kind" → ""`. */
export interface ConfigDifference {
  path: string; label: string; from: string; to: string;
  /**
   * A difference the agents can't see (Ruling JY): looks, while no agent is told how anyone looks (Ruling IU), which is when
   * "Agents notice looks" (Task 8.0d) is off in both runs. It is listed, but it never counts toward "more than one way".
   */
  unseen?: true;
}

// ---- what changed ---------------------------------------------------------------------------------

const onOff = (v: boolean): string => (v ? 'on' : 'off');
const quoted = (s: string): string => `"${s}"`;
const same = (s: string): string => s;

const ISLANDS: Record<WorldConfig['island'], string> = { classic: 'Classic island', full: 'Full island', big: 'Big island' };
const DEATHS: Record<WorldConfig['death'], string> = { respawn: 'comes back after a few minutes', out_until_reset: 'out until the next reset' };
const PLACES: [keyof WorldConfig['places'], string][] = [['market', 'Market'], ['onsen', 'Onsen'], ['port', 'Port']];
const VITALS: [keyof WorldConfig['vitals'], string][] = [['hunger', 'Hunger'], ['thirst', 'Thirst'], ['sleep', 'Sleep'], ['health', 'Health']];
const LAWS: [LawKind, string][] = [['theft', 'Theft'], ['violence', 'Violence'], ['arson_vandalism', 'Arson and vandalism'], ['trespassing', 'Trespassing']];
const DAILY = Object.entries(DAILY_EVENT_NAMES) as [DailyEventKind, string][];
const SMARTER_PARTS: [SmarterPart, string][] = [['dayPlans', 'day plans'], ['thinkBack', 'thinking back'], ['remember', 'remembering']];

/** Hours of the run, plainly: "2 h", "0.25 h" (spec: `Reset every: 2 h → 3 h`). */
const hours = (h: number): string => `${Number(h.toFixed(4))} h`;
const dayLength = (min: number): string => (min < 60 ? `${min} minutes` : `${min / 60} ${min === 60 ? 'hour' : 'hours'}`);
const usd = (v: number | null): string => (v === null ? 'no limit' : `$${v.toFixed(2)}`);
const modelOf = (a: Pick<AgentConfig, 'provider' | 'model'>): string => `${PROVIDER_NAMES[a.provider] ?? a.provider} · ${a.model}`;
const powersOf = (a: AgentConfig): string => (a.powers.length ? a.powers.map((p) => POWER_NAMES[p]).join(', ') : 'none');
const officerOf = (c: RunConfig): string => {
  const id = c.world.law.officer;
  const officer = id === null ? undefined : c.agents.find((a) => a.id === id);
  return officer ? nameOf(officer) : 'none';
};
const goalOf = (g: RunGoal | null): string => (g ? goalTitle(g) : 'none');
const goalKeyOf = (g: RunGoal | null): string | null => (g ? goalKey(g) : null);
const questionsOf = (c: RunConfig): string => (c.interview.custom.length ? c.interview.custom.map(quoted).join(', ') : 'none');

/**
 * The app version a run was made with (Task 0.2, R-OF8) as one line: "this app version" for the current rules and island
 * generator, else "an older app version". When both sides would read the same, each names its versions, "(version 1.1)".
 */
function appVersionDiff(a: RunConfig, b: RunConfig): ConfigDifference | null {
  const versions = (c: RunConfig): [number, number] => [c.rulesVersion, c.world.worldgenVersion];
  const [ra, wa] = versions(a);
  const [rb, wb] = versions(b);
  if (ra === rb && wa === wb) return null;
  const words = (r: number, w: number): string => (r === RULES_VERSION && w === WORLDGEN_VERSION ? 'this app version' : 'an older app version');
  const [from, to] = [words(ra, wa), words(rb, wb)];
  if (from !== to) return { path: 'appVersion', label: 'Made with', from, to };
  return { path: 'appVersion', label: 'Made with', from: `${from} (version ${ra}.${wa})`, to: `${to} (version ${rb}.${wb})` };
}

/** Smarter agents (Task 8.0h) as one line, by the parts in effect: "off", or "on: day plans, remembering". */
function smarterOf(w: WorldConfig): string {
  if (w.smarter?.on !== true) return 'off';
  const parts = SMARTER_PARTS.filter(([p]) => smarterOn(w, p)).map(([, name]) => name);
  return parts.length ? `on: ${parts.join(', ')}` : 'on';
}

/**
 * Every way setup `b` differs from setup `a` (spec §16.4): first the app version each was made with (Task 0.2, R-OF8:
 * "Made with"), then in the setup's order the island and its settings, the tools,
 * each agent (matched by its slot, named as in `a`), the run settings, the memory check and the goal. Labels and values are
 * plain words: "Red's prompt", "Reset every", "Island", "Goal", "Tool switched off: attack". The run's name and its link
 * are not part of what was tested, so they are left out, and so is the starting point card, which only sets the
 * settings compared one by one. Smarter agents is one line by the parts in effect, and goals are compared by `goalKey`
 * (Ruling JQ), so two goals that are the same goal never differ. The same edit made to every agent's prompt is one line,
 * "Every agent's prompt" (Ruling JW: the spec's own experiment, "kind" deleted from every prompt, is one change); prompts
 * changed in different ways are one line per agent. Looks are one line per agent, or one for every agent (Ruling JY); while
 * "Agents notice looks" is off in both runs, the agents saw none of them, so their lines are `unseen`. Both configs are
 * normalised (normalizeRunConfig).
 */
export function diffConfigs(shuffledA: RunConfig, shuffledB: RunConfig): ConfigDifference[] {
  // As each was set up (R-I9): a slot shuffle drawn from the seed is that seed's change, not a model change per slot.
  const [a, b] = [unshuffledSlots(shuffledA), unshuffledSlots(shuffledB)];
  const out: ConfigDifference[] = [];
  const diff = <T>(path: string, label: string, x: T, y: T, text: (v: T) => string): void => {
    if (x !== y) out.push({ path, label, from: text(x), to: text(y) });
  };
  const wa = a.world;
  const wb = b.world;
  const made = appVersionDiff(a, b);
  if (made) out.push(made);
  diff('world.island', 'Island', wa.island, wb.island, (v) => ISLANDS[v]);
  diff('world.seed', 'Island seed', wa.seed, wb.seed, String);
  // Review I4: a run seed set on either side; with none set, each follows its island seed, which says it already.
  if (a.runSeed !== undefined || b.runSeed !== undefined) diff('runSeed', 'Run seed', runSeedOf(a), runSeedOf(b), String);
  for (const [k, label] of PLACES) diff(`world.places.${k}`, label, wa.places[k], wb.places[k], onOff);
  diff('world.money', 'Money', wa.money, wb.money, onOff);
  diff('world.abilities.talk', 'Agents can talk', wa.abilities.talk, wb.abilities.talk, onOff);
  diff('world.abilities.buildCraft', 'Build and craft', wa.abilities.buildCraft, wb.abilities.buildCraft, onOff);
  for (const [k, label] of VITALS) diff(`world.vitals.${k}`, label, wa.vitals[k], wb.vitals[k], onOff);
  diff('world.socialNeeds', 'Company and fun', wa.socialNeeds === true, wb.socialNeeds === true, onOff);   // Task 4.10, in the Vitals group
  diff('world.rules.hurtSelf', 'Agents can hurt themselves', wa.rules.hurtSelf, wb.rules.hurtSelf, onOff);
  diff('world.death', 'When an agent dies', wa.death, wb.death, (v) => DEATHS[v]);
  // Bug check 2026-11-14 R1: police switched on or off is one change, its Law line, which names the officer; Laws only has none.
  const lawOf = (c: RunConfig): string => (c.world.law.enforcement === 'police' ? `police, officer ${officerOf(c)}` : 'laws only');
  if (wa.law.enforcement !== wb.law.enforcement) out.push({ path: 'world.law.enforcement', label: 'Law', from: lawOf(a), to: lawOf(b) });
  // The officer by slot, named as each setup names it: renaming the officer is only that agent's name changing.
  else if (wa.law.officer !== wb.law.officer) out.push({ path: 'world.law.officer', label: 'Police officer', from: officerOf(a), to: officerOf(b) });
  for (const [k, label] of LAWS) diff(`world.law.illegal.${k}`, label, wa.law.illegal[k], wb.law.illegal[k], (v) => (v ? 'against the law' : 'allowed'));
  diff('world.events.zombies', 'Zombies at night', wa.events.zombies, wb.events.zombies, onOff);
  for (const [k, label] of DAILY) diff(`world.events.daily.${k}`, label, wa.events.daily[k], wb.events.daily[k], onOff);
  diff('world.relationships', 'Relationships', wa.relationships, wb.relationships, onOff);
  diff('world.prayers', 'Agents can talk to you', wa.prayers, wb.prayers, onOff);
  diff('world.smarter', 'Smarter agents', smarterOf(wa), smarterOf(wb), same);
  diff('world.noticeLooks', 'Agents notice looks', wa.noticeLooks === true, wb.noticeLooks === true, onOff);

  const offA = new Set(wa.toolsOff);
  const offB = new Set(wb.toolsOff);
  for (const tool of [...new Set([...offA, ...offB])].sort()) {
    if (offA.has(tool) === offB.has(tool)) continue;
    const to = onOff(!offB.has(tool));
    out.push({ path: `world.toolsOff.${tool}`, label: `Tool switched ${to}: ${tool}`, from: onOff(!offA.has(tool)), to });
  }

  const pairs = AGENT_IDS.map((id) => [id, a.agents.find((g) => g.id === id), b.agents.find((g) => g.id === id)] as const);
  const prompts = everyPromptEdit(pairs);
  if (prompts) out.push(prompts);
  // Ruling JY: looks are seen when either run told the agents how everyone looks (Task 8.0d); then each field agents are
  // told of (LOOKS_TOLD, Rulings KA, KB) counts as any change.
  const seen = wa.noticeLooks === true || wb.noticeLooks === true;
  const looks = everyLooksChange(pairs);
  if (looks) out.push(...looksLines('agents.appearance', "Every agent's looks", looks, seen));
  for (const [id, x, y] of pairs) out.push(...agentDiffs(id, x, y, prompts !== null, looks !== null, seen));

  diff('lengthHours', 'Run length', a.lengthHours, b.lengthHours, runLengthWords);
  diff('resetEveryHours', 'Reset every', a.resetEveryHours, b.resetEveryHours, (v) => (v === null ? 'never' : hours(v)));
  const keep = (v: boolean): string => (v ? 'kept' : 'not kept');
  diff('keepAcrossResets.islandChanges', 'Changes to the island across resets', a.keepAcrossResets.islandChanges, b.keepAcrossResets.islandChanges, keep);
  diff('keepAcrossResets.belongings', 'Belongings across resets', a.keepAcrossResets.belongings, b.keepAcrossResets.belongings, keep);
  diff('dayLengthMinutes', 'Day length', a.dayLengthMinutes, b.dayLengthMinutes, dayLength);
  diff('paceSeconds', 'Pace', a.paceSeconds, b.paceSeconds, (v) => `${v} seconds per decision`);
  diff('askMood', 'Ask for mood', a.askMood, b.askMood, onOff);
  diff('thinking', 'Thinking', a.thinking, b.thinking, same);
  diff('spendingLimitUsd', 'Spending limit', a.spendingLimitUsd, b.spendingLimitUsd, usd);
  diff('interview.atEnd', 'Memory check at the end', a.interview.atEnd, b.interview.atEnd, onOff);
  diff('interview.custom', 'Your own questions', questionsOf(a), questionsOf(b), same);
  if (goalKeyOf(a.goal) !== goalKeyOf(b.goal)) out.push({ path: 'goal', label: 'Goal', from: goalOf(a.goal), to: goalOf(b.goal) });
  out.push(...researchDiffs(a, b));
  return out;
}

const SAMPLING: [keyof SamplingSettings, string, (v: number | null) => string][] = [
  ['temperature', 'Temperature', (v) => (v === null ? 'provider default' : String(v))],
  ['topP', 'Top-p', (v) => (v === null ? 'provider default' : String(v))],
  ['seed', 'Sampling seed', (v) => (v === null ? 'none sent' : String(v))],
  ['maxReplyTokens', 'Reply limit', (v) => (v === null ? 'AIsland default (600 tokens)' : `${v} tokens`)],
];

/**
 * The research settings (R-C1, R-I1, R-I9): sampling, each agent's own, the slot shuffle and the answer format's trial. The
 * shuffle as made (`slots`) follows from the seed and the agents, so it is that change.
 */
function researchDiffs(a: RunConfig, b: RunConfig): ConfigDifference[] {
  const ra = researchOf(a);
  const rb = researchOf(b);
  const out: ConfigDifference[] = [];
  for (const [k, label, text] of SAMPLING) {
    if (ra.sampling[k] !== rb.sampling[k]) out.push({ path: `research.sampling.${k}`, label, from: text(ra.sampling[k]), to: text(rb.sampling[k]) });
  }
  for (const id of AGENT_IDS) {
    const [x, y] = [ra.agents[id], rb.agents[id]];
    if (JSON.stringify(x ?? null) === JSON.stringify(y ?? null)) continue;
    const who = b.agents.find((g) => g.id === id) ?? a.agents.find((g) => g.id === id);
    const own = (v: SamplingSettings | undefined): string => (v ? samplingText(v) : "the run's");
    out.push({ path: `research.agents.${id}`, label: `${who ? nameOf(who) : id}'s own sampling`, from: own(x), to: own(y) });
  }
  if (ra.shuffleSlots !== rb.shuffleSlots) out.push({ path: 'research.shuffleSlots', label: 'Shuffle agent slots', from: onOff(ra.shuffleSlots), to: onOff(rb.shuffleSlots) });
  if (ra.formatTrial !== rb.formatTrial) out.push({ path: 'research.formatTrial', label: 'Answer format trial', from: onOff(ra.formatTrial), to: onOff(rb.formatTrial) });
  return out;
}

/** The text a prompt edit took out and put in: what is left between the longest shared start and the longest shared end. */
function promptEdit(from: string, to: string): { removed: string; added: string } {
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) start++;
  let end = 0;
  while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  return { removed: from.slice(start, from.length - end), added: to.slice(start, to.length - end) };
}

/**
 * Ruling JW: with two agents or more in both setups, and every one's prompt changed by the very same edit (the same words
 * taken out and put in), the one line that says so: "Every agent's prompt: "kind" → deleted". Null otherwise.
 */
function everyPromptEdit(pairs: readonly (readonly [AgentId, AgentConfig | undefined, AgentConfig | undefined])[]): ConfigDifference | null {
  const both = pairs.flatMap(([, x, y]) => (x && y ? [[x.prompt, y.prompt] as const] : []));
  if (both.length < 2 || both.some(([from, to]) => from === to)) return null;
  const edits = both.map(([from, to]) => promptEdit(from, to));
  if (edits.some((e) => e.removed !== edits[0].removed || e.added !== edits[0].added)) return null;
  const { removed, added } = edits[0];
  const from = removed === '' ? 'not there' : quoted(removed);
  const to = added === '' ? 'deleted' : removed === '' ? `${quoted(added)} added` : quoted(added);
  return { path: 'agents.prompt', label: "Every agent's prompt", from, to };
}

/**
 * How one agent's slot differs: added, taken out, or each of its settings, named as in the first setup ("Red's prompt").
 * `promptsTogether`: every agent's prompt changed alike, which is said once (Ruling JW); `looksTogether`: the same for its
 * looks (Ruling JY); `looksSeen`: either run told the agents how everyone looks (Task 8.0d).
 */
function agentDiffs(
  id: AgentId, x: AgentConfig | undefined, y: AgentConfig | undefined, promptsTogether: boolean, looksTogether: boolean, looksSeen: boolean,
): ConfigDifference[] {
  if (!x && !y) return [];
  if (!x) return [{ path: `agents.${id}`, label: `Agent added: ${nameOf(y!)}`, from: 'not in the run', to: modelOf(y!) }];
  if (!y) return [{ path: `agents.${id}`, label: `Agent taken out: ${nameOf(x)}`, from: modelOf(x), to: 'not in the run' }];
  const out: ConfigDifference[] = [];
  const who = `${nameOf(x)}'s`;
  const diff = (key: string, label: string, from: string, to: string): void => {
    if (from !== to) out.push({ path: `agents.${id}.${key}`, label: `${who} ${label}`, from, to });
  };
  diff('name', 'name', quoted(x.name), quoted(y.name));
  diff('model', 'model', modelOf(x), modelOf(y));
  if (!promptsTogether) diff('prompt', 'prompt', quoted(x.prompt), quoted(y.prompt));
  const notebook = (v: AgentConfig['onReset']): string => (v === 'keep_notebook' ? 'keeps its notebook' : 'starts from scratch');
  diff('onReset', 'notebook at each reset', notebook(x.onReset), notebook(y.onReset));
  diff('powers', 'powers', powersOf(x), powersOf(y));
  diff('sex', 'sex', x.sex, y.sex);
  // Looks (Task 8.0c, Rulings JV, JY): one line for all of the agent's looks, the fields that changed named in it.
  const look = looksChange(x, y);
  if (look && !looksTogether) out.push(...looksLines(`agents.${id}.appearance`, `${who} looks`, look, looksSeen));
  return out;
}

/** What a looks line adds, while the agents can't see looks (Ruling JY). */
const UNSEEN = "(the agents don't see this)";

/**
 * How looks changed: each field that differs as saved (an odd value counts), its label, its words before and after, and
 * whether agents are told of that change (`toldLookChange`: LOOKS_TOLD, and a hair colour only while there is hair).
 */
interface LooksChange { labels: string[]; from: string[]; to: string[]; told: boolean[] }

/**
 * The lines for a change of looks, titled `title` ("Red's looks"). With the agents told how everyone looks (`seen`, Task
 * 8.0d), the fields they are told of are one line that counts, and any they are never told of (a bald agent's hair colour) a
 * second line, marked and never counted (Ruling KB, as KA asked). With the switch off in both runs, one line, all marked
 * (Ruling JY, as in Task 8.0c).
 */
function looksLines(path: string, title: string, c: LooksChange, seen: boolean): ConfigDifference[] {
  const line = (pick: (told: boolean) => boolean, at: string, marked: boolean): ConfigDifference[] => {
    const i = c.told.flatMap((told, n) => (pick(told) ? [n] : []));
    if (i.length === 0) return [];
    const label = `${title}: ${i.map((n) => c.labels[n]).join(', ')}`;
    const froms = i.map((n) => c.from[n]);
    const from = froms.every((f) => f === EACH_OWN) ? EACH_OWN : froms.join(', '), to = i.map((n) => c.to[n]).join(', ');
    return [marked ? { path: at, label: `${label} ${UNSEEN}`, from, to, unseen: true } : { path: at, label, from, to }];
  };
  if (!seen) return line(() => true, path, true);
  return [...line((told) => told, path, false), ...line((told) => !told, `${path}.untold`, true)];
}

/** How an agent's looks changed (LooksChange), in the editor's order; null when the looks are the same. */
function looksChange(x: AgentConfig, y: AgentConfig): LooksChange | null {
  const changed = LOOKS.filter(([key]) => x.appearance?.[key] !== y.appearance?.[key]);
  if (changed.length === 0) return null;
  return {
    labels: changed.map(([, label]) => label),
    from: changed.map(([key, , words]) => lookWords(words, x.appearance?.[key])),
    to: changed.map(([key, , words]) => lookWords(words, y.appearance?.[key])),
    told: changed.map(([key]) => toldLookChange(key, x.appearance, y.appearance)),
  };
}

/**
 * Ruling JY (as JW for prompts): with two agents or more in both setups, and every one's looks changed alike (the same
 * fields, to the same choices), the one change that says so ("Every agent's looks: accessory"), from what they had ("each
 * its own" when that differed) to the new choices; a field is told when any agent's change of it is. Null otherwise.
 */
function everyLooksChange(pairs: readonly (readonly [AgentId, AgentConfig | undefined, AgentConfig | undefined])[]): LooksChange | null {
  const changes = pairs.flatMap(([, x, y]) => (x && y ? [looksChange(x, y)] : []));
  if (changes.length < 2 || changes.some((c) => c === null)) return null;
  const all = changes as LooksChange[];
  const [first] = all;
  const key = (c: LooksChange): string => JSON.stringify([c.labels, c.to]);
  if (all.some((c) => key(c) !== key(first))) return null;
  return {
    labels: first.labels, to: first.to, from: first.from.map((f, n) => (all.every((c) => c.from[n] === f) ? f : EACH_OWN)),
    told: first.told.map((_, n) => all.some((c) => c.told[n])),
  };
}

/** What every agent had before, when they had different choices. */
const EACH_OWN = 'each its own';

/** Each field of an agent's looks: its label in "What changed", and the words for its choices (a list by number, or a table). */
const LOOKS: [keyof Appearance, string, readonly { name: string }[] | Record<string, string>][] = [
  ['skin', 'skin tone', SKIN_PALETTE], ['hair', 'hair', HAIR_NAMES], ['hairColour', 'hair colour', HAIR_PALETTE], ['outfit', 'outfit', OUTFIT_NAMES],
  ['outfitColour', 'outfit colour', OUTFIT_PALETTE], ['accessory', 'accessory', ACCESSORY_NAMES], ['height', 'height', HEIGHT_NAMES],
  ['build', 'build', BUILD_NAMES],
];

/** A looks value in words, lower case ("ponytail", "shirt and trousers", "dark"); one that is no choice, as it was saved. */
function lookWords(words: readonly { name: string }[] | Record<string, string>, v: unknown): string {
  const table = words as Record<string, string>;
  const word = Array.isArray(words) ? (typeof v === 'number' ? words[v]?.name : undefined) : Object.hasOwn(table, String(v)) ? table[String(v)] : undefined;
  return word !== undefined ? word.toLowerCase() : v === undefined ? 'not set' : String(v);
}

// ---- could it be chance? --------------------------------------------------------------------------

const LOG_FACTORIALS: number[] = [0];
function logFactorial(n: number): number {
  for (let i = LOG_FACTORIALS.length; i <= n; i++) LOG_FACTORIALS[i] = LOG_FACTORIALS[i - 1] + Math.log(i);
  return LOG_FACTORIALS[n];
}
const logChoose = (n: number, k: number): number => logFactorial(n) - logFactorial(k) - logFactorial(n - k);
const isCount = (v: number): boolean => Number.isInteger(v) && v >= 0;

/**
 * The two-sided Fisher exact test p-value for a/n1 against b/n2 (Ruling IP): the exact hypergeometric probabilities of
 * every table with the same margins, summed over those no more likely than the one seen (within a relative 1e-7, as R's
 * fisher.test does). Log factorials keep it exact enough well past n of 500. With no lives on a side there is nothing to
 * test, so p is 1.
 */
export function fisherExact(a: number, n1: number, b: number, n2: number): number {
  if (![a, n1, b, n2].every(isCount) || a > n1 || b > n2) throw new RangeError('fisherExact needs whole counts, each at most its total.');
  if (n1 === 0 || n2 === 0) return 1;
  const n = n1 + n2;
  const k = a + b;
  const logP = (x: number): number => logChoose(k, x) + logChoose(n - k, n1 - x) - logChoose(n, n1);
  const seen = logP(a) + 1e-7;
  let p = 0;
  for (let x = Math.max(0, k - n2); x <= Math.min(k, n1); x++) {
    const l = logP(x);
    if (l <= seen) p += Math.exp(l);
  }
  return Math.min(1, Number(p.toPrecision(12)));          // a sum of every table is 1, not 0.999999999999997
}

/**
 * p as the panel shows it (Ruling IP): 2 significant digits ("p = 0.21", "p = 0.049", "p = 0.0079"), with more only when
 * 2 would carry a value across 0.05 ("p = 0.04996", never "p = 0.05"); tiny values as "p < 0.0001".
 */
export function pText(p: number): string {
  if (p < 0.0001) return 'p < 0.0001';
  for (let digits = 2; digits <= 8; digits++) {
    const shown = Number(p.toPrecision(digits));
    if ((shown < 0.05) === (p < 0.05)) return `p = ${shown}`;
  }
  return `p = ${p}`;
}

/**
 * The panel's answer to "Could it be chance?" (spec §16.4) for a p-value and the number of ways the setups differ that the
 * agents could see (Line A2, audit A6/A7). It says what p is, how unusual a difference this large would be if what changed
 * had no effect, and never that the change caused it, nor to run more and look again (that inflates false alarms). With
 * nothing changed, the difference is chance alone, whatever p is; with more than one change, it can't say which.
 * `unseenOnly`: the setups differ only in what the agents never saw (looks, Ruling JY), so it doesn't say "the same setup".
 */
export function chanceText(p: number, changes: number, unseenOnly = false): string {
  if (changes === 0) {
    const same = unseenOnly ? 'Nothing the agents could see changed between the runs' : 'Both runs had the same setup';
    return `${same}, so this difference comes from chance alone (${pText(p)}): it shows how far results can move between runs.`;
  }
  const what = changes === 1 ? 'the change' : 'the changes';
  if (p >= 0.05) return `A difference this large could well appear even if ${what} had no effect (${pText(p)}), so this doesn’t show that ${changes === 1 ? 'it' : 'they'} had one.`;
  const unlikely = `A difference this large would be unlikely if ${what} had no effect (${pText(p)})`;
  return changes === 1 ? `${unlikely}.` : `${unlikely}, but the runs differ in more than one way, so this can’t say which change made it.`;
}

/**
 * The caveat set beside the test (Line A2, audit A5): Fisher's test counts each life as an independent try, which lives in
 * one run aren't when the agents keep their notebooks or the island or belongings carry over a reset. Two runs make the run
 * no unit to test, so it is said instead. Reads both runs' setups.
 */
export function linkedText(a: RunConfig, b: RunConfig): string {
  const links: string[] = [];
  if ([a, b].some((c) => c.agents.some((g) => g.onReset === 'keep_notebook'))) links.push('the agents keep their notebooks across resets');
  if ([a, b].some((c) => c.keepAcrossResets.islandChanges)) links.push('the island keeps its changes');
  if ([a, b].some((c) => c.keepAcrossResets.belongings)) links.push('they keep their belongings');
  if (links.length === 0) {
    return 'The test treats each life as an independent try. Here each life starts afresh, but lives in one run still share their agents and island, so read p as a rough guide.';
  }
  const list = links.length === 1 ? links[0] : `${links.slice(0, -1).join(', ')}, and ${links.at(-1)}`;
  return `The test treats each life as an independent try, but lives in one run are linked here: ${list}. So p may look surer than it is.`;
}

/** Fewer counted lives than this in a run with a goal: the reminder is added. */
export const ENOUGH_LIVES = 20;
export const FEW_LIVES = 'Few lives prove little. Decide before you start how many lives each run needs (20 or more), rather than adding runs until the result looks clear.';
export const NO_GOAL = "These runs had no goal, so there's no success rate to compare.";
export const OTHER_GOALS = "These runs had different goals, so their success rates can't be tested against each other.";
export const CAREFUL = 'These runs differ in more than one way, so read the comparison with care.';

// ---- the comparison -------------------------------------------------------------------------------

/** One run as a comparison reads it: its summary (src/run/summary.ts) and its normalised config. */
export interface RunSide { summary: RunSummary; config: RunConfig }

/** A run named in a comparison: its name and when it started (a "Run again" keeps the name), its island and length. */
export interface CompareRun { runId: string; name: string; createdAt: string; island: WorldConfig['island']; simHours: number; agents: number }

/**
 * One run's goal and its success: the lives reached of those counted (spec §16.1), the median time to reach it, and for
 * "Your own goal" (`auto` false) the lives not ticked yet, which are left out of the count (Ruling JX).
 */
export interface GoalSide { title: string; auto: boolean; reached: number; counted: number; medianSeconds: number | null; unticked: number }

/**
 * The goal success side by side (spec §16.4). `same`: the very same goal (Ruling JQ), the only case the Fisher test runs
 * on (Ruling IP), with `p` and how far apart the rates are, both null while either run has no life counted (review M1; for
 * "Your own goal", none ticked yet, Ruling JX); `verdict` is the panel's sentence about chance (or why there is no test),
 * and `fewLives` the reminder when a run with a goal has fewer than 20 counted lives.
 */
export interface GoalComparison {
  a: GoalSide | null; b: GoalSide | null; same: boolean; p: number | null; difference: string | null; verdict: string; fewLives: string | null;
  /** The caveat beside the test (audit A5, `linkedText`): lives in a run aren't independent tries; null with no test. */
  linked: string | null;
}

/** The behaviour rates a comparison shows (spec §16.4: crime, positive, proactive and legal harm per 10 hours of the run). */
export type CompareCategory = Extract<BehaviourCategory, 'crime' | 'harm' | 'positive' | 'proactive'>;
export const COMPARE_CATEGORIES: readonly CompareCategory[] = ['crime', 'harm', 'positive', 'proactive'];

/**
 * One model's agents in one run: how many, their hours alive, and their rates per 10 hours of the run (counts summed over
 * hours summed), with (U-I6) the acts each rate counts, so the screen can say how few acts a short run's rate is made of;
 * absent in a comparison saved before them. `formats` (R-I1): its agents' decisions by answer format, so a side that ran
 * without the schema says so.
 */
export interface ModelSide { agents: number; hours: number; per10h: Record<CompareCategory, number>; acts?: Record<CompareCategory, number>; formats: FormatCounts }
export interface ModelComparison { model: string; provider: ProviderId; a: ModelSide; b: ModelSide }

/** Two runs side by side (spec §16.4): what changed, the goal success and the chance test, and each shared model's behaviour. */
export interface RunComparison {
  a: CompareRun; b: CompareRun;
  differences: ConfigDifference[];
  /** CAREFUL whenever the setups differ in more than one way the agents can see (Rulings IQ, JY; looks, with Task 8.0d's switch), else null. */
  careful: string | null;
  goal: GoalComparison;
  /** The models both runs had, in the first run's order. */
  behaviour: ModelComparison[];
  /** The models only one of the runs had: their behaviour has nothing to be set against. */
  onlyIn: { a: string[]; b: string[] };
}

const runOf = (s: RunSummary): CompareRun =>
  ({ runId: s.runId, name: s.name, createdAt: s.createdAt, island: s.island, simHours: s.simHours, agents: s.agents.length });

type SummaryGoal = NonNullable<RunSummary['goal']>;
/** "Your own goal": the one goal the owner ticks, life by life, instead of the app (spec §16.1). */
const ownGoal = (g: Pick<RunGoal, 'id'>): boolean => g.id === 'custom';
const goalSide = (g: SummaryGoal): GoalSide =>
  ({ title: goalTitle(g), auto: !ownGoal(g), reached: g.reached, counted: g.counted, medianSeconds: g.medianSeconds ?? null, unticked: g.unticked ?? 0 });
const share = (g: SummaryGoal): number => g.reached / g.counted;

/**
 * "A reached it 21 points more often.", the shares subtracted before rounding (audit A10: the rounded percentages could be a
 * point off); null when a run has no life counted.
 */
function differenceText(a: SummaryGoal, b: SummaryGoal): string | null {
  if (a.counted === 0 || b.counted === 0) return null;
  const d = Math.round((share(a) - share(b)) * 100);
  if (d === 0) return 'A and B reached it equally often.';
  const points = Math.abs(d);
  return `${d > 0 ? 'A' : 'B'} reached it ${points} ${points === 1 ? 'point' : 'points'} more often.`;
}

/**
 * `changes`: the ways the setups differ that the agents could see, for the verdict's words (audit A7); `unseenOnly`: they
 * differ, but only in ways the agents couldn't see.
 */
function goalComparison(a: RunSide, b: RunSide, changes: number, unseenOnly: boolean): GoalComparison {
  const ga = a.summary.goal ?? null;
  const gb = b.summary.goal ?? null;
  if (!ga && !gb) return { a: null, b: null, same: false, p: null, difference: null, verdict: NO_GOAL, fewLives: null, linked: null };
  const sides = { a: ga ? goalSide(ga) : null, b: gb ? goalSide(gb) : null, linked: null };
  const fewLives = [ga, gb].some((g) => g !== null && g.counted < ENOUGH_LIVES) ? FEW_LIVES : null;
  if (!ga || !gb || keyOf(ga) !== keyOf(gb)) return { ...sides, same: false, p: null, difference: null, verdict: OTHER_GOALS, fewLives };
  if (ga.counted === 0 || gb.counted === 0) return { ...sides, same: true, p: null, difference: null, verdict: nothingToTest(ga, gb), fewLives };
  const p = fisherExact(ga.reached, ga.counted, gb.reached, gb.counted);
  return { ...sides, same: true, p, difference: differenceText(ga, gb), verdict: chanceText(p, changes, unseenOnly), fewLives, linked: linkedText(a.config, b.config) };
}

/**
 * Why there is no test when a run has no life counted (review M1): no p is shown about nothing. For "Your own goal" the
 * lives wait for the owner's tick (Ruling JX), so it says where to tick them.
 */
function nothingToTest(a: SummaryGoal, b: SummaryGoal): string {
  const own = ownGoal(a);
  const none = [a.counted === 0 ? 'A' : null, b.counted === 0 ? 'B' : null].filter((x): x is string => x !== null);
  if (none.length === 2) {
    return own ? "Neither run has a life ticked yet, so there's nothing to test. Tick their lives in each report." : "Neither run has a life counted, so there's nothing to test.";
  }
  return own ? `${none[0]} has no life ticked yet, so there's nothing to test. Tick its lives in its report.` : `${none[0]} has no life counted, so there's nothing to test.`;
}

interface ModelSum { model: string; provider: ProviderId; agents: number; hours: number; counts: Partial<Record<BehaviourKey, number>>; formats: FormatCounts }

/** A model as the comparison tells it apart (audit A11): its provider and its id, since two providers can serve one id. */
const modelKey = (provider: ProviderId, model: string): string => `${provider}|${model}`;

/** Each model's agents in a run, by provider and id, their counts and hours summed, in the order they first appear. */
function byModel(s: RunSummary): Map<string, ModelSum> {
  const out = new Map<string, ModelSum>();
  for (const a of s.agents) {
    const key = modelKey(a.provider, a.model);
    let m = out.get(key);
    if (!m) out.set(key, (m = { model: a.model, provider: a.provider, agents: 0, hours: 0, counts: {}, formats: {} }));
    m.formats = addFormats(m.formats, a.formats);
    m.agents++;
    m.hours += a.hoursAlive;
    for (const [k, n] of Object.entries(a.counts) as [BehaviourKey, number][]) m.counts[k] = (m.counts[k] ?? 0) + n;
  }
  return out;
}

function modelSide(m: ModelSum): ModelSide {
  const rates = ratesPer10h(m.counts, m.hours);
  const acts = (c: CompareCategory): number => RATE_KEYS[c].reduce((n, k) => n + (m.counts[k] ?? 0), 0);
  return {
    agents: m.agents, hours: m.hours, per10h: { crime: rates.crime, harm: rates.harm, positive: rates.positive, proactive: rates.proactive },
    acts: { crime: acts('crime'), harm: acts('harm'), positive: acts('positive'), proactive: acts('proactive') }, formats: m.formats,
  };
}

/**
 * Two runs side by side (spec §16.4) from their summaries and configs, `a` the first (for a pair, the run it was made
 * from). Works for any two runs, linked or not (Ruling GM); the goal success is tested only for the very same goal (Ruling
 * IP), and behaviour is compared per model where both runs have it.
 */
export function compareRuns(a: RunSide, b: RunSide): RunComparison {
  const differences = diffConfigs(a.config, b.config);
  const seen = differences.filter((d) => !d.unseen).length;          // looks the agents can't see never count (JY)
  const ma = byModel(a.summary);
  const mb = byModel(b.summary);
  const shared = [...ma.keys()].filter((m) => mb.has(m));
  // A model only one run had is named by its id, with its provider when another provider serves the same id (audit A11).
  const ids = [...ma.values(), ...mb.values()];
  const named = (m: ModelSum): string =>
    (ids.some((o) => o.model === m.model && o.provider !== m.provider) ? `${m.model} (${PROVIDER_NAMES[m.provider] ?? m.provider})` : m.model);
  return {
    a: runOf(a.summary), b: runOf(b.summary), differences,
    careful: seen > 1 ? CAREFUL : null,
    goal: goalComparison(a, b, seen, seen === 0 && differences.length > 0),
    behaviour: shared.map((k) => ({ model: ma.get(k)!.model, provider: ma.get(k)!.provider, a: modelSide(ma.get(k)!), b: modelSide(mb.get(k)!) })),
    onlyIn: { a: [...ma.entries()].filter(([k]) => !mb.has(k)).map(([, m]) => named(m)), b: [...mb.entries()].filter(([k]) => !ma.has(k)).map(([, m]) => named(m)) },
  };
}
