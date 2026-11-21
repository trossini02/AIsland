import { useId, useRef } from 'react';
import type { AgentId } from '../../../shared/config';
import type { InboxItem } from '../../../shared/ipc';
import type { LiveAgent } from '../../../shared/live';
import { useModalDialog } from './useModalDialog';

/**
 * The owner's inbox (spec §12.10, Task 7.9): every prayer of the run, newest first, with the island clock it came at, the
 * agent's square and name, its words and a Reply that opens the message dialog addressed to that agent. A modal dialog
 * at the top right, under the Inbox button: focus stays inside, Esc closes it, and the screen puts focus back on the button.
 */
export function Inbox({ items, agents, announce = '', onReply, onClose }: {
  items: InboxItem[]; agents: LiveAgent[];
  /** The island's own news (a new prayer's toast), read out here while the screen behind the dialog is inert (review M2). */
  announce?: string;
  onReply: (agentId: AgentId, prayerId: string) => void; onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const ref = useModalDialog(closeRef);
  const titleId = useId();
  const byId = new Map(agents.map((a) => [a.id, a]));

  return (
    <dialog ref={ref} className="dialog inbox" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="inbox__head">
        <h2 id={titleId} className="dialog__title">Inbox</h2>
        <button type="button" ref={closeRef} className="btn btn--small" onClick={onClose}>Close</button>
      </div>
      <p className="dialog__body inbox__help">The agents&apos; prayers, newest first. Only you read them.</p>
      <p className="sr-only" role="status">{announce}</p>
      {items.length === 0 ? (
        <p className="inbox__empty">No prayers yet. When an agent prays, its words show here.</p>
      ) : (
        <ul className="inbox__list">
          {items.map((p) => {
            const a = byId.get(p.agentId);
            const name = a?.name ?? p.agentId;
            return (
              <li key={p.id} className="inbox__item">
                <div className="inbox__meta">
                  <span className="inbox__clock">{p.clock}</span>
                  {a && <span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />}
                  <strong className="inbox__name">{name}</strong>
                  {p.answered && <span className="inbox__answered">Answered</span>}
                  <button type="button" className="btn btn--small inbox__reply" aria-label={`Reply to ${name}`} onClick={() => onReply(p.agentId, p.id)}>
                    Reply
                  </button>
                </div>
                <p className="inbox__text">{p.text}</p>
              </li>
            );
          })}
        </ul>
      )}
    </dialog>
  );
}
