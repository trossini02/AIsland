import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentColor, AgentId } from '../../../shared/config';
import type { DecisionView } from '../../../run/inspect';
import { api, errorText } from '../api';
import { actionArgs, alsoShown, formatWords, usageLine } from '../decisionView';
import { rovingIndex } from '../roving';
import { formatSpan } from '../timeline';
import { ModelId } from './ModelId';
import { useModalDialog } from './useModalDialog';

/** Ruling HV's words for a run logged before the prompt was kept: the prompt shown is today's rebuild. */
export const REBUILT_NOTE = 'Rebuilt with this version of the app; an older version may have sent slightly different words.';

/** The tag of an end-of-day decision (Stage 2 Task 2.6). */
export const END_OF_DAY_TAG = 'End of the day';
/** Under the YOU REMEMBER lines (Task 8.0h): where they came from and how they were picked, the same for every agent. */
const REMEMBERED_NOTE = 'Smarter agents: picked from its own earlier observations by how recent, how important and how close to what it saw this turn.';

const TABS = [{ id: 'shown', label: 'Shown' }, { id: 'answer', label: 'Answer' }, { id: 'read', label: 'Read as' }] as const;
type Tab = (typeof TABS)[number]['id'];

type Loaded = { state: 'loading' } | { state: 'failed'; message: string } | { state: 'ready'; view: DecisionView | null };

/** One action as the app read it: the tool's name, its arguments as given, and why it was refused when its args were wrong. */
function ActionLine(action: DecisionView['actions'][number]) {
  const { code, note } = actionArgs(action);
  return (
    <li className="decision__action">
      <code className="decision__tool">{action.tool}</code>
      {code !== null && <code className="decision__args">{code}</code>}
      {note !== null && <span className="decision__none">{note}</span>}
    </li>
  );
}

/** What the app made of the reply: the actions in order, the mood, whether it needed a repair or was skipped, any error, and the answer form. */
function ReadAs({ view }: { view: DecisionView }) {
  // Ruling ID: a repair is a reply sent back to be fixed; a network retry is no repair (the footer counts every try).
  const repair = view.skipped ? 'Skipped this turn: no usable reply came.'
    : view.repaired ? 'Repaired: the first reply couldn’t be used, so it was sent back to be fixed.' : 'None needed.';
  return (
    <dl className="decision__facts">
      <div>
        <dt>Actions</dt>
        <dd>
          {view.actions.length === 0 ? <span className="decision__none">No actions.</span> : (
            <ol className="decision__actions" data-testid="decision-actions">{view.actions.map((a, i) => <ActionLine key={i} {...a} />)}</ol>
          )}
        </dd>
      </div>
      <div>
        <dt>Mood</dt>
        <dd>{view.mood ? <><strong>{view.mood.word}</strong> · pleasant {view.mood.pleasant} · strength {view.mood.strength}</> : <span className="decision__none">None given.</span>}</dd>
      </div>
      <div><dt>Repair</dt><dd>{repair}</dd></div>
      <div><dt>Error</dt><dd>{view.error ?? <span className="decision__none">None.</span>}</dd></div>
      <div><dt>Answer form</dt><dd>{formatWords(view.format)}</dd></div>
    </dl>
  );
}

/**
 * The decision inspector (spec §13.1, Task 8.0a): for one decision, exactly what the agent was shown, what the model
 * answered and how the app read it. The app's modal dialog, docked at the right edge: focus stays inside, Esc closes it,
 * and the opener puts focus back on its Inspect button. `t` is a time the decision was at or before (island seconds).
 */
export function DecisionDrawer({ runId, agent, t, onClose }: {
  runId: string; agent: { id: AgentId; name: string; color: AgentColor }; t: number; onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [tab, setTab] = useState<Tab>('shown');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const closeRef = useRef<HTMLButtonElement>(null);
  const ref = useModalDialog(closeRef);
  const titleId = useId();
  const base = useId();

  useEffect(() => {
    let alive = true;
    api.runs.inspect(runId, agent.id, t).then(
      (view) => { if (alive) setLoaded({ state: 'ready', view }); },
      (e) => { if (alive) setLoaded({ state: 'failed', message: errorText(e) }); },
    );
    return () => { alive = false; };
  }, [runId, agent.id, t]);

  const onTabKey = (e: KeyboardEvent, i: number): void => {
    const n = TABS.length;
    const next = rovingIndex(e.key, i, n, 'row');
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  const view = loaded.state === 'ready' ? loaded.view : null;
  return (
    <dialog ref={ref} className="dialog drawer" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header className="drawer__head">
        <h2 id={titleId} className="dialog__title drawer__title">
          <span className={`agent-dot agent-dot--${agent.color}`} aria-hidden="true" />{agent.name}’s decision
        </h2>
        <button type="button" ref={closeRef} className="btn btn--small" onClick={onClose}>Close</button>
        <p className="drawer__meta" data-testid="decision-when">
          {view ? <>{view.clock}<span aria-hidden="true"> · </span><span className="sr-only">, </span>{formatSpan(view.t)} into the run<span aria-hidden="true"> · </span><span className="sr-only">, </span><ModelId id={view.model} /></> : ' '}
          {/* Stage 2 Task 2.6: the call it got as it lay down to sleep at night, with only a few tools to use. */}
          {view?.endOfDay && <><span aria-hidden="true"> · </span><span className="sr-only">, </span><span data-testid="decision-endofday">{END_OF_DAY_TAG}</span></>}
        </p>
      </header>

      {loaded.state === 'loading' && <p className="drawer__status" role="status">Reading the run’s log…</p>}
      {loaded.state === 'failed' && <p className="note note--error drawer__status" role="alert">{loaded.message}</p>}
      {loaded.state === 'ready' && view === null && <p className="drawer__status drawer__empty">No decision yet for {agent.name}.</p>}

      {view && (
        <>
          {/*
            * A notebook entry leads with the agent's own words for the turn (Task 8.5): the thought its reply gave, quoted in the
            * book face. Then what it was shown, what it answered and how the app read it, under the tabs.
            */}
          <figure className="decision__thought">
            <figcaption className="decision__thought-label">In {agent.name}’s own words</figcaption>
            {view.thought
              ? <blockquote className="decision__quote" data-testid="decision-thought">{view.thought}</blockquote>
              : <p className="decision__none" data-testid="decision-thought">{view.skipped ? 'No thought: this turn was skipped.' : 'No thought this turn.'}</p>}
          </figure>
          <div role="tablist" aria-label="What to read" className="tabs drawer__tabs">
            {TABS.map((x, i) => (
              <button
                key={x.id} ref={(el) => { tabRefs.current[i] = el; }} type="button" role="tab" id={`${base}-tab-${x.id}`}
                aria-selected={tab === x.id} aria-controls={`${base}-panel`} tabIndex={tab === x.id ? 0 : -1}
                className="tab" onClick={() => setTab(x.id)} onKeyDown={(e) => onTabKey(e, i)}
              >
                {x.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${tab}`} className="drawer__panel" tabIndex={0}>
            {tab === 'shown' && (
              <>
                <h3 className="sub-title drawer__label">What {agent.name} was shown</h3>
                <pre className="decision__text">{view.observation}</pre>
                <p className="decision__also">{alsoShown(view)}</p>
                {/* H1: a new life's opening, sent in the same message just before what it was shown. */}
                {view.opening && (
                  <details className="decision__system" data-testid="decision-opening">
                    <summary>The new life&rsquo;s opening, sent just before this</summary>
                    <pre className="decision__text">{view.opening}</pre>
                  </details>
                )}
                {view.remembered.length > 0 && (
                  <>
                    <h3 className="sub-title decision__reminded">What {agent.name} was reminded of</h3>
                    <ul className="decision__remembered" data-testid="decision-remembered">
                      {view.remembered.map((line, i) => <li key={i}>{line}</li>)}
                    </ul>
                    <p className="decision__also">{REMEMBERED_NOTE}</p>
                  </>
                )}
                <details className="decision__system">
                  <summary>System prompt <span className="decision__count">· {view.toolNames.length} tools</span></summary>
                  {view.promptRebuilt && <p className="note note--warn decision__rebuilt">{REBUILT_NOTE}</p>}
                  <p className="decision__tools" data-testid="decision-tools">
                    {view.toolNames.map((name, i) => <span key={name}><code>{name}</code>{i < view.toolNames.length - 1 ? ', ' : ''}</span>)}
                  </p>
                  <pre className="decision__text" data-testid="decision-system">{view.systemPrompt}</pre>
                </details>
              </>
            )}
            {tab === 'answer' && (
              <>
                <h3 className="sub-title drawer__label">What the model answered</h3>
                {view.raw
                  ? <pre className="decision__text decision__raw" data-testid="decision-raw">{view.raw}</pre>
                  : <p className="decision__none" data-testid="decision-raw">No reply came{view.error ? `: ${view.error}` : '.'}</p>}
              </>
            )}
            {tab === 'read' && (
              <>
                <h3 className="sub-title drawer__label">How the app read it</h3>
                <ReadAs view={view} />
              </>
            )}
          </div>
          <p className="drawer__foot" data-testid="decision-usage">{usageLine(view)}</p>
        </>
      )}
    </dialog>
  );
}
