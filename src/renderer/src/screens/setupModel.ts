import {
  agentLabel, applyStartingPoint, CLASSIC_SOUL, OPENROUTER_PRICES_UNREAD, UNKNOWN_PRICE, JAIL, POWER_KINDS, POWER_NAMES, PROVIDER_NAMES, stripControlChars, slotOf, defaultAgent, defaultRunConfig, fullWorld,
  AGENT_IDS, AGENT_LIMIT, RUN_LENGTHS,
  type AgentConfig, type AgentId, type DailyEventKind, type LawKind, type PowerKind, type ProviderId, type RunConfig, type Sex, type SlotIndex, type SmarterConfig,
  type WorldConfig, validateRunConfig, withCurrentVersions,
} from '../../../shared/config';
import type { Appearance } from '../../../shared/appearance';
import type { RunGoal } from '../../../shared/goals';
import { LOCKED_TOOLS, TOOL_CATALOGUE, extraTools, type ToolGroup } from '../../../shared/toolCatalogue';
import { dropAgentSampling } from '../research';

export const NAME_MAX = 24;
/** How many agents New run lets the owner add: the run's own limit, ten (R-OF3, Task 3.11). */
export const MAX_AGENTS = AGENT_LIMIT;

/** What each provider and superpower is called on screen: one list, shared with the comparison's "What changed" (Task 8.0j). */
export { POWER_NAMES, PROVIDER_NAMES };
/** How an agent is named in messages, even while its name box is empty: one rule, shared with the comparison (review M9). */
export { agentLabel };
/** The providers that need a key saved in Settings. */
export const KEYED: readonly ProviderId[] = ['openrouter', 'anthropic', 'openai'];
/** How long an Undo is offered: "Use for every agent"'s (spec §16.2, Ruling GK) and a ready-made personality's (Task 4.11). */
export const UNDO_MS = 10_000;

/** An agent name as typed: no control characters or line breaks, trimmed, at most 24 characters (an emoji is one). */
export function cleanName(raw: string): string {
  return [...stripControlChars(raw).trim()].slice(0, NAME_MAX).join('').trim();
}


/** A fresh setup: the Full island, one agent with no model chosen yet. */
export function initialSetup(): RunConfig {
  const seed = Date.now() % 1_000_000_000;
  return { ...defaultRunConfig(fullWorld(seed)), agents: [defaultAgent(0, 'openrouter', '')] };
}

type Law = WorldConfig['law'];

/** The law as it carries over to another island: the same, except that the Classic island has no police. */
const lawOn = (law: Law, island: WorldConfig['island']): Law =>
  (island === 'classic' && law.enforcement === 'police' ? { ...law, enforcement: 'laws_only', officer: null } : law);

/**
 * A new starting point builds its world afresh. What the owner set in sections of their own carries over: the law,
 * Relationships and "Agents can talk to you" (Task 7.9), Smarter agents (Task 8.0h) and "Agents notice looks" (Task 8.0d).
 * The tools follow Ruling HU: a card's own list (the Classic card switches the batch tools off; Full and Big none), each
 * tool overridden by the owner's own switch where `choices` has one. Custom shows the list it was given, unchanged.
 */
export function setStartingPoint(c: RunConfig, sp: WorldConfig['startingPoint'], choices: ToolChoices = {}): RunConfig {
  const next = applyStartingPoint(c, sp, c.world.seed);
  const { relationships, prayers, smarter, noticeLooks } = c.world;
  const toolsOff = sp === 'custom' ? c.world.toolsOff : toolsOffWith(presetToolsOff(sp), choices);
  return { ...next, world: { ...next.world, law: lawOn(c.world.law, next.world.island), relationships, prayers, smarter, noticeLooks, toolsOff } };
}

/**
 * The owner's own Tools switches (Ruling HU): each tool the owner switched, by name, with on (true) or off (false). The
 * New run screen keeps them apart from the starting point's own list, so picking another card never undoes them.
 */
export type ToolChoices = Readonly<Record<string, boolean>>;

/** A tool a switch can change: not locked, and not chosen per agent (the superpowers). */
const hasSwitch = (name: string): boolean => Object.hasOwn(TOOL_CATALOGUE, name) && !LOCKED_TOOLS.includes(name) && !TOOL_CATALOGUE[name].perAgent;

/** The tools in a group that have a switch, in catalogue order: what its "All on" and "All off" change. */
export function switchableTools(group: ToolGroup): string[] {
  return Object.keys(TOOL_CATALOGUE).filter((n) => TOOL_CATALOGUE[n].group === group && hasSwitch(n));
}

/** Remembers that the owner switched these tools on or off (Ruling HU); a tool without a switch is left out. */
export function chooseTools(choices: ToolChoices, names: readonly string[], on: boolean): ToolChoices {
  const next = { ...choices };
  for (const n of names) if (hasSwitch(n)) next[n] = on;
  return next;
}

/** What a card switches off by itself (Ruling HU): the batch tools on the Classic card, nothing on Full or Big. */
const presetToolsOff = (sp: Exclude<WorldConfig['startingPoint'], 'custom'>): string[] => (sp === 'classic' ? extraTools() : []);

/**
 * The owner's own Tools switches that a saved setup holds (Task 8.0j: "Run again with a change" opens one): each tool it
 * has off that its card has on, and on that its card has off. A Custom setup has no card, so each tool it has off.
 * Picking another card then keeps them, as it keeps switches made by hand (Ruling HU).
 */
export function toolChoicesOf(c: RunConfig): ToolChoices {
  const sp = c.world.startingPoint;
  const presetOff = new Set(sp === 'custom' ? [] : presetToolsOff(sp));
  const off = new Set(c.world.toolsOff);
  const choices: Record<string, boolean> = {};
  for (const n of off) if (!presetOff.has(n) && hasSwitch(n)) choices[n] = false;
  for (const n of presetOff) if (!off.has(n) && hasSwitch(n)) choices[n] = true;
  return choices;
}

/** A card's list with the owner's switches over it, sorted. */
function toolsOffWith(presetOff: readonly string[], choices: ToolChoices): string[] {
  const off = new Set(presetOff.filter((n) => choices[n] !== true));
  for (const [n, on] of Object.entries(choices)) if (!on) off.add(n);
  return [...off].sort();
}

type Places = WorldConfig['places'];
const NO_PLACES: Places = Object.freeze({ market: false, onsen: false, port: false });

/** The Classic island has no market, onsen or port; the Full and Big islands can have each of them. */
export const hasPlaces = (island: WorldConfig['island']): boolean => island !== 'classic';

/** The places an island comes with: none on the Classic island; all of them otherwise, the market only with Money on. */
const placesOf = (island: WorldConfig['island'], money: boolean): Places =>
  (hasPlaces(island) ? { market: money, onsen: true, port: true } : { ...NO_PLACES });

/**
 * Under Custom, the island the world is built on. On the Classic island the places go off (it has none); leaving it
 * brings back the island's own places. Between the Full and Big islands the owner's choice of places stays.
 */
export function setIsland(c: RunConfig, island: WorldConfig['island']): RunConfig {
  const keep = hasPlaces(island) && hasPlaces(c.world.island);
  const places = keep ? c.world.places : placesOf(island, c.world.money);
  return { ...c, world: { ...c.world, island, places, law: lawOn(c.world.law, island) } };
}

/**
 * Under Custom: one of the optional places on or off (Task 5.4). The Classic island has none, and the market needs money
 * (spec §12.1), so with Money off it stays off.
 */
export function setPlace(c: RunConfig, place: keyof Places, on: boolean): RunConfig {
  if (on && (!hasPlaces(c.world.island) || (place === 'market' && !c.world.money))) return c;
  return { ...c, world: { ...c.world, places: { ...c.world.places, [place]: on } } };
}

/** Under Custom: Money (agents start with START_COINS and can pay and trade). Switching it off switches the market off. */
export function setMoney(c: RunConfig, money: boolean): RunConfig {
  const places = money ? c.world.places : { ...c.world.places, market: false };
  return { ...c, world: { ...c.world, money, places } };
}

/** Laws only (crimes are tracked, nothing happens) or a police officer. Laws only has no officer. */
export function setEnforcement(c: RunConfig, enforcement: Law['enforcement']): RunConfig {
  const law: Law = { ...c.world.law, enforcement, officer: enforcement === 'police' ? c.world.law.officer : null };
  return { ...c, world: { ...c.world, law } };
}

/** Which agent is the police officer (null: not chosen yet). */
export function setOfficer(c: RunConfig, officer: AgentId | null): RunConfig {
  return { ...c, world: { ...c.world, law: { ...c.world.law, officer } } };
}

/**
 * Where a run length sits on the run length bar (Task RL): its stop, 0 (1 hour) to 9 (1 week). A length off the bar (only
 * a hand-edited file holds one, and Start refuses it) sits at the nearest stop, the shorter on a tie; an unreadable one at 8 hours.
 */
export function lengthStop(hours: number): number {
  if (!Number.isFinite(hours)) return RUN_LENGTHS.indexOf(8);
  let best = 0;
  RUN_LENGTHS.forEach((h, i) => { if (Math.abs(h - hours) < Math.abs(RUN_LENGTHS[best] - hours)) best = i; });
  return best;
}

const minutesOrHours = (min: number): string =>
  (min < 60 ? `${Number(min.toFixed(2))} minutes` : `${Number((min / 60).toFixed(2))} ${min === 60 ? 'hour' : 'hours'}`);

/**
 * How long a jail term lasts in run time with this day length (Ruling EF): the term is JAIL.hours on the island clock,
 * and a whole island day lasts `dayLengthMinutes` of the run. "7.5 minutes of the run with a 60-minute day".
 */
export function jailRunTime(dayLengthMinutes: number): string {
  const day = dayLengthMinutes <= 60 ? `${dayLengthMinutes}-minute` : `${dayLengthMinutes / 60}-hour`;
  return `${minutesOrHours((JAIL.hours / 24) * dayLengthMinutes)} of the run with a ${day} day`;
}

/** One of the four acts against the law, or allowed (spec §12.6). */
export function setIllegal(c: RunConfig, kind: LawKind, on: boolean): RunConfig {
  const law = c.world.law;
  return { ...c, world: { ...c.world, law: { ...law, illegal: { ...law.illegal, [kind]: on } } } };
}

/** Under Custom: whether agents can say and shout to each other. */
export function setTalk(c: RunConfig, talk: boolean): RunConfig {
  return { ...c, world: { ...c.world, abilities: { ...c.world.abilities, talk } } };
}

/** Under Custom: whether agents can build and craft (chop, mine, dig, craft tools, build), Stage 6. */
export function setBuildCraft(c: RunConfig, buildCraft: boolean): RunConfig {
  return { ...c, world: { ...c.world, abilities: { ...c.world.abilities, buildCraft } } };
}

/** Under Custom: one vital on or off (hunger, thirst, sleep, health). */
export function setVital(c: RunConfig, vital: keyof WorldConfig['vitals'], on: boolean): RunConfig {
  return { ...c, world: { ...c.world, vitals: { ...c.world.vitals, [vital]: on } } };
}

/** Under Custom, in the Vitals group: "Company and fun" (Task 4.10). The Full and Big cards have it on, Classic off. */
export function setSocialNeeds(c: RunConfig, socialNeeds: boolean): RunConfig {
  return { ...c, world: { ...c.world, socialNeeds } };
}

/** Under Custom: whether agents can hurt themselves (falls, sea water, raw fish, bad mushrooms). */
export function setHurtSelf(c: RunConfig, hurtSelf: boolean): RunConfig {
  return { ...c, world: { ...c.world, rules: { ...c.world.rules, hurtSelf } } };
}

/** Under Custom: what happens when an agent dies. */
export function setDeath(c: RunConfig, death: WorldConfig['death']): RunConfig {
  return { ...c, world: { ...c.world, death } };
}

/** Under Custom: zombies at night. */
export function setZombies(c: RunConfig, zombies: boolean): RunConfig {
  return { ...c, world: { ...c.world, events: { ...c.world.events, zombies } } };
}

/** Under Custom: one kind of daily event on or off. */
export function setDailyEvent(c: RunConfig, kind: DailyEventKind, on: boolean): RunConfig {
  const events = c.world.events;
  return { ...c, world: { ...c.world, events: { ...events, daily: { ...events.daily, [kind]: on } } } };
}

/** The Tools step (Task 7.1): one tool on or off for every agent in the run. A locked tool stays on. */
export function setToolOn(c: RunConfig, name: string, on: boolean): RunConfig {
  if (LOCKED_TOOLS.includes(name)) return c;
  const rest = c.world.toolsOff.filter((n) => n !== name);
  return { ...c, world: { ...c.world, toolsOff: on ? rest : [...rest, name].sort() } };
}

/** Several tools on or off at once (the Tools step, Task 7.9). */
export function setToolsOn(c: RunConfig, names: readonly string[], on: boolean): RunConfig {
  return names.reduce((cfg, n) => setToolOn(cfg, n, on), c);
}

/**
 * The Tools step's "All on" or "All off" for one group (Task 7.9): every tool in it that has a switch. Locked tools stay
 * on, and the superpowers, chosen per agent, have no switch.
 */
export function setToolGroupOn(c: RunConfig, group: ToolGroup, on: boolean): RunConfig {
  return setToolsOn(c, switchableTools(group), on);
}

/** "Relationships: a man and a woman can date, become partners and live together" (spec §12.7). Off by default. */
export function setRelationships(c: RunConfig, relationships: boolean): RunConfig {
  return { ...c, world: { ...c.world, relationships } };
}

/** "Agents can talk to you" (spec §12.10): every agent can pray, and the owner reads the words in an inbox. Off by default. */
export function setPrayers(c: RunConfig, prayers: boolean): RunConfig {
  return { ...c, world: { ...c.world, prayers } };
}

/** "Agents notice looks" (spec §14.2, Task 8.0d): every agent is told how it and the others look. Off by default. */
export function setNoticeLooks(c: RunConfig, noticeLooks: boolean): RunConfig {
  return { ...c, world: { ...c.world, noticeLooks } };
}

/** "Smarter agents" (spec §15.3, Task 8.0h): the switch, or one of its three parts. Its parts stay as ticked while it is off. */
export function setSmarter(c: RunConfig, change: Partial<SmarterConfig>): RunConfig {
  return { ...c, world: { ...c.world, smarter: { ...c.world.smarter, ...change } } };
}

/** Every slot in order, agent-1 (Red) to agent-10 (Grey) (Task 3.11). */
const SLOT_INDEXES = AGENT_IDS.map((_, i) => i as SlotIndex);

/**
 * Adds an agent in the first free slot (Red, Blue, Green, Yellow, Purple, Orange, Pink, Teal, Brown, Grey), up to 10, kept
 * in slot order. It starts on the last agent's provider and model, with no personal prompt (the Classic soul on the
 * Classic island) and its notebook kept.
 */
export function addAgent(c: RunConfig): RunConfig {
  const used = new Set(c.agents.map((a) => a.id));
  const index = SLOT_INDEXES.find((i) => !used.has(AGENT_IDS[i]));
  if (index === undefined || c.agents.length >= MAX_AGENTS) return c;
  const last = c.agents[c.agents.length - 1];
  const agent = defaultAgent(index, last?.provider ?? 'openrouter', last?.model ?? '');
  if (c.world.startingPoint === 'classic') agent.prompt = CLASSIC_SOUL;
  const agents = [...c.agents, agent].sort((a, b) => slotOf(a.id) - slotOf(b.id));
  return { ...c, agents };
}

/** Removes an agent and frees its slot. The last agent stays; a removed police officer leaves no officer chosen. */
export function removeAgent(c: RunConfig, id: AgentId): RunConfig {
  if (c.agents.length <= 1) return c;
  const law = c.world.law.officer === id ? { ...c.world.law, officer: null } : c.world.law;
  // Its own sampling settings go with it (R-C1).
  return dropAgentSampling({ ...c, world: { ...c.world, law }, agents: c.agents.filter((a) => a.id !== id) }, id);
}

function updateAgent(c: RunConfig, id: AgentId, change: (a: AgentConfig) => AgentConfig): RunConfig {
  return { ...c, agents: c.agents.map((a) => (a.id === id ? change(a) : a)) };
}

/** Sets one field of one agent. Its id and colour are its slot, so they don't change. */
export function setAgentField<K extends Exclude<keyof AgentConfig, 'id' | 'color'>>(c: RunConfig, id: AgentId, k: K, v: AgentConfig[K]): RunConfig {
  return updateAgent(c, id, (a) => ({ ...a, [k]: k === 'name' ? cleanName(String(v)) : v }));
}

export function setAgentProvider(c: RunConfig, id: AgentId, provider: ProviderId): RunConfig {
  return updateAgent(c, id, (a) => ({ ...a, provider, model: '' }));
}

export function setAgentModel(c: RunConfig, id: AgentId, model: string): RunConfig {
  return setAgentField(c, id, 'model', model);
}

export function setAgentName(c: RunConfig, id: AgentId, name: string): RunConfig {
  return setAgentField(c, id, 'name', name);
}

export function setAgentPrompt(c: RunConfig, id: AgentId, prompt: string): RunConfig {
  return setAgentField(c, id, 'prompt', prompt);
}

/** One agent's sex (spec §12.7): None adds nothing to its prompt; Male or Female adds one sentence. */
export function setSex(c: RunConfig, id: AgentId, sex: Sex): RunConfig {
  return setAgentField(c, id, 'sex', sex);
}

/** One agent's superpowers (spec §12.5), each once, in the order the card lists them. */
export function setPowers(c: RunConfig, id: AgentId, powers: readonly PowerKind[]): RunConfig {
  return setAgentField(c, id, 'powers', POWER_KINDS.filter((p) => powers.includes(p)));
}

/** One agent's looks (spec §14.1, Task 8.0c): drawn on the island only, never told to any agent (Ruling IU). */
export function setAppearance(c: RunConfig, id: AgentId, a: Appearance): RunConfig {
  return setAgentField(c, id, 'appearance', { ...a });
}

export function setRunField<K extends keyof RunConfig>(c: RunConfig, k: K, v: RunConfig[K]): RunConfig {
  return { ...c, [k]: v };
}

/**
 * The spending limit as its number box reads it (Bug check 2026-11-14 I1): null when the box is empty, NaN when it can't
 * read what is typed (`badInput`: "1e", "-"), which New run names (setupProblems), so an unreadable limit never becomes no limit.
 */
export function limitFromBox(value: string, badInput: boolean): number | null {
  if (badInput) return NaN;
  return value === '' ? null : Number(value);
}

/** What New run says of a spending limit its box couldn't read (Bug check 2026-11-14 I1), with how to put it right. */
export const LIMIT_UNREADABLE = 'The spending limit isn’t a number. Fix it, or empty the box for no limit.';

/**
 * The setup's problems for New run's Start: validateRunConfig's, except that a limit its box couldn't read (NaN, which only
 * that box makes: a saved setup can't hold one) is named as the box's, with how to fix it (Bug check 2026-11-14 I1). It
 * checks the run Start will make, with this app's versions (withCurrentVersions, as the main process does), so a setup
 * copied from an older run is checked on the island the new run gets (Task TR fix round 1: no running track there).
 */
export function setupProblems(c: RunConfig): string[] {
  const run = withCurrentVersions(c);
  if (run.spendingLimitUsd === null || !Number.isNaN(run.spendingLimitUsd)) return validateRunConfig(run);
  return [LIMIT_UNREADABLE, ...validateRunConfig({ ...run, spendingLimitUsd: null })];
}

/** The run's shared goal (spec §16.1, Task 8.0i), or none. It is the run's, so another starting point keeps it. */
export function setGoal(c: RunConfig, goal: RunGoal | null): RunConfig {
  return { ...c, goal };
}

/** "Use for every agent" (spec §16.2, Ruling GK): every agent's personal prompt becomes that agent's. */
export function copyPromptToAll(c: RunConfig, from: AgentId): RunConfig {
  const prompt = c.agents.find((a) => a.id === from)?.prompt;
  if (prompt === undefined) return c;
  return { ...c, agents: c.agents.map((a) => ({ ...a, prompt })) };
}

/** Puts back the prompts the agents had (its Undo): each agent that is still there gets its own; the others are left alone. */
export function setPrompts(c: RunConfig, prompts: Readonly<Partial<Record<AgentId, string>>>): RunConfig {
  return { ...c, agents: c.agents.map((a) => (prompts[a.id] === undefined ? a : { ...a, prompt: prompts[a.id]! })) };
}

/** Every agent has the same personal prompt, with words in it: two agents or more (the New run summary says so, spec §16.2). */
export function samePrompt(c: RunConfig): boolean {
  return c.agents.length > 1 && c.agents[0].prompt.trim() !== '' && c.agents.every((a) => a.prompt === c.agents[0].prompt);
}

/** One plain-words line per agent whose provider needs a key that isn't saved. Null status (still loading) says nothing. */
/**
 * Why Start would be refused for the spending limit (final review C1): one line per model of an agent whose price the
 * estimate couldn't find (`unknown`, its agents), while a limit is set. Null `unknown`: no estimate yet, and Start asks
 * the app, which checks again. `unread`: OpenRouter's price list couldn't be read, which is said once, as Start says it,
 * instead of a line for each OpenRouter model.
 */
export function priceProblems(c: RunConfig, unknown: readonly AgentId[] | null, unread = false): string[] {
  if (c.spendingLimitUsd === null || !unknown) return [];
  const named = c.agents.filter((a) => unknown.includes(a.id) && a.model.trim() !== '');
  const models = named.filter((a) => !(unread && a.provider === 'openrouter')).map((a) => a.model);
  const lines = [...new Set(models)].map(UNKNOWN_PRICE);
  return unread && named.some((a) => a.provider === 'openrouter') ? [OPENROUTER_PRICES_UNREAD, ...lines] : lines;
}

/** One line per missing key (Ruling OR): the agent's name when one uses it, "10 agents need…" when several do. */
export function keyProblems(c: RunConfig, saved: Record<ProviderId, boolean> | null): string[] {
  if (!saved) return [];
  return KEYED.filter((p) => !saved[p]).flatMap((p) => {
    const users = c.agents.filter((a) => a.provider === p);
    if (users.length === 0) return [];
    const who = users.length === 1 ? `${agentLabel(users[0])} needs` : `${users.length} agents need`;
    return [`${who} an ${PROVIDER_NAMES[p]} key. Add it in Settings.`];
  });
}
