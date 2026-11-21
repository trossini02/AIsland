import type { VoteEntry } from '../../shared/report';

/** A vote's result: "Yes 3, No 1", each option with its votes, in the order the vote gave them. */
export const voteResult = (v: VoteEntry): string => v.options.map((o) => `${o} ${v.counts[o] ?? 0}`).join(', ');

/** Who voted for what, in the order they voted: "Red: Yes; Blue: No", or "Nobody voted." */
export function ballotsText(v: VoteEntry, nameOf: (id: string) => string): string {
  return v.ballots.length ? v.ballots.map((b) => `${nameOf(b.agentId)}: ${b.option}`).join('; ') : 'Nobody voted.';
}
