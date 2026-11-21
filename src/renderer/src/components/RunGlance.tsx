import type { AgentReport } from '../../../shared/report';
import { PLOT_W, formatSpan, xOf } from '../timeline';
import { useId } from 'react';
import { ActivityLegend } from './ActivityTimeline';
import { CatHatch, catStyle } from './CatHatch';

const BAND_H = 12;

/**
 * "The run at a glance" (audit P1-9): right under the report's figures, each agent's day as one thin band over the same
 * island time, so the first screen shows what happened before the numbers explain it. Each row is a button to that
 * agent's tab under The agents; the bands are pictures (hidden from screen readers: the tab reads them, with a table), so
 * the section adds one Tab stop per agent and no more. One time axis under the last row, one legend of what they did.
 */
export function RunGlance({ agents, total, onOpen }: {
  agents: Pick<AgentReport, 'agentId' | 'name' | 'color' | 'activity'>[]; total: number; onOpen: (index: number) => void;
}) {
  const hatch = `hatch-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const spans = agents.flatMap((a) => a.activity);
  if (spans.length === 0 || total <= 0) return <p className="chart-note">Nothing recorded yet.</p>;
  return (
    <div className="glance">
      <ul className="glance__rows">
        {agents.map((a, i) => (
          <li key={a.agentId}>
            <button type="button" className="glance__row" aria-label={`${a.name}: open its tab under The agents`} onClick={() => onOpen(i)}>
              <span className="glance__who">
                <span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />
                <span className="glance__name">{a.name}</span>
              </span>
              <svg className="glance__band" viewBox={`0 0 ${PLOT_W} ${BAND_H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <rect x={0} y={0} width={PLOT_W} height={BAND_H} className="chart__bg" />
                {a.activity.map((s, k) => {
                  const x0 = xOf(s.t0, total), x1 = xOf(s.t1, total);
                  return <rect key={k} x={x0} y={0} width={Math.max(0.5, x1 - x0)} height={BAND_H} className={`chart__cat chart__cat--${s.category}`} style={catStyle(s.category, `${hatch}-${i}`)} />;
                })}
                <CatHatch id={`${hatch}-${i}`} />
              </svg>
            </button>
          </li>
        ))}
      </ul>
      <div className="glance__axis" aria-hidden="true">
        <span>0</span>
        <span>{formatSpan(total / 2)}</span>
        <span>{formatSpan(total)}</span>
      </div>
      <ActivityLegend spans={spans} label="Colours of the run at a glance" />
    </div>
  );
}
