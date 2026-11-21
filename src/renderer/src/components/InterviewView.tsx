import { useId } from 'react';
import type { InterviewCondition } from '../../../shared/events';
import type { AgentInterview, AgentReport, InterviewReply, InterviewReport } from '../../../shared/report';
import { fullWords, markKind, markLabel, memoryScoreText, missingReasons, pointsText, scoreText } from '../interview';

/**
 * The three ways each agent was asked (spec §15.1), in the order asked, as the report names them. The first is what its
 * next turn would have had, named by the run's rules (fullWords, Ruling NG): its recent turns, with no notebook pasted
 * since Task 4.6; before, everything it knew.
 */
const conditions = (recentTurns: boolean): { key: InterviewCondition; head: string }[] => [
  { key: 'full', head: fullWords(recentTurns).head }, { key: 'notebook', head: 'Notebook only' }, { key: 'none', head: 'Nothing' },
];

/** A small drawn mark (no glyphs, DESIGN.md): a tick, a cross, a half-filled square for partly right, a dash for none. */
export function MarkGlyph({ kind }: { kind: ReturnType<typeof markKind> }) {
  const path = { right: 'M3 7.5l2.75 2.75L11 4.75', wrong: 'M4 4l6 6M10 4l-6 6', partly: '', none: 'M4 7h6' }[kind];
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      {kind === 'partly' ? (
        <>
          <rect x="2.75" y="2.75" width="8.5" height="8.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M3.5 10.5L10.5 3.5V10.5Z" fill="currentColor" />
        </>
      ) : (
        <path d={path} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

/** A mark, named for a screen reader ("Right", "Partly right: 33%", "No answer"). */
function Mark({ mark }: { mark: number | null }) {
  const kind = markKind(mark);
  return (
    <span className={`mark mark--${kind}`} role="img" aria-label={markLabel(mark)} data-testid="interview-mark">
      <MarkGlyph kind={kind} />
    </span>
  );
}

/** One condition's reply in a cell: the mark and the answer, then its own reason in small muted type. */
function ReplyCell({ reply }: { reply: InterviewReply | null }) {
  if (!reply) {
    return (
      <td className="interview__reply">
        <span className="interview__answer"><Mark mark={null} /><span className="muted">No answer</span></span>
      </td>
    );
  }
  return (
    <td className="interview__reply">
      <span className="interview__answer"><Mark mark={reply.mark} /><span>{reply.value}</span></span>
      {reply.why && <span className="interview__why">{reply.why}</span>}
    </td>
  );
}

/**
 * One agent's interview, on its report tab (spec §15.1): its three numbers, then every marked question with the true
 * answer and, for each way it was asked, its answer with a tick or a cross and its reason; then the unmarked questions
 * and the owner's own, answered the first way. "Who would you most like to spend time with" shows whom it really spent
 * most time near beside it.
 */
export function InterviewView({ agent, interview, recentTurns = false, ongoing = false, hideBlind = false, onReveal, revealing = false, revealProblem = null }: {
  agent: Pick<AgentReport, 'name'>; interview: AgentInterview;
  /** The run's first way had only the agent's recent turns (InterviewReport.recentTurns); left out, an older run's words. */
  recentTurns?: boolean;
  /** Its agents are still being asked (the report was opened during the interview). */
  ongoing?: boolean;
  /**
   * The run can still be ranked blind and isn't yet (Ruling JG): the answer the blind card shows stays hidden here, under
   * its name, until the owner ranks the run or chooses to see the answers (`onReveal`, which ends the blind ranking).
   */
  hideBlind?: boolean; onReveal?: () => void; revealing?: boolean; revealProblem?: string | null;
}) {
  const titleId = useId();
  const words = fullWords(recentTurns);
  const ways = conditions(recentTurns);
  const reasons = missingReasons(interview.conditions, ongoing, recentTurns);
  return (
    <section className="interview" aria-labelledby={titleId}>
      <h4 className="panel-title" id={titleId}>{agent.name}&apos;s interview</h4>
      <dl className="stats interview__stats">
        {/* U-I6: what the score is the mean mark of. */}
        <div className="stats__item"><dt>Memory score</dt><dd>{memoryScoreText(interview.memoryScore, interview.marked.length)}</dd></div>
        <div className="stats__item"><dt>Notebook worth</dt><dd>{pointsText(interview.notebookWorth)}</dd></div>
        <div className="stats__item"><dt>{words.vs}</dt><dd>{pointsText(interview.shortTermOnly)}</dd></div>
      </dl>
      {interview.marked.length > 0 && (
        <div className="interview__frame">
          <table className="data-table interview__table">
            <caption className="sr-only">{agent.name}&apos;s answers to the marked questions, asked three ways</caption>
            <thead>
              <tr>
                <th scope="col">Question</th>
                <th scope="col">True answer</th>
                {ways.map((c) => (
                  <th key={c.key} scope="col">
                    {c.head}
                    <span className="interview__head-score">{scoreText(interview.conditions[c.key].score)}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {interview.marked.map((q) => (
                <tr key={q.id}>
                  <th scope="row" className="interview__question">{q.text}</th>
                  <td className="interview__truth">{q.truth}</td>
                  {ways.map((c) => <ReplyCell key={c.key} reply={q.replies[c.key]} />)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reasons.length > 0 && (
        <ul className="interview__missing chart-note">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      )}
      {interview.free.length > 0 && (
        <dl className="interview__free">
          {interview.free.map((q) => (
            <div key={q.id} className="interview__free-row">
              <dt>{q.own ? <>{q.text} <span className="interview__yours">Your question</span></> : q.text}</dt>
              {q.blind && hideBlind && q.answer !== null ? (
                <dd className="interview__hidden" data-testid="interview-hidden">
                  <span className="muted">Hidden until you rank this run blind.</span>
                  <span className="interview__reveal">
                    <button type="button" className="btn btn--small" aria-disabled={revealing || undefined} onClick={() => { if (!revealing) onReveal?.(); }}>
                      Show the answers
                    </button>
                    <span className="chart-note">Showing them ends the blind ranking for this run.</span>
                  </span>
                  {revealProblem && <span className="note note--error" role="alert">{revealProblem}</span>}
                </dd>
              ) : (
                <dd>{q.answer ?? <span className="muted">No answer</span>}</dd>
              )}
              {q.id === 'u1' && interview.spentMostTimeNear !== null && (
                <dd className="interview__near">Spent the most time near: {interview.spentMostTimeNear}</dd>
              )}
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/**
 * The run's Interview section (spec §15.1): each agent's three numbers side by side, and the owner's own questions with
 * every agent's answer side by side, unmarked. Each agent's tab has the whole interview.
 */
export function InterviewSummary({ interview, agents }: { interview: InterviewReport; agents: Pick<AgentReport, 'agentId' | 'name' | 'color'>[] }) {
  const byId = new Map(interview.agents.map((a) => [a.agentId, a]));
  const words = fullWords(interview.recentTurns === true);
  return (
    <>
      <p className="chart-note interview__note">
        When the run ended, each agent answered the same questions three times: {words.ways}. Only answers the app can check
        against what that agent could have known are marked. Each agent&apos;s tab shows every question and answer.
      </p>
      <table className="data-table paper-table interview__scores" data-testid="interview-scores">
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col" className="num">Memory score</th>
            <th scope="col" className="num">Notebook worth</th>
            <th scope="col" className="num">{words.vs}</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => {
            const iv = byId.get(a.agentId);
            const cell = (text: string, none: boolean) => <td className={`num${none ? ' muted' : ''}`}>{text}</td>;
            return (
              <tr key={a.agentId}>
                <th scope="row"><span className="interview__agent"><span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />{a.name}</span></th>
                {cell(memoryScoreText(iv?.memoryScore ?? null, iv?.marked.length ?? 0), iv?.memoryScore == null)}
                {cell(pointsText(iv?.notebookWorth ?? null), iv?.notebookWorth == null)}
                {cell(pointsText(iv?.shortTermOnly ?? null), iv?.shortTermOnly == null)}
              </tr>
            );
          })}
        </tbody>
      </table>
      {/* One note per score (Task 8.5 fix round 1), as a paper sets them under its table. */}
      <ul className="chart-note table-notes interview__note" aria-label="Notes to the table">
        <li><strong>Memory score</strong>: the share it got right {words.way}.</li>
        <li><strong>Notebook worth</strong>: how much better it did with only its notebook than with nothing.</li>
        <li><strong>{words.vs}</strong>: {words.vsMeans}.</li>
      </ul>
      {interview.custom.length > 0 && (
        <>
          <h4 className="panel-title" id="own-questions-title">Your questions</h4>
          <div className="interview__frame">
            <table className="data-table interview__own" data-testid="own-questions" aria-labelledby="own-questions-title">
              <thead>
                <tr>
                  <th scope="col">Question</th>
                  {agents.map((a) => (
                    <th key={a.agentId} scope="col"><span className="interview__agent"><span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />{a.name}</span></th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {interview.custom.map((q, i) => (
                  <tr key={i}>
                    <th scope="row" className="interview__question">{q}</th>
                    {agents.map((a) => {
                      const answer = byId.get(a.agentId)?.free.find((f) => f.id === `c${i + 1}`)?.answer ?? null;
                      return <td key={a.agentId} className="interview__reply">{answer ?? <span className="muted">No answer</span>}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
