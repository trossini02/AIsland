import type { AgentSmarter, Report } from '../../../shared/report';
import { independentNote, shareWithCi } from '../stats';

/** A figure, or "none" (muted) when there is nothing to count. */
function Figure({ text }: { text: string | null }) {
  return text === null ? <dd className="muted">none</dd> : <dd>{text}</dd>;
}

/**
 * One agent's plans and thoughts on its report tab (spec §15.3, Task 8.0h): the figures for the parts the run had on, then
 * its Thoughts page, every insight with its island day and the memories it cites. A citation of a memory it was not
 * shown is kept and marked in words, never by colour alone.
 */
export function SmarterView({ name, agentId, smarter, parts }: {
  name: string; agentId: string; smarter: AgentSmarter; parts: NonNullable<Report['smarter']>;
}) {
  const titleId = `smarter-${agentId}`;
  return (
    <section className="smarter-view" aria-labelledby={titleId} data-testid="agent-smarter">
      <h4 className="panel-title" id={titleId}>{name}&apos;s plans and thoughts</h4>
      <dl className="stats">
        {parts.dayPlans && (
          <>
            <div className="stats__item"><dt>Plans made</dt><dd>{smarter.plans}</dd></div>
            <div className="stats__item"><dt>Plan blocks kept</dt><Figure text={shareWithCi(smarter.kept, smarter.blocks)} /></div>
            <div className="stats__item"><dt>Re-plans after a surprise</dt><dd>{smarter.replans}</dd></div>
          </>
        )}
        {parts.thinkBack && (
          <>
            <div className="stats__item"><dt>Insights</dt><dd>{smarter.insights}</dd></div>
            <div className="stats__item"><dt>Citations valid</dt><Figure text={shareWithCi(smarter.validCites, smarter.cites)} /></div>
          </>
        )}
      </dl>
      <p className="chart-note smarter-view__note">
        {parts.dayPlans && 'A plan block is kept when the agent was in its place for most of it and used a tool of its kind. A re-plan after a surprise is a new plan within 10 island minutes of a drop, a crime, a fire, a death or a message from you. '}
        {parts.thinkBack && 'A citation is valid when it names one of the memories the agent was shown that night. Only the form is checked, never the meaning. '}
        {/* R-C2: one agent's plan blocks (citations) in one run are not independent tries. */}
        {independentNote(parts.thinkBack && parts.dayPlans ? 'plan block or citation' : parts.thinkBack ? 'citation' : 'plan block')}
      </p>
      {parts.thinkBack && (
        <>
          <h5 className="sub-title">Thoughts page</h5>
          {smarter.thoughts.length === 0 ? <p className="muted">No thoughts written.</p> : (
            <ol className="thoughts">
              {smarter.thoughts.map((x, i) => (
                <li key={i} className="thoughts__item">
                  <span className="thoughts__when">Day {x.day}</span>
                  <span className="thoughts__text">{x.text}</span>
                  <span className="thoughts__cites">
                    {x.cites.length ? `Memories ${x.cites.join(', ')}` : 'No memories cited'}
                    {x.invalid.length > 0 && (
                      <span className="thoughts__bad">
                        {' · '}{x.invalid.join(', ')} {x.invalid.length === 1 ? 'was' : 'were'} not among the memories it was shown
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
