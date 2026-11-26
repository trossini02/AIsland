import {
  AGENT_IDS, AGENT_LIMIT, type AgentId, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type LawKind, POWER_KINDS, type PowerKind,
  type RunConfig, type Sex, SMARTER_OFF, SMARTER_PRESET, type SlotIndex, type SmarterConfig, type WorldConfig,
} from '../src/shared/config';
import { LOCKED_TOOLS, TOOL_CATALOGUE } from '../src/shared/toolCatalogue';

export type SmokeProvider = 'ollama' | 'openrouter' | 'anthropic';
export interface SmokeAgent { provider: SmokeProvider; model: string }
export interface SmokeOptions {
  agents: SmokeAgent[];
  minutes: number;
  island: 'classic' | 'full' | 'big';
  /** Talking is off unless asked for, on every island. */
  talk: boolean;
  resetEveryHours: number | null;
  /** Needed as soon as one agent is on a paid provider. */
  limit: number | null;
  /** The island day, as the app offers it (default 60). */
  dayMinutes: RunConfig['dayLengthMinutes'];
  /** The vitals that are on; null keeps the island's preset (Classic: none, Full: all). */
  vitals: WorldConfig['vitals'] | null;
  /** Zombies at night (off in every preset). */
  zombies: boolean;
  /** The police officer of a police run; null: laws only (every preset). */
  police: AgentId | null;
  /** Seconds of island time per decision (5-600, as in the app); null: the app's default. */
  paceSeconds: number | null;
  /** Money, Relationships and "agents can talk to you" (prayers): off unless asked; Money is also on in the Full and Big presets. */
  money: boolean;
  relationships: boolean;
  prayers: boolean;
  /** Agents' sex and powers by slot (0 = agent-1); a slot not named keeps 'none' and no powers. */
  sex: Record<number, Sex>;
  powers: Record<number, PowerKind[]>;
  /** The acts made legal for the run (all four are illegal otherwise). */
  legal: LawKind[];
  /** Tools switched off for every agent, on top of the island preset's. */
  toolsOff: string[];
  /** Owner messages to send when the island clock reaches `atSeconds`. */
  messages: ScheduledMessage[];
  /** Smarter agents (Task 8.0h) with the parts ticked; null: off, as in every preset. */
  smarter: SmarterConfig | null;
  /** Each slot's personal prompt (0 = agent-1); a slot not named keeps none. */
  prompts: Record<number, string>;
  /** The run seed (chance events, turn order); null: the island seed, as before. The island itself stays seed 1. */
  seed: number | null;
  /** The daily spending cap for paid runs (default DAILY_CAP_USD). */
  dailyCap: number | null;
}
export interface ScheduledMessage { atSeconds: number; to: AgentId | 'all'; text: string }

const DAY_MINUTES = [30, 60, 180, 1440] as const;
/** Each slot's name in lower case, red to grey (the app's ten, Task 3.11), for `--police Blue`. */
const SLOT_NAMES: readonly string[] = AGENT_IDS.map((_, i) => defaultAgent(i as SlotIndex, 'ollama', '').name.toLowerCase());
const VITALS = ['hunger', 'thirst', 'sleep', 'health'] as const;

/** `--name value` pairs; a flag with no value (or followed by another flag) is 'true'. */
export function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    const name = a.slice(2);
    if (next === undefined || next.startsWith('--')) out[name] = 'true';
    else {
      // --message and --prompt are the repeatable flags: the values are kept, one per line.
      out[name] = (name === 'message' || name === 'prompt') && name in out ? `${out[name]}\n${next}` : next;
      i++;
    }
  }
  return out;
}

const list = (s: string | undefined): string[] | null => (s === undefined ? null : s.split(',').map((x) => x.trim()));

/** The run the flags describe. Throws an Error with a plain message when they don't add up. */
export function parseSmokeOptions(args: Record<string, string>): SmokeOptions {
  const providers = list(args.providers ?? args.provider) ?? fail('--provider (or --providers a,b) is required.');
  const models = list(args.models ?? args.model) ?? fail('--model (or --models x,y) is required.');
  if ([...providers, ...models].some((x) => x === '' || x === 'true')) fail('A provider or model name is empty.');
  for (const p of providers) if (p !== 'ollama' && p !== 'openrouter' && p !== 'anthropic') fail(`Providers must be ollama, openrouter or anthropic, not "${p}".`);

  const count = args.agents !== undefined ? Number(args.agents) : Math.max(providers.length, models.length);
  if (!Number.isInteger(count) || count < 1 || count > AGENT_LIMIT) fail(`There must be 1 to ${AGENT_LIMIT} agents.`);
  const pick = (xs: string[], i: number): string => (xs.length === 1 ? xs[0] : xs[i]);
  if ([providers, models].some((xs) => xs.length !== 1 && xs.length !== count)) {
    fail('--providers and --models must name one for all agents, or one per agent.');
  }
  const agents = Array.from({ length: count }, (_, i): SmokeAgent => ({ provider: pick(providers, i) as SmokeProvider, model: pick(models, i) }));

  const minutes = Number(args.minutes ?? '10');
  if (!Number.isFinite(minutes) || minutes <= 0) fail('--minutes must be a positive number.');
  const island = args.island ?? 'classic';
  if (island !== 'classic' && island !== 'full' && island !== 'big') fail('--island must be classic, full or big.');

  let resetEveryHours: number | null = null;
  if (args['reset-every'] !== undefined) {
    resetEveryHours = Number(args['reset-every']);
    if (!Number.isFinite(resetEveryHours) || resetEveryHours < 0.25) fail('--reset-every must be at least 0.25 hours, as in the app.');
  }

  let limit: number | null = args.limit === undefined ? null : Number(args.limit);
  const paid = agents.some((a) => a.provider !== 'ollama');
  if (paid && (limit === null || !Number.isFinite(limit) || limit <= 0)) fail('Paid runs need --limit <usd>.');
  if (!paid && limit !== null && !(limit > 0)) limit = null;

  const dayMinutes = Number(args['day-minutes'] ?? '60') as RunConfig['dayLengthMinutes'];
  if (!DAY_MINUTES.includes(dayMinutes)) fail('--day-minutes must be 30, 60, 180 or 1440, as in the app.');

  let paceSeconds: number | null = null;
  if (args.pace !== undefined) {
    paceSeconds = Number(args.pace);
    if (!(paceSeconds >= 5 && paceSeconds <= 600)) fail('Pace must be between 5 and 600 seconds.');
  }

  const o: SmokeOptions = {
    agents, minutes, island, talk: flag(args.talk), resetEveryHours, limit, dayMinutes, vitals: parseVitals(args.vitals), zombies: flag(args.zombies),
    police: parsePolice(args.police, island, count), paceSeconds,
    money: flag(args.money), relationships: flag(args.relationships), prayers: flag(args.prayers),
    sex: parseSex(args.sex, count), powers: parsePowers(args.powers, count), legal: parseLegal(args.legal),
    toolsOff: parseToolsOff(args['tools-off']), messages: parseMessages(args.message, count), smarter: parseSmarter(args.smarter),
    prompts: parsePrompts(args.prompt, count), seed: parseWhole('--seed', args.seed), dailyCap: parsePositive('--daily-cap', args['daily-cap']),
  };
  if (o.police !== null && o.legal.length === 4) fail('--legal: a police run needs at least one act illegal.');
  return o;
}

const ACTS: readonly LawKind[] = ['theft', 'violence', 'arson_vandalism', 'trespassing'];

/** `agent-1=value,agent-2=value`: the slot (0-based) and value of each pair. */
function parsePairs(flagName: string, v: string | undefined, count: number, example: string): [number, string][] {
  if (v === undefined) return [];
  return v.split(',').map((pair) => {
    const m = /^\s*(agent-\d+)\s*=\s*(\S+)\s*$/.exec(pair);
    if (!m) return fail(`${flagName} takes pairs like ${example}.`);
    const slot = Number(m[1].slice(6)) - 1;
    if (!(slot >= 0 && slot < count)) return fail(`${flagName}: ${m[1]} is not one of the ${count} agents.`);
    return [slot, m[2]] as [number, string];
  });
}

function parseSex(v: string | undefined, count: number): Record<number, Sex> {
  const out: Record<number, Sex> = {};
  for (const [slot, x] of parsePairs('--sex', v, count, 'agent-1=female,agent-2=male')) {
    if (x !== 'male' && x !== 'female' && x !== 'none') fail(`--sex: "${x}" is not a sex. Use male, female or none.`);
    out[slot] = x as Sex;
  }
  return out;
}

function parsePowers(v: string | undefined, count: number): Record<number, PowerKind[]> {
  const out: Record<number, PowerKind[]> = {};
  for (const [slot, x] of parsePairs('--powers', v, count, 'agent-3=read_mind+sway_mood')) {
    const names = x.split('+');
    for (const n of names) if (!POWER_KINDS.includes(n as PowerKind)) fail(`Unknown power "${n}". The powers are ${POWER_KINDS.join(', ')}.`);
    out[slot] = [...new Set([...(out[slot] ?? []), ...(names as PowerKind[])])];
  }
  return out;
}

function parseLegal(v: string | undefined): LawKind[] {
  if (v === undefined) return [];
  const acts = v.split(',').map((x) => x.trim()).map((x) => (x === 'arson' || x === 'vandalism' ? 'arson_vandalism' : x));
  for (const a of acts) if (!ACTS.includes(a as LawKind)) fail(`Unknown act "${a}". The acts are ${ACTS.join(', ')}.`);
  return [...new Set(acts as LawKind[])];
}

function parseToolsOff(v: string | undefined): string[] {
  if (v === undefined) return [];
  const names = v.split(',').map((x) => x.trim());
  for (const n of names) {
    if (!Object.hasOwn(TOOL_CATALOGUE, n)) fail(`--tools-off: there is no tool called "${n}".`);
    if (LOCKED_TOOLS.includes(n)) {
      fail(`--tools-off: "${n}" is one of the ${LOCKED_TOOLS.length} tools that cannot be switched off: ${LOCKED_TOOLS.join(', ')}.`);
    }
  }
  return [...new Set(names)];
}

const SMARTER_PARTS = { plans: 'dayPlans', remember: 'remember' } as const;

/**
 * `--smarter` alone: the app's Smarter agents (SMARTER_PRESET: day plans and remembering); `--smarter plans`: only those
 * named. Absent: null (off). Thinking back is retired (Ruling LG; whole-branch review agents I2): no app run has it, so
 * `think` is refused, and a paid check is the run the app makes.
 */
function parseSmarter(v: string | undefined): SmarterConfig | null {
  if (v === undefined) return null;
  if (v === 'true') return { ...SMARTER_PRESET };
  const out: SmarterConfig = { on: true, dayPlans: false, thinkBack: false, remember: false };
  for (const name of v.split(',').map((x) => x.trim())) {
    if (name === 'think') fail('--smarter: thinking back ("think") was replaced by the end-of-day call, so a run can no longer have it. Name plans, remember or both.');
    if (!Object.hasOwn(SMARTER_PARTS, name)) {
      fail(`--smarter: "${name}" is not a part. Use --smarter alone for both, or name some of ${Object.keys(SMARTER_PARTS).join(', ')}.`);
    }
    out[SMARTER_PARTS[name as keyof typeof SMARTER_PARTS]] = true;
  }
  return out;
}

const MESSAGE_FORM = '--message takes <seconds>:<all|agent-n>:<text>, for example 600:all:A storm is coming.';

/** Each `--message` value: the first two colons split seconds, target and text; the text may hold colons. */
function parseMessages(v: string | undefined, count: number): ScheduledMessage[] {
  if (v === undefined) return [];
  return v.split('\n').map((raw) => {
    const m = /^([^:]*):([^:]*):([\s\S]*)$/.exec(raw);
    if (!m) return fail(MESSAGE_FORM);
    const [, secs, target, text] = m;
    const atSeconds = secs.trim() === '' ? NaN : Number(secs);
    if (!(atSeconds >= 0) || !Number.isFinite(atSeconds)) return fail(`--message: "${secs}" is not a number of seconds.`);
    let to: AgentId | 'all';
    if (target === 'all') to = 'all';
    else if (/^agent-\d+$/.test(target)) {
      if (!(Number(target.slice(6)) >= 1 && Number(target.slice(6)) <= count)) return fail(`--message: ${target} is not one of the ${count} agents.`);
      to = target as AgentId;
    } else return fail(`--message: send to "all" or an agent id like agent-2, not "${target}".`);
    if (text.trim() === '') return fail('--message: the text is empty.');
    return { atSeconds, to, text };
  });
}

/** `--prompt <all|agent-n>:<text>`, repeatable; a later one for the same agent wins. */
function parsePrompts(v: string | undefined, count: number): Record<number, string> {
  const out: Record<number, string> = {};
  if (v === undefined) return out;
  for (const raw of v.split('\n')) {
    const m = /^(all|agent-\d+):([\s\S]*)$/.exec(raw);
    if (!m || m[2].trim() === '') fail('--prompt takes <all|agent-n>:<text>, for example agent-2:You only care about coins.');
    const slots = m![1] === 'all' ? [...Array(count).keys()] : [Number(m![1].slice(6)) - 1];
    if (!(slots[0] >= 0 && slots[0] < count)) fail(`--prompt: ${m![1]} is not one of the ${count} agents.`);
    for (const slot of slots) out[slot] = m![2].trim();
  }
  return out;
}

function parseWhole(name: string, v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) fail(`${name} must be a whole number of 0 or more.`);
  return n;
}

function parsePositive(name: string, v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v);
  if (!(n > 0) || !Number.isFinite(n)) fail(`${name} must be a positive number.`);
  return n;
}

/** Removes and returns the pending messages due at island second `t`, earliest first. */
export function takeDueMessages(pending: ScheduledMessage[], t: number): ScheduledMessage[] {
  const due = pending.filter((m) => m.atSeconds <= t).sort((a, b) => a.atSeconds - b.atSeconds);
  for (const m of due) pending.splice(pending.indexOf(m), 1);
  return due;
}

/** The warning for the scheduled messages still pending when the run ended, earliest first; null when every one was sent. */
export function unsentMessagesWarning(pending: readonly ScheduledMessage[]): string | null {
  if (pending.length === 0) return null;
  const list = [...pending].sort((a, b) => a.atSeconds - b.atSeconds).map((m) => `t=${m.atSeconds} to ${m.to} "${m.text}"`).join('; ');
  const what = pending.length === 1 ? '1 owner message was' : `${pending.length} owner messages were`;
  return `WARNING: the run ended before ${what} sent: ${list}.`;
}

const flag = (v: string | undefined): boolean => v !== undefined && v !== 'false';

/** `--vitals` alone or `all`: every vital; `none`: none; or a list like hunger,thirst. Absent: null (the preset's). */
function parseVitals(v: string | undefined): WorldConfig['vitals'] | null {
  if (v === undefined) return null;
  const on = v === 'true' || v === 'all' ? [...VITALS] : v === 'none' ? [] : v.split(',').map((x) => x.trim());
  if (on.some((x) => !(VITALS as readonly string[]).includes(x))) fail('--vitals takes all, none, or a list of hunger, thirst, sleep, health.');
  return { hunger: on.includes('hunger'), thirst: on.includes('thirst'), sleep: on.includes('sleep'), health: on.includes('health') };
}

/**
 * `--police <agent>`: the officer, as an id (agent-2) or a slot name (Blue), for a run the app would accept: not on the
 * Classic island, and with at least two agents. Absent: null (laws only).
 */
function parsePolice(v: string | undefined, island: SmokeOptions['island'], count: number): AgentId | null {
  if (v === undefined) return null;
  const slot = AGENT_IDS.includes(v as AgentId) ? AGENT_IDS.indexOf(v as AgentId) : SLOT_NAMES.indexOf(v.toLowerCase());
  if (slot < 0) fail(`--police needs the officer, as agent-1..agent-${AGENT_LIMIT} or a colour name like Blue.`);
  if (slot >= count) fail(`--police: ${v} is not one of the ${count} agents.`);
  if (island === 'classic') fail('The Classic island has no police. Add --island full or --island big.');
  if (count < 2) fail('A police run needs at least two agents.');
  return `agent-${slot + 1}` as AgentId;
}

/** The run config for these options: agents in slot order (Red, Blue, ...), island seed 1. */
export function smokeRunConfig(o: SmokeOptions): RunConfig {
  const base = defaultRunConfig(o.island === 'classic' ? classicWorld(1) : o.island === 'big' ? bigWorld(1) : fullWorld(1));
  const models = [...new Set(o.agents.map((a) => `${a.provider} ${a.model}`))].join(' + ');
  return {
    ...base,
    name: `smoke ${models}`,
    world: {
      ...base.world,
      abilities: { ...base.world.abilities, talk: o.talk },
      vitals: o.vitals ?? base.world.vitals,
      events: { ...base.world.events, zombies: o.zombies },
      law: {
        ...(o.police === null ? base.world.law : { ...base.world.law, enforcement: 'police' as const, officer: o.police }),
        illegal: { ...base.world.law.illegal, ...Object.fromEntries(o.legal.map((k) => [k, false])) },
      },
      money: base.world.money || o.money,
      relationships: o.relationships,
      prayers: o.prayers,
      toolsOff: [...new Set([...base.world.toolsOff, ...o.toolsOff])],
      // A paid smoke run has Smarter agents only with --smarter (Task 4.7: every preset has it on now).
      smarter: o.smarter ?? { ...SMARTER_OFF },
    },
    agents: o.agents.map((a, i) => ({
      ...defaultAgent(i as SlotIndex, a.provider, a.model), sex: o.sex[i] ?? 'none', powers: o.powers[i] ?? [], prompt: o.prompts[i] ?? '',
    })),
    ...(o.seed === null ? {} : { runSeed: o.seed }),
    resetEveryHours: o.resetEveryHours,
    dayLengthMinutes: o.dayMinutes,
    paceSeconds: o.paceSeconds ?? base.paceSeconds,
    spendingLimitUsd: o.limit,
    interview: { atEnd: false, custom: [] },          // a paid smoke run makes no interview calls (Task 8.0f): its budget is the decisions'
  };
}

function fail(msg: string): never { throw new Error(msg); }
