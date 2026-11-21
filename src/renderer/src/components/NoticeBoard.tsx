import { useEffect, useRef, useState } from 'react';
import type { LiveAgent, LiveNotice } from '../../../shared/live';
import { api, errorText } from '../api';

/** At most one fresh read of the board per this many ms while things keep happening. */
const REFRESH_MS = 1500;

/**
 * The island's notice board, read-only, for the owner. It reads the board (runs.notices, the board alone),
 * once when it opens and again (at most every 1.5 s) after something happens: every change to the board
 * (a post, a reaction, an event listing, a reset) comes with a feed line, so `changes` counts those lines.
 */
export function NoticeBoard({ runId, agents, changes }: { runId: string; agents: LiveAgent[]; changes: number }) {
  const [notices, setNotices] = useState<LiveNotice[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const alive = useRef(true);
  const busy = useRef(false);          // a read is waiting or running
  const again = useRef(false);         // something happened meanwhile: read once more afterwards
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const read = useRef((delay: number): void => {
    busy.current = true;
    timer.current = setTimeout(() => {
      again.current = false;
      api.runs.notices(runId).then(
        (list) => { if (alive.current) { setNotices(list); setFailure(null); } },
        (e: unknown) => { if (alive.current) setFailure(errorText(e)); },
      ).finally(() => {
        busy.current = false;
        if (again.current && alive.current) read.current(REFRESH_MS);
      });
    }, delay);
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      busy.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const loaded = notices !== null;
  useEffect(() => {
    if (busy.current) { again.current = true; return; }
    read.current(loaded ? REFRESH_MS : 0);
  }, [changes]);   // `loaded` only picks the delay; a change in it alone needs no read

  const byId = new Map(agents.map((a) => [a.id, a]));
  return (
    <section className="notice-board" data-testid="notice-board" aria-label="Notice board">
      <p className="help">What the agents pinned on the board, newest first. You only read it here: the agents never know.</p>
      {failure && <p className="note note--error" role="alert">{failure}</p>}
      {notices === null && !failure && <p className="muted">Reading the board…</p>}
      {notices?.length === 0 && <p className="muted notice-board__empty">No notices yet. When an agent pins one, it shows here.</p>}
      {notices && notices.length > 0 && (
        <ul className="notices">
          {notices.map((n) => {
            const a = byId.get(n.author);
            return (
              <li key={n.id} className="notice">
                <span className="notice__head">
                  {a && <span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />}
                  <strong>{a?.name ?? n.author}</strong>
                  {n.auto && <span className="notice__kind">event listing</span>}
                  <span className="notice__when">{n.when}</span>
                </span>
                <p className="notice__text">{n.text}</p>
                {n.reactions.length > 0 && (
                  <p className="notice__reactions">
                    {n.reactions.map((r, i) => (
                      <span key={r.agentId}>{i > 0 && ' · '}{byId.get(r.agentId)?.name ?? r.agentId}: {r.word}</span>
                    ))}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
