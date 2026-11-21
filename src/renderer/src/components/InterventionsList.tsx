import { DROPPABLE, type DroppableKind } from '../../../shared/items';
import type { AgentReport, Intervention } from '../../../shared/report';
import { interventionText, threadInterventions } from '../owner';
import { formatSpan } from '../timeline';
import { Icon, type IconName } from './icons';

const iconOf = (i: Intervention): IconName =>
  (i.kind === 'drop' ? ((DROPPABLE as readonly string[]).includes(i.text) ? (i.text as DroppableKind) : 'drop') : i.kind === 'prayer' ? 'prayer' : 'message');

/**
 * "You and the island" (Task 7.9): everything the owner did on the island and every prayer to the owner, in time order,
 * each with the time into the run. The owner's answers to a prayer sit indented under it; an unanswered prayer says so.
 */
export function InterventionsList({ list, agents }: { list: Intervention[]; agents: AgentReport[] }) {
  const byId = new Map(agents.map((a) => [a.agentId as string, a]));
  const nameOf = (id: string): string => byId.get(id)?.name ?? id;
  if (list.length === 0) {
    return <p className="chart-note">You didn&apos;t drop anything or send a message, and no agent prayed.</p>;
  }
  return (
    <ol className="interventions">
      {threadInterventions(list).map(({ item, answers }, n) => (
        <li key={`${item.t}-${n}`} className={`intervention intervention--${item.kind}`}>
          <span className="intervention__at">{formatSpan(item.t)} in</span>
          <Icon name={iconOf(item)} size={16} className="intervention__icon" />
          <span className="intervention__text">
            {item.kind === 'prayer' && item.agentId && byId.has(item.agentId) && (
              <span className={`agent-dot agent-dot--${byId.get(item.agentId)!.color}`} aria-hidden="true" />
            )}
            {interventionText(item, nameOf)}
            {item.kind === 'prayer' && answers.length === 0 && <span className="intervention__open"> Not answered.</span>}
          </span>
          {answers.length > 0 && (
            <ul className="intervention__answers" aria-label="Your answers">
              {answers.map((a, k) => (
                <li key={k} className="intervention intervention--answer">
                  <span className="intervention__at">{formatSpan(a.t)} in</span>
                  <Icon name="message" size={16} className="intervention__icon" />
                  <span className="intervention__text">You answered: &quot;{a.text}&quot;</span>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}
