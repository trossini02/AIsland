import { useId, useRef, useState, type FormEvent } from 'react';
import type { AgentId } from '../../../shared/config';
import type { LiveAgent } from '../../../shared/live';
import { api, errorText } from '../api';
import { MESSAGE_MAX, messageLength, nameOnlyWarning } from '../owner';
import { BusyLabel } from './BusyLabel';
import { useModalDialog } from './useModalDialog';

/** Who a message is for, and the prayer it answers (from the inbox's Reply), if any. */
export interface MessageDraft { to: AgentId | 'all'; replyTo: string | null }

/**
 * The owner's message to the island (spec §12.4, Task 7.9): to everyone, or to one agent alone, up to 300 characters.
 * A modal dialog, so focus stays inside and Esc closes it; the screen puts focus back on the button that opened it. The
 * main process's answer ("Sent to Red.", or why not) shows under the box, and the dialog stays open for another. Both
 * live regions are there from the start and only filled, so a screen reader reads them out (review M2); `announce` is
 * the island's own news (a new prayer), which the dialog reads out while the screen behind it is inert.
 */
export function MessageComposer({ runId, agents, draft, announce = '', onClose }: {
  runId: string; agents: LiveAgent[]; draft: MessageDraft; announce?: string; onClose: () => void;
}) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const ref = useModalDialog(textRef);
  const titleId = useId(), toId = useId(), textId = useId(), countId = useId();
  const [to, setTo] = useState<AgentId | 'all'>(draft.to);
  const [replyTo, setReplyTo] = useState(draft.replyTo);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const length = messageLength(text);
  const tooLong = length > MESSAGE_MAX;
  const warning = nameOnlyWarning(to, text, agents);
  const replyingTo = replyTo ? agents.find((a) => a.id === to) : undefined;

  const send = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || tooLong || text.trim() === '') return;
    setBusy(true);
    try {
      const r = await api.runs.message(runId, to, text, replyTo);
      setResult(r);
      if (r.ok) { setText(''); setReplyTo(null); }
    } catch (err) {
      setResult({ ok: false, message: errorText(err) });
    } finally {
      setBusy(false);
      textRef.current?.focus();
    }
  };

  return (
    <dialog ref={ref} className="dialog composer" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id={titleId} className="dialog__title">Message</h2>
      <p className="dialog__body composer__help">
        One agent reads it as a voice only it can hear; everyone hears it as a voice from the sky. They read it at their next turn.
      </p>
      <form className="composer__form" onSubmit={(e) => { void send(e); }}>
        <div className="composer__to">
          <label className="label" htmlFor={toId}>To</label>
          <select
            id={toId} className="input" value={to}
            onChange={(e) => { setTo(e.target.value as AgentId | 'all'); setReplyTo(null); setResult(null); }}
          >
            <option value="all">Everyone</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {replyingTo && <span className="composer__reply">Answers {replyingTo.name}&apos;s prayer</span>}
        </div>
        <label className="label" htmlFor={textId}>Message</label>
        <textarea
          id={textId} ref={textRef} className="input textarea composer__text" rows={4} value={text} aria-describedby={countId}
          aria-invalid={tooLong || undefined} placeholder="Write to the agents…"
          onChange={(e) => { setText(e.target.value); setResult(null); }}
        />
        <p className={`composer__count${tooLong ? ' composer__count--over' : ''}`} id={countId}>
          {length} / {MESSAGE_MAX}
          {tooLong && <span className="sr-only">: too long</span>}
        </p>
        <p className="note note--ok composer__result" role="status" data-testid="composer-result">{result?.ok ? result.message : ''}</p>
        <p className="note note--error composer__result" role="alert">{result && !result.ok ? result.message : ''}</p>
        <p className="sr-only" role="status">{announce}</p>
        <div role="status">{warning && <p className="note note--warn" data-testid="composer-name-warning">{warning}</p>}</div>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn--primary" disabled={busy || tooLong || text.trim() === ''}>
            <BusyLabel busy={busy} idle="Send" working="Sending…" />
          </button>
        </div>
      </form>
    </dialog>
  );
}
