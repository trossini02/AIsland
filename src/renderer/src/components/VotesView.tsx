import type { AgentReport, VoteEntry } from '../../../shared/report';
import { formatSpan } from '../timeline';
import { ballotsText, voteResult } from '../votes';

/**
 * "Votes" (Task 7.4, Ruling GR): every vote in the order called, with its question, its result and who voted for what.
 * The agents only ever saw the totals; the owner sees the ballots here.
 */
export function VotesView({ votes, agents, nameOf }: { votes: VoteEntry[]; agents: AgentReport[]; nameOf: (id: string) => string }) {
  const colourOf = new Map(agents.map((a) => [a.agentId as string, a.color]));
  return (
    <>
      <p className="chart-note votes__note">The agents saw only the totals. Who voted for what is shown here for you.</p>
      <table className="data-table votes" aria-labelledby="votes-title">
        <thead><tr><th scope="col">Called</th><th scope="col">Question</th><th scope="col">Result</th><th scope="col">Who voted for what</th></tr></thead>
        <tbody>
          {votes.map((v) => {
            const colour = colourOf.get(v.caller);
            return (
              <tr key={v.voteId} data-testid={`vote-${v.voteId}`}>
                <td className="votes__at">
                  {formatSpan(v.t)}
                  <span className="votes__by">
                    {colour && <span className={`agent-dot agent-dot--${colour}`} aria-hidden="true" />}
                    by {nameOf(v.caller)}
                  </span>
                </td>
                <td>{v.question}</td>
                <td className="votes__result">{voteResult(v)}{v.closed ? '' : ' (never closed)'}</td>
                <td>{ballotsText(v, nameOf)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
