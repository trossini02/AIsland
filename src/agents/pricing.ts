import type { ModelInfo, PricePerM, Usage } from '../shared/agentTypes';
import { smarterOn, type AgentId, type RunConfig } from '../shared/config';
import { samplingFor } from '../shared/sampling';
import { effectiveThinking } from '../shared/thinking';
import { toolsFor } from '../sim/tools';
import { systemPromptFor } from './prompt';

/**
 * One decision's tokens (Ruling LE). `cachedIn` is the smallest prompt's (cachedInputPerDecision); `historyIn` the history
 * sent again and read from the cache; `freshIn` the newest observation and what is written to the cache; `out` the reply.
 * historyIn and freshIn are Ruling LE's, from the owner's real 2-Sonnet run, and they stay until the paid check measures
 * a real model on Stage 4's history (Task 4.13, review I1 option a): the estimate must err high until then.
 * Demo-measured in Task 4.13's fix round, in the meter's unit (chars / 4), which under-counts what Claude bills (about
 * 2.8 characters a token for the prompt and 1.9 for the rest): historyIn 6,200, freshIn 700 (without YOU REMEMBER),
 * remembering 100 fresh and none cached, the interview's full condition 7,700. That is big5, Smarter on, Ruling OY's
 * window, replies of 600 characters, each agent's calls after its first 48: `node --import tsx scripts/measure-prompt.ts
 * --estimate`. With these figures the estimate fell below a talkative Claude run (Task 4.13 review I1).
 */
export const ESTIMATE = {
  cachedIn: 5000, historyIn: 12000, freshIn: 2800, out: 200,
  thinkingOut: { off: 0, low: 1000, medium: 4000 },
  lowFactor: 0.7, highFactor: 1.5,
} as const;

/**
 * The memory check (spec §15.1, Task 8.0f): three calls per agent at the end, one per condition. Each sends the agent's
 * system prompt (cached, as a decision's is) and fresh input: (a) the history window (up to 40,000 characters, Ruling OY:
 * about 21,000 tokens as Claude counts), its next observation and the questions; (b) its notebook (up to 1,500 tokens) and
 * the questions; (c) the questions alone. Out: (a) answers up to 17 questions, of up to 600 characters for the free ones;
 * (b) and (c) the ten marked ones. The same figures for every model; INTERVIEW_OUTPUT_TOKENS caps what a call may write.
 */
export const INTERVIEW_ESTIMATE = {
  calls: 3,
  freshIn: { full: 24000, notebook: 2500, none: 1000 },
  out: { full: 2000, notebook: 700, none: 700 },
} as const;

/** What one agent's three interview calls cost with `cachedIn` cached input tokens each, thinking output included. */
export function interviewCostPerAgent(p: PricePerM, thinking: RunConfig['thinking'], cachedIn: number = ESTIMATE.cachedIn): number {
  const e = INTERVIEW_ESTIMATE;
  let usd = 0;
  for (const c of ['full', 'notebook', 'none'] as const) {
    usd += cachedIn * (p.cacheRead ?? p.input) + e.freshIn[c] * p.input + e.out[c] * p.output + ESTIMATE.thinkingOut[thinking] * (p.reasoning ?? p.output);
  }
  return usd / 1e6;
}

/**
 * Smarter agents' remembering (spec §15.3, Task 8.0h; measured in Task 8.0hB, Ruling JM, with real local models): the YOU
 * REMEMBER block of the new observation, about 200 fresh input tokens per decision (6 lines of up to 200 characters, with
 * their times), and 1,700 cached, which the blocks of earlier observations cost when they stayed in the history. Since Task
 * 4.6 they don't (Demo-measured: about 100 fresh, none cached; see ESTIMATE), but Ruling JM's figures stay until the paid
 * check (Task 4.13, review I1). Its own estimate line.
 */
export const REMEMBER_ESTIMATE = { freshIn: 200, cachedIn: 1700 } as const;

/** What remembering adds to one decision; with no cache price listed, cached tokens cost the full input price. */
export const rememberCostPerDecision = (p: PricePerM): number =>
  (REMEMBER_ESTIMATE.freshIn * p.input + REMEMBER_ESTIMATE.cachedIn * (p.cacheRead ?? p.input)) / 1e6;

/**
 * `cachedIn`: the prompt's cached input tokens per decision, ESTIMATE.cachedIn unless the agent's prompt is larger (cachedInputPerDecision).
 * The history adds ESTIMATE.historyIn more cached tokens (Ruling LE, from the owner's 2-Sonnet run: about 17,500 cached,
 * about 2,700 fresh or written and 133 out per call, $0.0094). A cache write is priced as fresh input. Interviews send
 * their history as fresh input (INTERVIEW_ESTIMATE), so they use `cachedIn` alone. An end-of-day call (Task 2.6) is one
 * more decision, priced the same. `out`: the reply's tokens, ESTIMATE.out unless a reply limit is lower (R-I2).
 */
export function costPerDecision(p: PricePerM, thinking: RunConfig['thinking'], cachedIn: number = ESTIMATE.cachedIn, out: number = ESTIMATE.out): number {
  const e = ESTIMATE;
  return ((cachedIn + e.historyIn) * (p.cacheRead ?? p.input) + e.freshIn * p.input + out * p.output
    + e.thinkingOut[thinking] * (p.reasoning ?? p.output)) / 1e6;
}

/**
 * The cached input tokens per decision for one agent of this run (Task 7.1's rule, proposed Ruling CP, applied since Task 7.3
 * took the largest prompt past 16,000 characters): max(5000, ceil(chars / 4) + 1000), where chars is the length of the
 * system prompt the run gives that agent, with its own tool list (its superpowers too, Task 7.6). The same formula for every model; up to 16,000
 * characters it is ESTIMATE.cachedIn.
 */
export function cachedInputPerDecision(cfg: RunConfig, agentId: AgentId): number {
  const a = cfg.agents.find((x) => x.id === agentId);
  if (!a) return ESTIMATE.cachedIn;
  const chars = systemPromptFor(cfg, a, toolsFor(cfg, a.id)).length;
  return Math.max(ESTIMATE.cachedIn, Math.ceil(chars / 4) + 1000);
}

/**
 * One agent's share. `mid`, `low`, `high` and `perHourUsd` are its decisions; `interviewUsd` its three interview calls at
 * the end (Task 8.0f): 0 for a free model, null with the memory check off or no known price.
 */
export interface AgentEstimate {
  agentId: AgentId; known: boolean; free: boolean; decisions: number | null;
  perHourUsd: number | null; mid: number | null; low: number | null; high: number | null;
  interviewUsd: number | null;
  /**
   * Smarter agents' remembering (Task 8.0h), and its end-of-day calls (Task 2.6, one per island day when it can sleep):
   * over the run (null for a run until stopped) and per hour of it; both null with no known price. The whole field is null
   * when that part is not in the run.
   */
  remember: SmarterPartCost | null;
  endOfDay: SmarterPartCost | null;
}
/** What an extra part of the run costs one agent (Smarter agents' remembering, the end-of-day calls). */
export interface SmarterPartCost { usd: number | null; perHourUsd: number | null }
/** An estimate line that grows with the run: its total (null until stopped or unknown), its range, and per hour. */
export interface RunLine { mid: number | null; low: number | null; high: number | null; perHourUsd: number | null }
/**
 * `mid`, `low`, `high` and `perHourUsd` are the decisions'. `interview` is the memory check's own line (Task 8.0f), a
 * one-off at the end on the same 0.7×–1.5× range, null with it off; the setup's total adds the two.
 */
export interface Estimate {
  agents: AgentEstimate[]; perHourUsd: number | null;
  mid: number | null; low: number | null; high: number | null;
  untilStopped: boolean; unknownPrices: AgentId[];
  /** OpenRouter's price list couldn't be read (offline, or OpenRouter down), so its agents' prices are unknown for that reason. */
  pricesUnread?: true;
  interview: { mid: number | null; low: number | null; high: number | null } | null;
  /** Smarter agents' "Remembering" line (Task 8.0h), null when its part is not in the run. */
  remember: RunLine | null;
  /** The "End of the day" line (Task 2.6): one call per agent per island day, null when no agent can sleep (Classic). */
  endOfDay: RunLine | null;
}

export function estimateRun(cfg: RunConfig, prices: Partial<Record<AgentId, PricePerM | null>>): Estimate {
  const untilStopped = cfg.lengthHours === null;
  const paceOk = Number.isFinite(cfg.paceSeconds) && cfg.paceSeconds > 0;
  const decisions = cfg.lengthHours === null || !paceOk ? null : (cfg.lengthHours * 3600) / cfg.paceSeconds;
  const asking = cfg.interview?.atEnd === true;
  const remembering = smarterOn(cfg.world, 'remember');
  const unknownPart: SmarterPartCost = { usd: null, perHourUsd: null };
  // An agent that can sleep has one end-of-day call per island day, so a run has as many as it has island days.
  const daysPerHour = 60 / cfg.dayLengthMinutes;
  const sleeps = (id: AgentId): boolean => toolsFor(cfg, id).some((t) => t.name === 'sleep');
  const agents: AgentEstimate[] = cfg.agents.map((a) => {
    const free = a.provider === 'ollama' || a.provider === 'fake';
    const price = free ? null : (prices[a.id] ?? null);
    const known = free || price !== null;
    const evenings = sleeps(a.id);
    if (!known) {
      return {
        agentId: a.id, known, free, decisions, perHourUsd: null, mid: null, low: null, high: null, interviewUsd: null,
        remember: remembering ? { ...unknownPart } : null, endOfDay: evenings ? { ...unknownPart } : null,
      };
    }
    const cachedIn = price ? cachedInputPerDecision(cfg, a.id) : 0;
    // Priced at the level the model really thinks at (R-I2): Low for one that can't switch thinking off, on any provider.
    const level = effectiveThinking(a.provider, a.model, cfg.thinking);
    const interviewUsd = !asking ? null : price ? interviewCostPerAgent(price, level, cachedIn) : 0;
    const perNight = price ? costPerDecision(price, level, cachedIn) : 0;
    const endOfDay: SmarterPartCost | null = !evenings ? null : {
      usd: cfg.lengthHours === null ? null : cfg.lengthHours * daysPerHour * perNight, perHourUsd: daysPerHour * perNight,
    };
    if (!paceOk) {
      return {
        agentId: a.id, known, free, decisions: null, perHourUsd: null, mid: null, low: null, high: null, interviewUsd,
        remember: remembering ? { ...unknownPart } : null, endOfDay,
      };
    }
    // A turn's reply limit (R-C1) below the estimate's reply caps it; end-of-day turns keep their own limit.
    const out = Math.min(ESTIMATE.out, samplingFor(cfg, a.id).maxReplyTokens ?? ESTIMATE.out);
    const per = price ? costPerDecision(price, level, cachedIn, out) : 0;
    const recall = price ? rememberCostPerDecision(price) : 0;
    const mid = decisions === null ? null : per * decisions;
    return {
      agentId: a.id, known, free, decisions,
      perHourUsd: (3600 / cfg.paceSeconds) * per,
      mid,
      low: mid === null ? null : mid * ESTIMATE.lowFactor,
      high: mid === null ? null : mid * ESTIMATE.highFactor,
      interviewUsd,
      remember: !remembering ? null : { usd: decisions === null ? null : decisions * recall, perHourUsd: (3600 / cfg.paceSeconds) * recall },
      endOfDay,
    };
  });
  // Unknown agents are left out; with none known, there is nothing honest to total (never $0).
  const anyKnown = agents.some((a) => a.known);
  const sum = (pick: (a: AgentEstimate) => number | null): number | null => {
    if (!anyKnown) return null;
    let total = 0;
    for (const a of agents) {
      if (!a.known) continue;
      const v = pick(a);
      if (v === null) return null;
      total += v;
    }
    return total;
  };
  const interview = sum((a) => a.interviewUsd);
  /** A line from each agent's part (none for an agent without it), on the decisions' 0.7x-1.5x range. */
  const line = (part: (a: AgentEstimate) => SmarterPartCost | null): RunLine => {
    const mid = sum((a) => { const p = part(a); return p ? p.usd : 0; });
    return {
      mid, low: mid === null ? null : mid * ESTIMATE.lowFactor, high: mid === null ? null : mid * ESTIMATE.highFactor,
      perHourUsd: sum((a) => { const p = part(a); return p ? p.perHourUsd : 0; }),
    };
  };
  return {
    agents,
    perHourUsd: sum((a) => a.perHourUsd),
    mid: sum((a) => a.mid), low: sum((a) => a.low), high: sum((a) => a.high),
    untilStopped,
    unknownPrices: agents.filter((a) => !a.known).map((a) => a.agentId),
    interview: !asking ? null : {
      mid: interview, low: interview === null ? null : interview * ESTIMATE.lowFactor, high: interview === null ? null : interview * ESTIMATE.highFactor,
    },
    remember: remembering ? line((a) => a.remember) : null,
    endOfDay: agents.some((a) => a.endOfDay !== null) ? line((a) => a.endOfDay) : null,
  };
}

/**
 * What one reply cost at a per-million-token price: fresh input, cached input (the input price when no cache price is
 * listed) and output. Thinking tokens are inside the output; a separate thinking price, when listed, replaces the output
 * price for them. The one formula for a provider that prices replies itself (OpenAI) and for a reply that came back
 * without a cost (final review C1).
 */
export function costOfUsage(p: PricePerM, usage: Usage): number {
  const fresh = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  const reasoning = p.reasoning === null ? 0 : Math.min(usage.reasoningTokens, usage.outputTokens);
  const plain = usage.outputTokens - reasoning;
  return (fresh * p.input + usage.cachedInputTokens * (p.cacheRead ?? p.input) + plain * p.output + reasoning * (p.reasoning ?? p.output)) / 1e6;
}

export function priceFor(models: ModelInfo[], id: string): PricePerM | null {
  return models.find((m) => m.id === id)?.price ?? null;
}
