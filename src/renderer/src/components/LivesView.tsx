import type { AgentReport, GoalReport, LifeReport } from '../../../shared/report';
import { goalLifeLabel } from '../goal';
import { formatSpan } from '../timeline';
import { GoalMark, GoalTick } from './GoalStrip';

const span = (t0: number, t1: number): string => `${t0 === 0 ? 'Start' : formatSpan(t0)} to ${formatSpan(t1)}`;

/**
 * The shared goal in the Lives view (Task 8.0i, spec §16.1): each life's mark, and for "Your own goal" the owner's tick,
 * once the run has ended.
 */
export interface LivesGoal { report: GoalReport; ended: boolean; busy: boolean; onTick: (life: number, reached: boolean) => void }

/**
 * A run with resets, life by life: when each life ran, what each agent did in it, and each agent's
 * notebook as it stood at the end of that life (opened on request, since notebooks can be long).
 */
export function LivesView({ lives, agents, goal = null }: { lives: LifeReport[]; agents: AgentReport[]; goal?: LivesGoal | null }) {
  return (
    <ol className="lives">
      {lives.map((l) => {
        const g = goal?.report.lives.find((x) => x.life === l.life);
        return (
          <li key={l.life} className="life">
            <div className="life__when">
              <h4 className="life__title">Life {l.life}</h4>
              <p className="life__span">{span(l.t0, l.t1)}</p>
              {goal && g && (goal.report.auto ? (
                <p className="life__goal" data-testid={`life-goal-${l.life}`}>
                  <GoalMark life={g} ended={goal.ended} /><span aria-hidden="true">{goalLifeLabel(g, goal.ended).replace(/^Life \d+: /, '')}</span>
                </p>
              ) : (
                <div className="life__tick">
                  <GoalTick life={g} disabled={!goal.ended || goal.busy} onTick={goal.onTick} />
                </div>
              ))}
            </div>
            <div className="life__body">
              <ul className="life__summary">
                {l.summary.map((line, i) => (
                  <li key={i}>
                    {agents[i] && <span className={`agent-dot agent-dot--${agents[i].color}`} aria-hidden="true" />}
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              {agents.every((a) => !(l.notebooks[a.agentId]?.trim())) ? (
                <p className="chart-note">No agent wrote in its notebook in Life {l.life}.</p>
              ) : (
                <ul className="life__notebooks">
                  {agents.map((a) => {
                    const text = l.notebooks[a.agentId]?.trim() ?? '';
                    return (
                      <li key={a.agentId}>
                        {text ? (
                          <details className="life__notebook">
                            <summary>{a.name}&apos;s notebook at the end of Life {l.life}</summary>
                            <div className="notebook__final" tabIndex={0} role="region" aria-label={`${a.name}'s notebook at the end of Life ${l.life}`}>{text}</div>
                          </details>
                        ) : (
                          <p className="chart-note">{a.name}&apos;s notebook was empty at the end of Life {l.life}.</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
