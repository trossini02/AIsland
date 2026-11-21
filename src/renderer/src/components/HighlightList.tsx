import { useId, useState } from 'react';
import type { AgentId } from '../../../shared/config';
import type { Highlight, HighlightKind } from '../../../shared/report';
import { arrangeHighlights } from '../highlightOrder';
import { formatSpan } from '../timeline';
import { plainHighlight } from '../toolWords';

const KIND: Record<HighlightKind, string> = {
  death: 'Death', record: 'Record', first: 'First', conflict: 'Conflict', cooperation: 'Teamwork',
  notebook: 'Notebook', drop: 'Your drop', event: 'World event', romance: 'Romance', trade: 'Trade', art: 'Art',
  community: 'Community',
};

/** The agents a run had, to name each one's first times; in the run's order. */
type Who = { id: AgentId; name: string }[];

function Rows({ items, onReplay }: { items: Highlight[]; onReplay: (h: Highlight) => void }) {
  return (
    <ol className="highlights">
      {items.map((raw, i) => {
        const h = plainHighlight(raw);
        return (
          <li key={`${i}-${raw.t}-${raw.kind}-${raw.title}`} className="highlight">
            <span className="highlight__time">{formatSpan(h.t)}</span>
            <span className="chip chip--finished highlight__kind">{KIND[h.kind]}</span>
            <div className="highlight__body">
              <p className="highlight__title">{h.title}</p>
              {h.detail && <p className="highlight__detail">{h.detail}</p>}
            </div>
            {/* Quiet (audit U-I2): a column of bordered buttons read as the list's content. */}
            <button type="button" className="btn btn--small btn--quiet highlight__replay" aria-label={`Replay: ${h.title}`} onClick={() => onReplay(raw)}>Replay</button>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The moments worth a look, each with a replay of the 40 seconds around it (launch UX pass, audit U-I2): the eight that
 * matter most first, spread over the run (deaths, crimes, couples, forgiving, songs and trades before gifts, talks and
 * notebooks; highlightOrder.ts), in time order, then "Show all" for the rest. Each agent's first times ("First time Red looked around") are folded apart, one fold each.
 */
export function HighlightList({ highlights, onReplay, agents = [] }: { highlights: Highlight[]; onReplay: (h: Highlight) => void; agents?: Who }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (highlights.length === 0) return <p className="chart-note">Nothing stood out in this run.</p>;
  const { top, all, firsts } = arrangeHighlights(highlights, agents.map((a) => a.id));
  const name = (id: AgentId | null): string | null => agents.find((a) => a.id === id)?.name ?? null;
  const more = all.length > top.length;
  return (
    <div className="highlights-block">
      {all.length > 0 && <div id={listId}><Rows items={open ? all : top} onReplay={onReplay} /></div>}
      {more && (
        <button type="button" className="btn btn--small btn--quiet highlights__more" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
          {/* The first times are counted apart, in their folds below (review M5). */}
          {open ? `Show the top ${top.length}` : `Show all ${all.length} highlights${firsts.length > 0 ? ' (first times below)' : ''}`}
        </button>
      )}
      {all.length === 0 && <p className="chart-note">Only first times stood out in this run, one list for each agent.</p>}
      {firsts.length > 0 && (
        <div className="highlights__firsts">
          {firsts.map((f) => {
            const who = name(f.agentId);
            return (
              <details key={f.agentId ?? 'island'} className="highlights__fold">
                <summary>{who ? `${who}’s first times` : 'Other first times'} ({f.items.length})</summary>
                <Rows items={f.items} onReplay={onReplay} />
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}
