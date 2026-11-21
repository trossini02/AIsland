import type { AgentId, RunConfig } from '../../shared/config';
import {
  PROVIDER_DEFAULTS, researchOf, samplingFor, samplingPlan, type ResearchConfig, type SamplingNote, type SamplingSettings,
} from '../../shared/sampling';

/**
 * New run's Research settings (research audit R-C1, R-I1, R-I9, R-I10): pure changes to a setup's research block. A setup
 * whose settings are all back to their defaults loses the block, so it is saved exactly as a setup without them.
 */

const isDefault = (r: ResearchConfig): boolean =>
  JSON.stringify(r.sampling) === JSON.stringify(PROVIDER_DEFAULTS) && Object.keys(r.agents).length === 0 && !r.shuffleSlots && r.formatTrial && !r.slots;

/** The setup with its research block changed, or without one when every setting is back to its default. */
export function withResearch(c: RunConfig, change: (r: ResearchConfig) => ResearchConfig): RunConfig {
  const next = change(researchOf(c));
  const { research: _old, ...rest } = c;
  return isDefault(next) ? rest : { ...rest, research: next };
}

/** One sampling setting for every agent (each agent with its own settings keeps them). */
export function setSampling(c: RunConfig, k: keyof SamplingSettings, v: number | null): RunConfig {
  return withResearch(c, (r) => ({ ...r, sampling: { ...r.sampling, [k]: v } }));
}

/** One setting of one agent's own: it starts from the run's settings, then differs in this one. */
export function setAgentSampling(c: RunConfig, id: AgentId, k: keyof SamplingSettings, v: number | null): RunConfig {
  return withResearch(c, (r) => ({ ...r, agents: { ...r.agents, [id]: { ...(r.agents[id] ?? r.sampling), [k]: v } } }));
}

/** The agent goes back to the run's settings. */
export function dropAgentSampling(c: RunConfig, id: AgentId): RunConfig {
  return withResearch(c, (r) => {
    const { [id]: _gone, ...agents } = r.agents;
    return { ...r, agents };
  });
}

/** The answer schema's 60-second trial (R-I1): on by default; off, a model steps down only when its provider refuses the schema. */
export function setFormatTrial(c: RunConfig, on: boolean): RunConfig {
  return withResearch(c, (r) => ({ ...r, formatTrial: on }));
}

/** The island seed (R-I10): it fixes the island and the run's chance; "Run again" keeps it. */
export function setWorldSeed(c: RunConfig, seed: number): RunConfig {
  return { ...c, world: { ...c.world, seed } };
}

/** The run seed (review I4): the order of turns, chance events and the slot shuffle; the island seed builds the island only. */
export function setRunSeed(c: RunConfig, seed: number): RunConfig {
  return { ...c, runSeed: seed };
}

/** A fresh seed, as a new setup draws one. */
export const newSeed = (): number => Math.floor(Math.random() * 1_000_000_000);

/** "Shuffle agent slots" (R-I9): off by default. */
export function setShuffleSlots(c: RunConfig, on: boolean): RunConfig {
  return withResearch(c, (r) => ({ ...r, shuffleSlots: on }));
}

/** Each agent's notes before the run starts: what its model won't take of what is asked, and why (the run's own rule). */
export function agentNotes(c: RunConfig): Record<string, SamplingNote[]> {
  return Object.fromEntries(c.agents.map((a) => [a.id, samplingPlan(a.provider, a.model, c.thinking, samplingFor(c, a.id)).notes]));
}
