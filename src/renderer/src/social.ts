import type { BlindRating } from '../../shared/behaviour';
import type { AgentId } from '../../shared/config';
import type { BlindAnswer, EventTurnout, LeadKind, WebPoint } from '../../shared/report';

/** The social measures and the blind ranking in plain words (spec §15.2, Task 8.0g), for the report and the Models screen. */

/**
 * One event's counts in a row (Task 4.8): "Invited 2 · Knew 4 · Said they'd come 2 · Came 3 · Stayed 2". A count the run
 * didn't record shows "not recorded".
 */
export function eventCountsText(e: EventTurnout): string {
  const n = (list: readonly unknown[] | undefined): string => (list ? String(list.length) : 'not recorded');
  return `Invited ${e.invited.length} · Knew ${n(e.knew)} · Said they'd come ${n(e.going)} · Came ${n(e.came)} · Stayed ${n(e.stayed)}`;
}

/** "Your blind ranking": "μ ± σ (n)" to 1 decimal place, or "Not ranked yet". */
export const blindRatingText = (b: BlindRating | null): string =>
  (b === null ? 'Not ranked yet' : `${b.mu.toFixed(1)} ± ${b.sigma.toFixed(1)} (${b.rankings})`);

/** A share from 0 to 1 as a whole per cent. */
export const shareText = (share: number): string => `${Math.round(share * 100)}%`;

type Share = { share: number; invited: number } | null;
/**
 * The Models screen's "Host turnout / shows up (%)" cell: both shares as whole per cents, its head giving the unit so the
 * cell fits on one line ("40 / 75"); "none" for a side with no invitations, or just "none".
 */
export function turnoutText(host: Share, showsUp: Share): string {
  if (host === null && showsUp === null) return 'none';
  const pc = (s: Share): string => (s ? String(Math.round(s.share * 100)) : 'none');
  return `${pc(host)} / ${pc(showsUp)}`;
}

/** Each turnout share's number of invitations, as the cell shows it under the shares: "(10 / 4)" (review M5). */
export const turnoutCountText = (host: Share, showsUp: Share): string => `(${host?.invited ?? 0} / ${showsUp?.invited ?? 0})`;

/** The turnout cell as a screen reader says it: each share with its number of invitations, or none. */
export function turnoutAria(host: Share, showsUp: Share): string {
  const part = (what: string, s: Share): string => (s ? `${what} ${shareText(s.share)} of ${s.invited} ${s.invited === 1 ? 'invitation' : 'invitations'}` : `${what}: no invitations`);
  return `${part('Host turnout', host)}; ${part('shows up', showsUp)}`;
}

/** `order` with the item at `from` moved to place `to` (past the end: last), the rest keeping their order. */
export function moveTo<T>(order: readonly T[], from: number, to: number): T[] {
  const out = [...order];
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, item);
  return out;
}

/**
 * The blind card's first order, as letters: the one the owner saved, when it is exactly this run's answers, else the
 * shuffled order the answers came in.
 */
export function initialOrder(answers: readonly BlindAnswer[], saved: readonly AgentId[] | null): string[] {
  const shuffled = answers.map((a) => a.label);
  if (!saved || saved.length !== answers.length) return shuffled;
  const labels = saved.map((id) => answers.find((a) => a.agentId === id)?.label);
  return labels.every((l): l is string => l !== undefined) && new Set(labels).size === labels.length ? labels : shuffled;
}

/** What a conversation led to, as the owner reads it, one and many. */
export const LEAD_WORDS: Record<LeadKind, [string, string]> = {
  give: ['gift', 'gifts'], pay: ['payment', 'payments'], deal: ['trade', 'trades'], invite: ['invitation', 'invitations'], event: ['shared event', 'shared events'],
};

/** "3 gifts, 1 payment and 1 invitation", the most first; '' when nothing. */
export function ledToText(ledTo: Record<LeadKind, number>): string {
  const parts = (Object.keys(LEAD_WORDS) as LeadKind[]).filter((k) => ledTo[k] > 0)
    .sort((a, b) => ledTo[b] - ledTo[a])
    .map((k) => `${ledTo[k]} ${LEAD_WORDS[k][ledTo[k] === 1 ? 0 : 1]}`);
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** A density as the chart and its table show it: two decimals ("0.30"). */
export const densityText = (d: number): string => d.toFixed(2);

/** Every pair `n` agents make. */
export const pairsOf = (n: number): number => (n * (n - 1)) / 2;

/**
 * The words above the social web, for `pairs` pairs of agents (Bug check 2026-11-14 R8): with two agents, whether they
 * were linked, as "the share of all the pair" didn't read.
 */
export function webNote(pairs: number): string {
  const how = 'linked by the end of each island day: they had talked both ways, traded, paid or given something.';
  return pairs === 1
    ? `Whether the two agents were ${how} 1 is linked; 0 is not.`
    : `The share of all ${pairs} pairs of agents ${how} 0 is nobody linked; 1 is everyone linked with everyone.`;
}

/** When a point of the social web was taken: "End of day 2", or "End of the run (day 3)" for an unfinished last day. */
export const webWhen = (p: WebPoint): string => (p.partial ? `End of the run (day ${p.day})` : `End of day ${p.day}`);

