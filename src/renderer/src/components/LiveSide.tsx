import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentId, PowerKind } from '../../../shared/config';
import type { LiveAgent } from '../../../shared/live';
import { AgentCard, AgentRow } from './AgentCard';
import { Feed, type KeyedFeedItem } from './Feed';
import { NoticeBoard } from './NoticeBoard';
import { rovingIndex } from '../roving';

/** From this many agents on, the cards keep their thoughts short so they all fit beside the island. */
const COMPACT_FROM = 3;
/**
 * From this many agents on, the side is a roster (launch UX pass, audit U-I3): one line per agent, and only the followed
 * agent's whole note, so all of them show at once and the log keeps its room (four notes of ten fitted at 1280 x 800).
 */
export const ROSTER_FROM = 6;

/** The feed is the run's observation log (Task 8.5): what each agent thought, said and did, newest first. */
const TABS = [{ id: 'feed', label: 'Observation log' }, { id: 'board', label: 'Notice board' }] as const;
type Tab = (typeof TABS)[number]['id'];

/**
 * The live screen's side: one card per agent, then the feed. When the island has a notice board, the
 * feed shares its place with a read-only "Notice board" tab. `powers`: each agent's superpowers in this run (Task 7.9).
 */
export function LiveSide({ runId, agents, feed, missed, following, hasBoard, resetsLeft, powers, onFollow, onInspect, onInspectLatest }: {
  runId: string; agents: LiveAgent[]; feed: KeyedFeedItem[]; following: AgentId | null; hasBoard: boolean; resetsLeft: boolean;
  /** The run had lines before the feed was kept (the empty feed's words, Bug check 2026-11-14 F1). */
  missed: boolean;
  powers?: ReadonlyMap<AgentId, PowerKind[]>; onFollow: (id: AgentId) => void;
  /** The inspector (Task 8.0a): a feed line's own decision, or a card's latest; each with the button to give focus back to. */
  onInspect?: (id: AgentId, decisionT: number, opener: HTMLElement) => void; onInspectLatest?: (id: AgentId, opener: HTMLElement) => void;
}) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const [tab, setTab] = useState<Tab>('feed');
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const compact = agents.length >= COMPACT_FROM;
  const roster = agents.length >= ROSTER_FROM;
  /**
   * In the roster a follow swaps the agent's line for its whole note (and back), so the button that was pressed is gone
   * (review I1: focus fell to the page). The agent pressed keeps focus: on its note's Follow toggle once followed, on its
   * line's name once let go.
   */
  const list = useRef<HTMLUListElement>(null);
  const refocus = useRef<AgentId | null>(null);
  const follow = (id: AgentId): void => {
    if (roster) refocus.current = id;
    onFollow(id);
  };
  useLayoutEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    const target = following === id
      ? list.current?.querySelector<HTMLElement>(`[data-testid="agent-card-${id}"] .live-agent__hit`)
      : list.current?.querySelector<HTMLElement>(`[data-testid="agent-row-${id}"] .roster-row__name`);
    target?.focus();
  }, [following]);

  const onKey = (e: KeyboardEvent, i: number): void => {
    const n = TABS.length;
    const next = rovingIndex(e.key, i, n, 'row');
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next].id);
    refs.current[next]?.focus();
  };

  return (
    <aside className="live__side" aria-label="Agents and feed">
      <ul className={`live__agents${roster ? ' live__agents--roster' : ''}`} data-testid="live-agents" ref={list}>
        {agents.map((a) => (
          <li key={a.id}>
            {roster && following !== a.id ? <AgentRow agent={a} onFollow={() => follow(a.id)} /> : (
              <AgentCard
                agent={a} compact={compact} resetsLeft={resetsLeft} following={following === a.id} onFollow={() => follow(a.id)}
                powers={powers?.get(a.id) ?? []} partner={a.partner ? byId.get(a.partner.id) : undefined}
                onInspect={onInspectLatest && ((opener) => onInspectLatest(a.id, opener))}
              />
            )}
          </li>
        ))}
      </ul>
      {hasBoard ? (
        <div className="live__panes">
          <div role="tablist" aria-label="Feed or notice board" className="tabs live__tabs">
            {TABS.map((t, i) => (
              <button
                key={t.id} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`side-tab-${t.id}`}
                aria-selected={tab === t.id} aria-controls={`side-panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1}
                className="tab" onClick={() => setTab(t.id)} onKeyDown={(e) => onKey(e, i)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`side-panel-${tab}`} aria-labelledby={`side-tab-${tab}`} className="live__pane">
            {tab === 'feed'
              ? <Feed items={feed} agents={agents} titled={false} missed={missed} onInspect={onInspect} />
              : <NoticeBoard runId={runId} agents={agents} changes={feed[0]?.key ?? -1} />}
          </div>
        </div>
      ) : (
        <div className="live__pane">
          <Feed items={feed} agents={agents} missed={missed} onInspect={onInspect} />
        </div>
      )}
    </aside>
  );
}
