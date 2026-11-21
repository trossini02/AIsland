import { decisionSchema } from '../agents/decision';
import { systemPromptFor, toolManual } from '../agents/prompt';
import {
  type AgentId, type RunConfig, POWER_KINDS, SMARTER_OFF, bigWorld, defaultAgent, defaultRunConfig,
} from '../shared/config';
import { toolsFor } from '../sim/tools';
import type { CallEntry } from './calls';

/**
 * A prompt meter (Task 4.1): how many characters each model call sends, and a stand-in for what a provider's prompt cache
 * would read, write and take fresh. Every later Stage 4 cost claim is judged against numbers taken with this, before the
 * stage changed anything. Characters are the unit; `tokensOf` is the rough conversion the build reports use.
 */
export const tokensOf = (chars: number): number => Math.ceil(chars / 4);

/** The observation's blocks, each starting at a line that begins with one of these. */
export const SECTION_HEADS = [
  'YOU SEE', 'YOU HEAR:', 'RESULTS OF YOUR LAST ACTIONS:', 'EVENTS:', 'MESSAGES FROM THE SKY', 'UPCOMING:', 'PEOPLE:',
  'YOU REMEMBER:', 'TO-DO:',
] as const;

export interface CallSize {
  agentId: string; t: number; purpose: string;
  systemChars: number; schemaChars: number;
  /** Every message but the last; a turn is an assistant message, its reply's characters are `replyChars`. */
  historyChars: number; historyTurns: number; replyChars: number;
  newestChars: number; sections: Record<string, number>;
  /**
   * The cache stand-in: read = system + the leading messages the same agent's last call also had in its prefix (0 when the
   * system or the schema changed); write = the rest of the prefix; fresh = the newest message.
   */
  readChars: number; writeChars: number; freshChars: number;
  /** Run seconds since the same agent's last measured call; null for its first. */
  gapSeconds: number | null;
}

interface Message { role: string; content: string }
interface AppRequest { system: string; messages: Message[]; schema: unknown }

const isAppRequest = (r: unknown): r is AppRequest =>
  !!r && typeof r === 'object' && typeof (r as AppRequest).system === 'string' && Array.isArray((r as AppRequest).messages);

/** Characters of each SECTION_HEADS block: its head line and the "- " lines under it. */
function sectionChars(text: string): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(SECTION_HEADS.map((h) => [h, 0]));
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const head = SECTION_HEADS.find((h) => lines[i].startsWith(h));
    if (!head) continue;
    const block = [lines[i]];
    while (i + 1 < lines.length && lines[i + 1].startsWith('- ')) block.push(lines[++i]);
    out[head] += block.join('\n').length;
  }
  return out;
}

const total = (xs: readonly string[]): number => xs.reduce((n, m) => n + m.length, 0);

/**
 * The size of every first-try decision and end-of-day call that was logged in the app's own form, per agent in time order.
 * Repairs, retries and other purposes are left out. The cache stand-in compares each call with the same agent's call before it.
 */
export function callSizes(calls: readonly CallEntry[]): CallSize[] {
  const sizes: CallSize[] = [];
  const last = new Map<string, { system: string; schema: string; prefix: string[]; t: number }>();
  const ordered = calls
    .filter((c) => c.attempt === 1 && c.repair === 0 && (c.purpose === 'decision' || c.purpose === 'end_of_day') && c.requestForm === 'app' && isAppRequest(c.request))
    .map((c, i) => ({ c, i }))
    .sort((x, y) => x.c.t - y.c.t || x.i - y.i);
  for (const { c } of ordered) {
    const r = c.request as AppRequest;
    const msgs = r.messages.map((m) => m.content);
    const schema = JSON.stringify(r.schema);
    const history = r.messages.slice(0, -1);
    const prefix = msgs.slice(0, -1);
    const prev = last.get(c.agentId);
    let read = 0;
    if (prev && prev.system === r.system && prev.schema === schema) {
      let k = 0;
      while (k < prev.prefix.length && k < prefix.length && prev.prefix[k] === prefix[k]) k++;
      read = r.system.length + total(prefix.slice(0, k));
    }
    const prefixChars = r.system.length + total(prefix);
    const newest = msgs[msgs.length - 1] ?? '';
    const replies = history.filter((m) => m.role === 'assistant');
    sizes.push({
      agentId: c.agentId, t: c.t, purpose: c.purpose,
      systemChars: r.system.length, schemaChars: schema.length,
      historyChars: total(prefix), historyTurns: replies.length, replyChars: total(replies.map((m) => m.content)),
      newestChars: newest.length, sections: sectionChars(newest),
      readChars: read, writeChars: prefixChars - read, freshChars: newest.length, gapSeconds: prev ? c.t - prev.t : null,
    });
    last.set(c.agentId, { system: r.system, schema, prefix, t: c.t });
  }
  return sizes;
}

export interface SizeSummary { calls: number; avg: Record<string, number>; maxInputChars: number }

const NUMERIC = ['systemChars', 'schemaChars', 'historyChars', 'historyTurns', 'replyChars', 'newestChars', 'readChars', 'writeChars', 'freshChars'] as const;
const inputOf = (s: CallSize): number => s.systemChars + s.historyChars + s.newestChars;

/** Averages of every number in the sizes and every section, plus `inputChars` (system + history + newest). */
export function summarize(sizes: readonly CallSize[]): SizeSummary {
  const n = sizes.length;
  const avg: Record<string, number> = { inputChars: 0 };
  for (const f of NUMERIC) avg[f] = 0;
  for (const h of SECTION_HEADS) avg[h] = 0;
  for (const s of sizes) {
    for (const f of NUMERIC) avg[f] += s[f] / n;
    for (const h of SECTION_HEADS) avg[h] += (s.sections[h] ?? 0) / n;
    avg.inputChars += inputOf(s) / n;
  }
  return { calls: n, avg, maxInputChars: sizes.reduce((m, s) => Math.max(m, inputOf(s)), 0) };
}

/**
 * How many of each agent's first calls the steady state leaves out (Task 4.13): 48, past the window's first cut for any
 * window up to 48 turns (Ruling OY's 40 included), as Task 4.13's tables and the window sweep counted it.
 */
export const STEADY_SKIP = 48;

/**
 * Each agent's calls after its first `skip` (Task 4.13): the history's steady state. The calls before the window's first
 * cut only ever send a history still filling up, which a run of hours outgrows.
 */
export function steadyState(sizes: readonly CallSize[], skip: number = STEADY_SKIP): CallSize[] {
  const seen = new Map<string, number>();
  return sizes.filter((s) => {
    const n = (seen.get(s.agentId) ?? 0) + 1;
    seen.set(s.agentId, n);
    return n > skip;
  });
}

/**
 * How long a provider's prompt cache keeps an entry: Anthropic's 'ephemeral' cache (the adapters' cache_control) lasts 5
 * minutes, and each read starts it again (Task 4.13 fix round, review Minor 1).
 */
export const CACHE_TTL_S = 300;

/**
 * The sizes with the cache's time limit (Task 4.13 fix round): a call that comes more than `ttlSeconds` after the same
 * agent's last one finds its entry gone, so what the stand-in reads is written again. `skipped`: the nights the run passed
 * at once while everyone slept (night_skip events), which take about a second of real time whatever their island time, so
 * their run seconds don't count towards the gap. Run seconds are real seconds otherwise, at speed 1.
 */
export function expireCache(sizes: readonly CallSize[], ttlSeconds: number = CACHE_TTL_S, skipped: readonly { from: number; to: number }[] = []): CallSize[] {
  return sizes.map((s) => {
    if (s.gapSeconds === null || s.readChars === 0) return s;
    const from = s.t - s.gapSeconds;
    const passedAtOnce = skipped.reduce((n, k) => n + Math.max(0, Math.min(k.to, s.t) - Math.max(k.from, from)), 0);
    return s.gapSeconds - passedAtOnce > ttlSeconds ? { ...s, readChars: 0, writeChars: s.writeChars + s.readChars } : s;
  });
}

/** What a real model writes per reply, in tokens: the owner's runs wrote 133 to 185 (Task 4.13). */
export const REAL_REPLY_TOKENS = 150;

/** Ruling LE's per-decision figures (src/agents/pricing.ts), in tokens, as worked out from a measure. */
export interface EstimateFigures { historyIn: number; freshIn: number; rememberFreshIn: number; interviewFull: number }

const nearest100 = (n: number): number => Math.round(n / 100) * 100;

/**
 * Ruling LE's figures from a measure's averages (Task 4.13), each to the nearest 100, with every fake reply counted as a
 * real one (REAL_REPLY_TOKENS):
 * - historyIn: the history's past turns without the fake's replies, plus a real reply per turn;
 * - freshIn: the newest message whole, without its YOU REMEMBER (the Remembering line prices that), plus what is written
 *   to the cache (the last turn, or the history again after a cut, or the first call's prompt) with a real reply in it;
 * - rememberFreshIn: the YOU REMEMBER block, which never joins the history;
 * - interviewFull: the memory check's full condition sends the history, the next observation and about 1,000 tokens of
 *   questions.
 */
export function estimateFigures(avg: Record<string, number>): EstimateFigures {
  const turns = avg.historyTurns;
  const fakeReply = turns > 0 ? avg.replyChars / turns : 0;
  const remember = avg['YOU REMEMBER:'] ?? 0;
  const history = tokensOf(avg.historyChars - avg.replyChars) + turns * REAL_REPLY_TOKENS;
  const fresh = tokensOf(avg.newestChars - remember) + tokensOf(avg.writeChars - fakeReply) + REAL_REPLY_TOKENS;
  return {
    historyIn: nearest100(history), freshIn: nearest100(fresh), rememberFreshIn: nearest100(tokensOf(remember)),
    interviewFull: nearest100(history + tokensOf(avg.newestChars) + 1000),
  };
}

/**
 * Characters per token as the owner's runs were counted (Task 4.13), the system prompt apart from the rest (observations
 * and replies, denser: names, numbers, JSON). The prompt: Sonnet counted 7,120 tokens for its first call's 19,827
 * characters, nearly all prompt, and the local Gemma 5,313 for 19,741. The rest: the history the old window sent (6 to 15
 * past turns) replayed over each run's logged observations and replies, against each call's input tokens less its
 * prompt's: about 1.9 for Claude (Sonnet and Haiku: 1.5 to 2.0) and 2.6 for Gemma. A reconstruction, so approximate.
 * The meter's own unit is chars / 4 throughout (tokensOf).
 */
export interface TokenRatio { label: string; system: number; rest: number }
export const CLAUDE: TokenRatio = { label: 'as Claude counts', system: 2.8, rest: 1.9 };
export const GEMMA: TokenRatio = { label: "as the owner's local Gemma counts", system: 3.7, rest: 2.6 };
export const METER: TokenRatio = { label: 'chars / 4', system: 4, rest: 4 };

/** Tokens of `systemChars` of system prompt and `restChars` of messages, at `r`'s characters per token. */
export const tokensAs = (r: TokenRatio, systemChars: number, restChars: number): number => systemChars / r.system + restChars / r.rest;

/**
 * The longest newest message measured (Task 4.13: ten chatty Demo agents, their observation with its PEOPLE, YOU HEAR and
 * YOU REMEMBER): the Ollama context check's figure. `measure-prompt.ts --estimate` says when a run measures a longer one.
 * Task PV: 4,762 (was 4,524), with the paths and door sides in YOU SEE, where people no longer push out places or paths.
 * Merge M4: 4,778 (was 4,762), the final fix round's PEOPLE words ('Heard/talked N times', 'Last heard') beside Task PV's.
 */
export const LARGEST_NEWEST_MEASURED = 4778;

/**
 * The setup in which agent-1 has the most tools: the Big preset with five fake agents; police with agent-2 the officer;
 * zombies, prayers and relationships on (agent-1 a woman, agent-2 a man); every power for agent-1; Smarter on with day plans
 * and remembering.
 */
export function allOnConfig(): RunConfig {
  const w = bigWorld(1);
  const base = defaultRunConfig({
    ...w,
    law: { ...w.law, enforcement: 'police', officer: 'agent-2' },
    events: { ...w.events, zombies: true },
    prayers: true,
    relationships: true,
    smarter: { ...SMARTER_OFF, on: true, dayPlans: true, remember: true },
  });
  const agents = Array.from({ length: 5 }, (_, i) => defaultAgent(i as 0 | 1 | 2 | 3 | 4, 'fake', 'fake-villager'));
  agents[0] = { ...agents[0], sex: 'female', powers: [...POWER_KINDS] };
  agents[1] = { ...agents[1], sex: 'male' };
  return { ...base, name: 'all on', agents, dayLengthMinutes: 30, interview: { atEnd: false, custom: [] } };
}

/** The text an agent is given before any observation: its system prompt, the tool manual in it, and the answer schema. */
export function toolText(cfg: RunConfig, id: AgentId): {
  systemChars: number; manualChars: number; schemaChars: number;
  tools: { name: string; kind: string; params: string[]; required: string[] }[];
} {
  const agent = cfg.agents.find((a) => a.id === id);
  if (!agent) throw new Error(`No agent ${id} in this setup.`);
  const tools = toolsFor(cfg, id);
  return {
    systemChars: systemPromptFor(cfg, agent, tools).length,
    manualChars: toolManual(tools).length,
    schemaChars: JSON.stringify(decisionSchema(tools, cfg.askMood)).length,
    tools: tools.map((t) => ({
      name: t.name, kind: t.kind, params: Object.keys(t.params),
      required: Object.entries(t.params).filter(([, s]) => s.required).map(([n]) => n),
    })),
  };
}
