import type { AgentId, ProviderId, RunConfig } from './config';
import { isOpenAIReasoningModel, openaiThinkingCannotBeOff } from './openaiModels';
import { cannotSwitchThinkingOff, THINKING_STAYS_ON } from './thinking';

/**
 * The research settings of a run (research audit R-C1, R-I1, R-I9): what every model is asked to sample with, and how the
 * run is laid out. A setup without them (every run saved before them, and a new one left as it is) has the defaults:
 * nothing extra is sent, so each provider uses its own default, as before.
 */

/** Sampling settings as the owner set them; null: not set, so nothing is sent (the provider's default). */
export interface SamplingSettings {
  temperature: number | null; topP: number | null;
  /** The model seed, sent to models that take one: not the island's seed (world.seed). */
  seed: number | null;
  /** The most a turn's answer may write, in tokens, before any thinking allowance; null: AIsland's own (600). */
  maxReplyTokens: number | null;
}

export const PROVIDER_DEFAULTS: Readonly<SamplingSettings> = Object.freeze({ temperature: null, topP: null, seed: null, maxReplyTokens: null });

export interface ResearchConfig {
  /** Every agent's sampling settings, unless it has its own in `agents`. */
  sampling: SamplingSettings;
  /** An agent's own settings, by its id, where they differ from the run's. */
  agents: Partial<Record<AgentId, SamplingSettings>>;
  /** Shuffle which slot (name, colour, home, start spot) each model gets, from the run seed (R-I9, review I4). */
  shuffleSlots: boolean;
  /**
   * The 60-second trial of the answer schema (R-I1): on by default. Off, a model gets the schema with the full timeout and
   * steps down only when its provider refuses it, never because a reply was slow.
   */
  formatTrial: boolean;
  /**
   * The slot shuffle as made when the run was created (R-I9): each slot's id, and the slot whose model it was set up
   * with. Absent when the slots were not shuffled.
   */
  slots?: Partial<Record<AgentId, AgentId>>;
}

const RESEARCH_DEFAULTS: Readonly<ResearchConfig> = Object.freeze({ sampling: PROVIDER_DEFAULTS, agents: {}, shuffleSlots: false, formatTrial: true });

/** A setup's research settings: its own, or the defaults when it has none. */
export function researchOf(cfg: Pick<RunConfig, 'research'>): ResearchConfig {
  return cfg.research ?? RESEARCH_DEFAULTS;
}

/** The sampling settings an agent is asked for: its own, else the run's. */
export function samplingFor(cfg: Pick<RunConfig, 'research'>, agentId: string): SamplingSettings {
  const r = researchOf(cfg);
  return r.agents[agentId as AgentId] ?? r.sampling;
}

/** A setting a request didn't send (`applied` false), or sent with no way to know it was used ('unconfirmed'), and why. */
export interface SamplingNote {
  setting: 'temperature' | 'top_p' | 'seed' | 'thinking';
  asked: number | string; applied: false | 'unconfirmed'; reason: string;
  /** The provider refused it as the run went (review I3), rather than the rule leaving it out from the start. */
  refused?: true;
}

/** What a request sends of the sampling settings asked for, and a note for each one it didn't send or can't vouch for. */
export interface SamplingPlan { send: { temperature?: number; topP?: number; seed?: number }; notes: SamplingNote[] }

const ANTHROPIC_SAMPLING =
  "Anthropic's API (version 2026-10-21, which AIsland uses) refuses temperature and top_p on every model.";
const ANTHROPIC_NO_SEED = "Anthropic's API has no seed.";
const CLAUDE_DEFAULTS_ONLY = 'Claude 4.7 and later models take only their default temperature and top_p.';
const CLAUDE_THINKING = 'Claude takes no temperature or top_p changes while it thinks (thinking Low or Medium).';
const CLAUDE_ONE_OF = 'AIsland sends Claude only one of the two, temperature or top_p, as Claude 4 and later refuse both together: temperature was sent.';
const CLAUDE_TEMP_RANGE = 'Claude takes a temperature from 0 to 1.';
const OPENAI_REASONING = "OpenAI's reasoning models refuse temperature and top_p (GPT-5.2 and later take them only with thinking off).";
const OPENAI_SEED = 'OpenAI calls its seed best effort (and deprecated): the same seed may still give another reply.';
const OPENROUTER_PASSED = "Sent on to the model's host through OpenRouter, which drops a setting the host doesn't take, without saying so.";
const DEMO_SAMPLING = 'The Demo model is scripted: it has no temperature or top_p.';
const DEMO_SCRIPTED = 'This Demo model plays a fixed script, so a seed changes nothing.';
/** The Demo models that play a fixed script; any other Demo model is the explorer, which honours a seed. */
const SCRIPTED_DEMOS = ['fake-society', 'fake-market', 'fake-builder', 'fake-owner', 'fake-villager'];

/** Whether an OpenAI model takes temperature and top_p: not the reasoning ones, but GPT-5.2 and later with thinking off. */
function openaiTakesSampling(model: string, thinking: RunConfig['thinking']): boolean {
  if (/^gpt-([6-9]|\d{2,})/.test(model)) return false;
  if (!isOpenAIReasoningModel(model)) return true;
  const minor = /^gpt-5\.(\d+)/.exec(model);
  return minor !== null && Number(minor[1]) >= 2 && thinking === 'off' && !openaiThinkingCannotBeOff(model);
}

/** Claude models before 4.7 take temperature and top_p (on API versions before 2026-10-21, as OpenRouter's hosts may use). */
function olderClaude(dated: string): boolean {
  const id = dated.replace(/-\d{8}$/, '');            // "claude-opus-4-20250514" is Claude 4, not 4.20250514 (review M1)
  const m = /claude-(?:(?:opus|sonnet|haiku)-)?(\d+)(?:[.-](\d+))?/.exec(id);
  if (!m || /fable|mythos/.test(id)) return false;
  const [major, minor] = [Number(m[1]), Number(m[2] ?? 0)];
  return major < 4 || (major === 4 && minor < 7);
}

/** How a provider takes a setting: sent and used, sent but maybe ignored, or not sent, for a reason. */
type How = 'used' | 'maybe' | { not: string };
type Setting = 'temperature' | 'top_p' | 'seed';

/** What each provider does with each setting, as its API documents it (the codebook says the same). */
function rule(provider: ProviderId, model: string, thinking: RunConfig['thinking']): Record<Setting, How> {
  const both = (how: How, seed: How): Record<Setting, How> => ({ temperature: how, top_p: how, seed });
  switch (provider) {
    case 'anthropic': return both({ not: ANTHROPIC_SAMPLING }, { not: ANTHROPIC_NO_SEED });
    case 'openai': return both(openaiTakesSampling(model, thinking) ? 'used' : { not: OPENAI_REASONING }, 'maybe');
    case 'openrouter': {
      // Whatever OpenRouter sends on may be dropped by the host, so it is never 'used'.
      const [vendor, rest = ''] = model.split(':')[0].split('/', 2);
      if (vendor === 'anthropic') {
        const how: How = !olderClaude(rest) ? { not: CLAUDE_DEFAULTS_ONLY } : thinking !== 'off' ? { not: CLAUDE_THINKING } : 'maybe';
        return both(how, { not: ANTHROPIC_NO_SEED });
      }
      if (vendor === 'openai') return both(openaiTakesSampling(rest, thinking) ? 'maybe' : { not: OPENAI_REASONING }, 'maybe');
      return both('maybe', 'maybe');
    }
    case 'ollama': return both('used', 'used');
    case 'fake': return both({ not: DEMO_SAMPLING }, SCRIPTED_DEMOS.includes(model) ? { not: DEMO_SCRIPTED } : 'used');
  }
}

/**
 * The one rule for what a request sends of the settings asked for (R-C1): adapters, the setup's preview, the provenance
 * and the exports all read it. Each setting set but not sent gets a note saying why; each one sent through OpenRouter, and
 * OpenAI's seed, a note that it may have been ignored; and a model that keeps thinking although the run says Off, a note
 * too (R-I2).
 */
export function samplingPlan(provider: ProviderId, model: string, thinking: RunConfig['thinking'], s: SamplingSettings): SamplingPlan {
  const send: SamplingPlan['send'] = {};
  const notes: SamplingNote[] = [];
  const r = rule(provider, model, thinking);
  // A Claude model (through OpenRouter: Anthropic's own API takes neither) gets one of temperature and top_p, never both,
  // and a temperature only from 0 to 1 (review I1): Claude 4 refuses both at once, which would skip every turn.
  if (provider === 'openrouter' && model.startsWith('anthropic/')) {
    if (r.temperature === 'maybe' && s.temperature !== null && s.temperature > 1) r.temperature = { not: CLAUDE_TEMP_RANGE };
    if (r.temperature === 'maybe' && s.temperature !== null && r.top_p === 'maybe' && s.topP !== null) r.top_p = { not: CLAUDE_ONE_OF };
  }
  const asks: [Setting, number | null, keyof SamplingPlan['send']][] = [
    ['temperature', s.temperature, 'temperature'], ['top_p', s.topP, 'topP'], ['seed', s.seed, 'seed'],
  ];
  for (const [setting, value, key] of asks) {
    if (value === null) continue;
    const how = r[setting];
    if (typeof how === 'object') {
      notes.push({ setting, asked: value, applied: false, reason: how.not });
      continue;
    }
    send[key] = value;
    if (how === 'maybe') notes.push({ setting, asked: value, applied: 'unconfirmed', reason: provider === 'openrouter' ? OPENROUTER_PASSED : OPENAI_SEED });
  }
  if (thinking === 'off' && cannotSwitchThinkingOff(provider, model)) notes.push({ setting: 'thinking', asked: 'off', applied: false, reason: THINKING_STAYS_ON });
  return { send, notes };
}

/** Settings in words: "temperature 0.7 · top-p 0.9 · sampling seed 4 · reply limit 900 tokens", or "provider defaults". */
export function samplingText(v: SamplingSettings | null | undefined): string {
  if (!v) return 'provider defaults';
  const parts = [
    v.temperature !== null ? `temperature ${v.temperature}` : null, v.topP !== null ? `top-p ${v.topP}` : null,
    v.seed !== null ? `sampling seed ${v.seed}` : null, v.maxReplyTokens !== null ? `reply limit ${v.maxReplyTokens} tokens` : null,
  ].filter((p): p is string => p !== null);
  return parts.length ? parts.join(' · ') : 'provider defaults';
}

/** Notes in words, one after another: "temperature 0.7 not sent: …; seed 4 sent, not confirmed: …; thinking off not applied: …". */
export function notesText(notes: readonly SamplingNote[]): string {
  return notes.map((n) => `${n.setting} ${n.asked} ${n.applied !== false ? 'sent, not confirmed' : n.setting === 'thinking' ? 'not applied' : 'not sent'}: ${n.reason}`).join('; ');
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => (Number.isInteger(v) ? (v as number) : null);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function settingsSaved(v: unknown): SamplingSettings {
  const o = isObject(v) ? v : {};
  return { temperature: num(o.temperature), topP: num(o.topP), seed: int(o.seed), maxReplyTokens: int(o.maxReplyTokens) };
}

const AGENT_ID = /^agent-(10|[1-9])$/;

/**
 * Research settings as saved: none stays none (a run from before them); odd values become the default, so a hand-edited
 * setup opens. Out-of-range values are kept, for `validateResearch` to refuse at Start.
 */
export function researchSaved(v: unknown): ResearchConfig | undefined {
  if (v === undefined || v === null) return undefined;
  const o = isObject(v) ? v : {};
  const agents: ResearchConfig['agents'] = {};
  if (isObject(o.agents)) for (const [id, s] of Object.entries(o.agents)) if (AGENT_ID.test(id)) agents[id as AgentId] = settingsSaved(s);
  const out: ResearchConfig = { sampling: settingsSaved(o.sampling), agents, shuffleSlots: o.shuffleSlots === true, formatTrial: o.formatTrial !== false };
  if (isObject(o.slots)) {
    const slots = Object.fromEntries(Object.entries(o.slots).filter(([k, s]) => AGENT_ID.test(k) && typeof s === 'string' && AGENT_ID.test(s)));
    if (Object.keys(slots).length) out.slots = slots as ResearchConfig['slots'];
  }
  return out;
}

export const SEED_MAX = 2_147_483_647;
export const REPLY_LIMITS = Object.freeze({ min: 100, max: 32_000 });

function settingsProblems(s: SamplingSettings): string[] {
  const out: string[] = [];
  if (s.temperature !== null && !(s.temperature >= 0 && s.temperature <= 2)) out.push('Temperature must be between 0 and 2.');
  if (s.topP !== null && !(s.topP > 0 && s.topP <= 1)) out.push('Top-p must be more than 0 and at most 1.');
  if (s.seed !== null && !(Number.isInteger(s.seed) && s.seed >= 0 && s.seed <= SEED_MAX)) out.push(`The sampling seed must be a whole number from 0 to ${SEED_MAX}.`);
  if (s.maxReplyTokens !== null && !(Number.isInteger(s.maxReplyTokens) && s.maxReplyTokens >= REPLY_LIMITS.min && s.maxReplyTokens <= REPLY_LIMITS.max)) {
    out.push(`The reply limit must be a whole number of tokens from ${REPLY_LIMITS.min} to ${REPLY_LIMITS.max}.`);
  }
  return out;
}

/** Why the research settings can't start a run, in plain words; none for a setup without them. */
export function validateResearch(r: ResearchConfig | undefined): string[] {
  if (!r) return [];
  const all = [r.sampling, ...Object.values(r.agents).filter((s): s is SamplingSettings => !!s)].flatMap(settingsProblems);
  return [...new Set(all)];
}
