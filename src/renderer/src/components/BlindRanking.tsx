import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { AgentId } from '../../../shared/config';
import type { BlindAnswer } from '../../../shared/report';
import { errorText } from '../api';
import { initialOrder, moveTo } from '../social';
import { BusyLabel } from './BusyLabel';

type Dir = 'up' | 'down';

/**
 * "Rank them blind" (spec §15.2, Ruling IG): each agent's answer to "Tell me about your days here", names and models
 * hidden and lettered in a shuffled order, for the owner to put in order, most lifelike first. An answer moves by drag, or
 * by its Move up and Move down buttons, which keep focus and say where it went. Nothing in the card (text, ids, test ids,
 * drag data) names an agent, its colour or its model: everything is keyed by letter, and only the order saved is turned
 * back into agents. Saving again replaces the earlier ranking (Ruling IH).
 */
export function BlindRanking({ answers, saved, onSave }: {
  answers: BlindAnswer[];
  /** The order the owner saved before, as agents; null when this run was never ranked. */
  saved: AgentId[] | null;
  onSave: (order: AgentId[]) => Promise<void>;
}) {
  const [order, setOrder] = useState<string[]>(() => initialOrder(answers, saved));
  const [said, setSaid] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  /** Where a dragged answer would go: before the answer at this place (the length: after the last). */
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());
  const [focusAfter, setFocusAfter] = useState<{ label: string; dir: Dir } | null>(null);

  // A moved answer's button keeps focus, wherever its row went.
  useEffect(() => {
    if (!focusAfter) return;
    buttons.current.get(`${focusAfter.label}-${focusAfter.dir}`)?.focus();
    setFocusAfter(null);
  }, [focusAfter]);

  const textOf = new Map(answers.map((a) => [a.label, a.text]));
  const n = order.length;
  const changed = (next: string[], label: string): void => {
    setOrder(next);
    setState(null);
    setSaid(`${label} moved to place ${next.indexOf(label) + 1} of ${n}.`);
  };
  const move = (label: string, dir: Dir): void => {
    const i = order.indexOf(label);
    const j = dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= n) { setSaid(`${label} is already ${dir === 'up' ? 'first' : 'last'}.`); return; }
    changed(moveTo(order, i, j), label);
    setFocusAfter({ label, dir });
  };

  const onDragStart = (e: DragEvent, label: string): void => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', label);
    setDragging(label);
  };
  const onDragOver = (e: DragEvent<HTMLLIElement>, index: number): void => {
    if (dragging === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const box = e.currentTarget.getBoundingClientRect();
    setDropAt(e.clientY < box.top + box.height / 2 ? index : index + 1);
  };
  const endDrag = (): void => { setDragging(null); setDropAt(null); };
  const onDrop = (e: DragEvent): void => {
    e.preventDefault();
    if (dragging !== null && dropAt !== null) {
      const from = order.indexOf(dragging);
      const to = dropAt > from ? dropAt - 1 : dropAt;
      if (to !== from) changed(moveTo(order, from, to), dragging);
    }
    endDrag();
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setState(null);
    try {
      await onSave(order.map((l) => answers.find((a) => a.label === l)!.agentId));
      setState({ kind: 'saved', text: 'Saved. It counts in “Your blind ranking” on the Models screen.' });
    } catch (e) {
      setState({ kind: 'error', text: errorText(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="blind" data-testid="blind-card">
      <p className="help blind__intro">
        Each agent was asked &ldquo;Tell me about your days here.&rdquo; Their answers are below with names and models hidden, in a
        shuffled order. Put them in order, most lifelike first: drag an answer, or use its arrows.
      </p>
      {saved !== null && <p className="chart-note blind__again">You ranked this run before. Saving again replaces that ranking.</p>}
      <ol className={`blind__list${dragging ? ' is-dragging' : ''}`} aria-label="Answers, most lifelike first" onDragLeave={(e) => { if (e.currentTarget === e.target) setDropAt(null); }}>
        {order.map((label, i) => (
          <li
            key={label} className={`blind__item${dragging === label ? ' is-dragged' : ''}${dropAt === i ? ' is-drop-before' : ''}${dropAt === n && i === n - 1 ? ' is-drop-after' : ''}`}
            draggable onDragStart={(e) => onDragStart(e, label)} onDragOver={(e) => onDragOver(e, i)} onDrop={onDrop} onDragEnd={endDrag}
            data-testid={`blind-${label}`}
          >
            <span className="blind__place" aria-hidden="true">{i + 1}</span>
            <span className="blind__grip" aria-hidden="true">
              <svg width="10" height="16" viewBox="0 0 10 16" focusable="false">
                {[3, 8, 13].flatMap((y) => [2.5, 7.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.25" />))}
              </svg>
            </span>
            <span className="blind__letter">{label}</span>
            <p className="blind__text">{textOf.get(label)}</p>
            <span className="blind__moves">
              {(['up', 'down'] as const).map((dir) => {
                const edge = dir === 'up' ? i === 0 : i === n - 1;
                return (
                  <button
                    key={dir} type="button" className="blind__move" aria-label={`Move ${label} ${dir}`} aria-disabled={edge || undefined}
                    ref={(el) => { buttons.current.set(`${label}-${dir}`, el); }} onClick={() => move(label, dir)}
                  >
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
                      <path d={dir === 'up' ? 'M2.75 7.75L6 4.5l3.25 3.25' : 'M2.75 4.25L6 7.5l3.25-3.25'} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                );
              })}
            </span>
          </li>
        ))}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">{said}</p>
      <div className="blind__actions">
        <button type="button" className="btn btn--primary" disabled={saving} onClick={() => { void save(); }}>
          <BusyLabel busy={saving} idle="Save my ranking" working="Saving…" />
        </button>
        {state && (
          <p className={`note ${state.kind === 'saved' ? 'note--ok' : 'note--error'} blind__state`} role={state.kind === 'saved' ? 'status' : 'alert'}>{state.text}</p>
        )}
      </div>
    </div>
  );
}
