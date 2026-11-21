import type { RunEvent } from '../shared/events';
import type { SamplingPlan } from '../shared/sampling';
import { SimClock } from '../sim/clock';

/**
 * A setting an agent's provider refused during the run (review I3, research audit R-C1), as its `sampling_refused` event
 * logged it: the first one for each setting.
 */
export interface Refusal { setting: 'temperature' | 'top_p' | 'seed' | 'thinking'; asked: number | string; reason: string; t: number }

/** An agent's refusals during the run, the first for each setting, in time order. */
export function refusalsOf(events: readonly RunEvent[], agentId: string): Refusal[] {
  const out: Refusal[] = [];
  for (const e of events) {
    if (e.type !== 'sampling_refused' || e.agentId !== agentId || out.some((r) => r.setting === e.setting)) continue;
    out.push({ setting: e.setting, asked: e.asked, reason: e.reason, t: e.t });
  }
  return out;
}

/**
 * One refusal in words, with when on the island clock: "temperature 0.4 refused from Day 1, 08:12: <the provider's words>".
 * An Ollama model that takes no think setting, with thinking off, refused nothing: it has no such setting (housekeeping
 * N1), so it reads "no think setting from ...".
 */
export function refusalText(r: Refusal, dayLengthMinutes: number): string {
  const when = new SimClock(dayLengthMinutes * 60).label(r.t);
  if (r.setting === 'thinking' && r.asked === 'off') return `no think setting from ${when}: ${r.reason}`;
  return `${r.setting} ${r.asked} refused from ${when}: ${r.reason}`;
}

const KEY: Record<Refusal['setting'], keyof SamplingPlan['send'] | null> = { temperature: 'temperature', top_p: 'topP', seed: 'seed', thinking: null };

/** What the agent's calls send once its provider's refusals are dropped (review I3): the plan's, less each refused setting. */
export function sentAfterRefusals(sent: SamplingPlan['send'], refusals: readonly Refusal[]): SamplingPlan['send'] {
  const out = { ...sent };
  for (const r of refusals) {
    const k = KEY[r.setting];
    if (k) delete out[k];
  }
  return out;
}
