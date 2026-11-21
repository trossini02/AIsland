import { useEffect, useRef, useState } from 'react';
import type { Estimate, RunLine } from '../../../agents/pricing';
import { agentLabel, type RunConfig } from '../../../shared/config';
import { api, errorText } from '../api';
import { formatUsd } from '../format';

const DEBOUNCE_MS = 300;
/** A free part's word (audit P2-2): the figure says once why ("Every model runs on this computer."). */
const FREE = 'free';

const range = (low: number | null, high: number | null): string =>
  low === null || high === null ? '' : ` (likely ${formatUsd(low)}–${formatUsd(high)})`;

/**
 * The inputs that change the price; typing a prompt, a name or one of the owner's questions doesn't ask again. Smarter
 * agents (Task 8.0h) change it too, and so do the day length, the vitals and the tools switched off: an agent that can
 * sleep has one end-of-day call per island day (Task 2.6).
 */
function priceKey(c: RunConfig): string {
  return JSON.stringify([
    c.agents.map((a) => [a.id, a.provider, a.model]), c.lengthHours, c.paceSeconds, c.thinking, c.interview?.atEnd === true,
    c.world.smarter, c.dayLengthMinutes, c.world.vitals, c.world.toolsOff,
  ]);
}

/** Each figure summed, unknown when any is; a part that is not in the run (undefined or null line) adds nothing. */
const total = (...vs: (number | null | undefined)[]): number | null => (vs.some((v) => v === null) ? null : vs.reduce<number>((a, v) => a + (v ?? 0), 0));

/**
 * A line that grows with the run, as the decisions do: Smarter agents' "Remembering" (Task 8.0h) or "End of the day" (Task
 * 2.6). In the total for a run with an end, per hour for one until stopped.
 */
function partLine(name: string, line: RunLine, untilStopped: boolean, allFree: boolean, unknown: string): string {
  if (allFree) return `${name}: ${FREE}`;
  const v = untilStopped ? line.perHourUsd : line.mid;
  if (v === null) return `${name}: ${unknown}`;
  return `${name}: about ${formatUsd(v)}${untilStopped ? ' per hour, in the total' : ', in the total'}`;
}

/** The memory check's own line (Task 8.0f): a one-off at the end, in the total for a run with an end and on top of a run until stopped. */
function interviewLine(est: Estimate, allFree: boolean, unknown: string): string {
  const mid = est.interview?.mid ?? null;
  if (allFree) return `Interview at the end: ${FREE}`;
  if (mid === null) return `Interview at the end: ${unknown}`;
  return `Interview at the end: about ${formatUsd(mid)}${est.untilStopped ? ', on top' : ', in the total'}`;
}

/**
 * What the run will cost, worked out by the main process (it knows the live prices). `onEstimate` hears each new estimate,
 * and null while one for a changed setup is on its way (New run names the models whose price is unknown, final review C1).
 */
export function EstimatePanel({ config, onEstimate }: { config: RunConfig; onEstimate?: (est: Estimate | null) => void }) {
  const [est, setEst] = useState<Estimate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(config);
  latest.current = config;
  const heard = useRef(onEstimate);
  heard.current = onEstimate;
  const key = priceKey(config);

  useEffect(() => {
    let alive = true;
    heard.current?.(null);
    const t = setTimeout(() => {
      api.estimate(latest.current)
        .then((e) => { if (alive) { setEst(e); setError(null); heard.current?.(e); } })
        .catch((e: unknown) => { if (alive) setError(errorText(e)); });
    }, DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(t); };
  }, [key]);

  const nameOf = (id: string): string => config.agents.find((a) => a.id === id)?.name ?? id;

  return (
    <section className="estimate" aria-labelledby="estimate-title" data-testid="estimate" aria-live="polite">
      <h3 className="estimate__title" id="estimate-title">What it will cost</h3>
      {error && <p className="note note--error" role="alert">Couldn&apos;t work out the cost. {error}</p>}
      {est === null && !error && <p className="muted">Working it out…</p>}
      {est && <EstimateBody est={est} nameOf={nameOf} config={config} />}
    </section>
  );
}

/** The estimate in words, for the setup `config` it was worked out for. */
/** What to do before there is any figure (audit P16: once, not on every line of the panel). */
export const PICK_FIRST = 'Pick a model for each agent to see the cost, interview and memory extras.';

export function EstimateBody({ est, nameOf, config }: { est: Estimate; nameOf: (id: string) => string; config: RunConfig }) {
  const allFree = est.agents.length > 0 && est.agents.every((a) => a.free);
  // Bug check 2026-11-14 M4: an agent with no model yet isn't "price unknown"; the panel asks for its model.
  const unpicked = new Set(config.agents.filter((a) => a.model.trim() === '').map((a) => a.id));
  const unknown = est.unknownPrices.filter((id) => !unpicked.has(id)).map((id) => { const a = config.agents.find((x) => x.id === id); return a ? agentLabel(a) : nameOf(id); });
  const pickFirst = est.unknownPrices.some((id) => unpicked.has(id));
  /** A figure nobody can work out yet: a model to pick first, or a price unknown. */
  const notKnown = pickFirst ? 'pick a model first' : 'price unknown';
  const decisions = est.agents.find((a) => a.decisions !== null)?.decisions ?? null;
  /** Each agent as its card names it, "The blue agent" while its name box is empty (audit P2-2), with its colour. */
  const agentOf = (id: string) => config.agents.find((a) => a.id === id);
  const labelOf = (id: string): string => { const a = agentOf(id); return a ? agentLabel(a) : nameOf(id); };

  const iv = est.interview;
  const { remember, endOfDay } = est;
  // The decisions, the interview at the end (Task 8.0f), Smarter agents' remembering (Task 8.0h) and the end-of-day calls (Task 2.6).
  const mid = total(est.mid, iv?.mid, remember?.mid, endOfDay?.mid);
  const perHour = total(est.perHourUsd, remember?.perHourUsd, endOfDay?.perHourUsd);
  let sum: string;
  /** Under the figure: why it is free, or what to do before there is one (audit P2-1, P2-2). */
  let sumHelp: string | null = null;
  if (allFree) { sum = 'Free'; sumHelp = 'Every model runs on this computer.'; }
  else if (est.untilStopped && perHour !== null) sum = `about ${formatUsd(perHour)} per hour`;
  else if (mid !== null) {
    sum = `about ${formatUsd(mid)}${range(total(est.low, iv?.low, remember?.low, endOfDay?.low), total(est.high, iv?.high, remember?.high, endOfDay?.high))}`;
  } else if (pickFirst) { sum = '—'; sumHelp = PICK_FIRST; }
  else sum = 'price unknown';
  // Nothing can be worked out yet (audit P16): the one line under the dash says it, not each part's line again.
  const nothingYet = sum === '—';

  return (
    <>
      <p className="estimate__total">{sum}</p>
      {sumHelp && <p className="help estimate__total-help">{sumHelp}</p>}
      {unknown.length > 0 && <p className="estimate__flag">price unknown for {unknown.join(', ')}</p>}
      {est.untilStopped && !allFree && (
        <p className="help">This run has no end, so the cost depends on how long you leave it running.</p>
      )}
      <p className="estimate__line">
        {decisions === null ? 'Decisions: as many as you let it make' : `About ${Math.round(decisions).toLocaleString()} decisions per agent`}
      </p>
      {iv && !nothingYet && <p className="estimate__line" data-testid="estimate-interview">{interviewLine(est, allFree, notKnown)}</p>}
      {remember && !nothingYet && <p className="estimate__line" data-testid="estimate-remember">{partLine('Remembering', remember, est.untilStopped, allFree, notKnown)}</p>}
      {endOfDay && !nothingYet && <p className="estimate__line" data-testid="estimate-endofday">{partLine('End of the day', endOfDay, est.untilStopped, allFree, notKnown)}</p>}
      {(est.agents.length > 1 || unknown.length > 0) && (
        <ul className="estimate__agents">
          {est.agents.map((a) => (
            <li key={a.agentId}>
              <span>
                {agentOf(a.agentId) && <span className={`agent-dot agent-dot--${agentOf(a.agentId)!.color}`} aria-hidden="true" />} {labelOf(a.agentId)}
              </span>
              <span className="num">
                {a.free ? FREE
                  : !a.known ? (unpicked.has(a.agentId) ? 'pick a model' : 'price unknown')
                    : est.untilStopped ? `about ${formatUsd(total(a.perHourUsd, a.remember?.perHourUsd, a.endOfDay?.perHourUsd) ?? 0)} per hour`
                      : `about ${formatUsd(total(a.mid, a.interviewUsd, a.remember?.usd, a.endOfDay?.usd) ?? 0)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {perHour !== null && !est.untilStopped && !allFree && (
        <p className="estimate__line">About {formatUsd(perHour)} per hour of the run</p>
      )}
    </>
  );
}
