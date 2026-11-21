import type { RefObject } from 'react';
import type { LiveState } from '../../../shared/live';
import { costText, formatUsd, parseClock, runningFor } from '../format';
import { liveGoalText } from '../goal';
import { useTooltip } from '../tooltip';
import { waitingLine } from '../smarter';
import { DayStrip } from './IslandTime';
import { StatusChip } from './StatusChip';

/** Seconds as h:mm. */
export function hoursMinutes(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * Cost against the estimate, in plain words. Once some answer's cost couldn't be counted (final review C1), the known part
 * with "+ price unknown" (Ruling KM), and no "of about": the estimate can't hold a price nobody knows. `free`: every
 * agent runs on this computer, so a run until stopped, which has no estimate, still reads free (Bug check 2026-11-14 M8).
 */
export function costLine(live: Pick<LiveState, 'costUsd' | 'estimateMidUsd'> & { costUnknown?: LiveState['costUnknown'] }, free = false): string {
  if ((live.costUnknown ?? []).length > 0) return costText(live.costUsd, true);
  if (live.estimateMidUsd === 0 || free) return `${formatUsd(live.costUsd)} (free)`;
  return live.estimateMidUsd === null
    ? formatUsd(live.costUsd)
    : `${formatUsd(live.costUsd)} of about ${formatUsd(live.estimateMidUsd)}`;
}

/**
 * The goal's words under the Goal fact, clipped to one line; their whole shows in the shared tooltip on hover or focus
 * (review M5, Stage 7's `useTooltip`), and a screen reader reads them whole.
 */
function GoalWords({ text }: { text: string }) {
  const tip = useTooltip();
  return (
    <dd className="fact__sub fact__goal" {...tip.hoverProps}>
      <span className="fact__sub--clip" tabIndex={0} data-testid="live-goal-text" {...tip.focusProps}>{text}</span>
      {tip.shown && <span role="tooltip" className="tooltip fact__tip">{text}</span>}
    </dd>
  );
}

/** "Life 2 · 1 reset": shown when the run has resets, or has had one. */
function lifeLine(live: Pick<LiveState, 'life' | 'resets'>, resetEveryHours: number | null): string | null {
  if (resetEveryHours === null && live.resets === 0) return null;
  return `Life ${live.life} · ${live.resets} ${live.resets === 1 ? 'reset' : 'resets'}`;
}

/**
 * The owner's Message button and, when the agents can pray, the Inbox button with its count of unanswered prayers
 * (Task 7.9). Each keeps a ref, so focus goes back to it when its dialog closes.
 */
export interface OwnerButtons {
  onMessage: () => void; messageRef: RefObject<HTMLButtonElement | null>;
  inbox: { unanswered: number; onOpen: () => void; ref: RefObject<HTMLButtonElement | null> } | null;
}

/**
 * The run's name, status, clocks, life and resets, its shared goal (Task 8.0i: whether this life has reached it), cost, the
 * owner's Message and Inbox, and its Pause and Stop controls.
 */
export function TopBar({ live, busy, resetEveryHours = null, free = false, owner, onTogglePause, onStop }: {
  live: LiveState; busy: boolean; resetEveryHours?: number | null;
  /** Every agent runs on this computer (Ollama, Demo): the cost reads free. */
  free?: boolean;
  owner?: OwnerButtons; onTogglePause: () => void; onStop: () => void;
}) {
  const ended = live.status === 'stopped' || live.status === 'finished';
  const lifeNote = lifeLine(live, resetEveryHours);
  const clock = parseClock(live.clockLabel);
  return (
    <header className="live-topbar" data-testid="live-topbar">
      <div className="live-topbar__main">
        <div className="live-topbar__id">
          <h2 className="page-title live-topbar__name" tabIndex={-1}>{live.name}</h2>
          <span data-testid="run-status"><StatusChip status={live.status} /></span>
        </div>
        <dl className="live-topbar__facts">
          <div className="fact">
            <dt>Island clock</dt>
            <dd data-testid="clock-label">{live.clockLabel}</dd>
            {clock && <dd className="fact__strip" aria-hidden="true"><DayStrip hour={clock.hour} className="day-strip--fit" /></dd>}
          </div>
          <div className="fact">
            <dt>Running for</dt>
            <dd>{runningFor(live.realSeconds)}</dd>
          </div>
          {lifeNote && (
            <div className="fact">
              <dt>Resets</dt>
              <dd data-testid="life">{lifeNote}</dd>
              {resetEveryHours !== null && (
                <dd className="fact__sub" data-testid="next-reset">{live.nextReset ? `Next at ${live.nextReset}` : 'No more resets this run'}</dd>
              )}
            </div>
          )}
          {live.goal && (
            <div className="fact fact--goal">
              <dt>Goal</dt>
              <dd data-testid="live-goal">{liveGoalText(live.goal)}</dd>
              <GoalWords text={live.goal.text} />
            </div>
          )}
          <div className="fact">
            <dt>Cost so far</dt>
            <dd data-testid="cost">{costLine(live, free)}</dd>
            <dd className="fact__sub">{live.spendingLimitUsd === null ? 'No spending limit' : `Limit ${formatUsd(live.spendingLimitUsd)}`}</dd>
          </div>
        </dl>
        <div className="live-topbar__buttons">
          {!ended && owner && (
            <>
              <button type="button" ref={owner.messageRef} className="btn" onClick={owner.onMessage}>Message</button>
              {owner.inbox && (
                <button type="button" ref={owner.inbox.ref} className="btn inbox-button" onClick={owner.inbox.onOpen}>
                  Inbox
                  {owner.inbox.unanswered > 0 && (
                    <>
                      <span className="inbox-button__badge" data-testid="inbox-badge" aria-hidden="true">{owner.inbox.unanswered}</span>
                      <span className="sr-only">, {owner.inbox.unanswered} unanswered</span>
                    </>
                  )}
                </button>
              )}
              <span className="live-topbar__sep" aria-hidden="true" />
            </>
          )}
          {!ended && (
            <>
              {/* While paused, Resume is the way on, so it is the primary (audit P14); Pause stays secondary while running. */}
              <button type="button" className={`btn${live.status === 'paused' ? ' btn--primary' : ''}`} disabled={busy} onClick={onTogglePause}>
                {live.status === 'paused' ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={onStop}>Stop</button>
            </>
          )}
        </div>
      </div>
      <p className="live-topbar__waiting" role="status">
        {waitingLine(live)}
      </p>
    </header>
  );
}
