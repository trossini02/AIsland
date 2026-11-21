import { useId, useMemo, useState } from 'react';
import type { AgentId } from '../../../shared/config';
import type { AgentReport } from '../../../shared/report';
import type { CoinPoint, TrendPoint } from '../../../run/trends';
import { coinSeries, niceMax, panelTicks, seriesMax, stepPath, tableTimes, trendSeries, valueAt, valueTicks, type SeriesPoint } from '../charts';
import { PLOT_W, formatSpan, tickLabel, xOf } from '../timeline';
import { cursorHandlers } from './ActivityTimeline';

/** A panel's plot height, in px and in SVG units alike (it stretches only across), and the room kept clear above and below. */
const PLOT_H = 120;
const PAD = 3;

type PanelKey = 'crime' | 'harm' | 'positive' | 'proactive' | 'coins';
interface Panel { key: PanelKey; title: string; series: Map<AgentId, SeriesPoint[]> }

type Agent = Pick<AgentReport, 'agentId' | 'name' | 'color'>;

/**
 * The report's Over time section (spec §13.2, Ruling EF): small multiples, one per category (crimes, legal harm when an
 * allowed act was done, positive and proactive acts, and coins with Money on), each with one stepped line per agent in its
 * colour, over the hours of the run. One cursor runs through every panel: hover or the arrow keys read a moment, and the
 * panel under it lists every agent's value there. The key's agents are toggles that pick one agent's lines out, so the
 * colours are never the only way to tell agents apart; "See it as a table" lists the same values.
 */
export function TrendsChart({ trends, coins, agents, total }: { trends: TrendPoint[]; coins: CoinPoint[] | null; agents: Agent[]; total: number }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [active, setActive] = useState<PanelKey | null>(null);
  const [picked, setPicked] = useState<AgentId | null>(null);
  // Worked out once per report, not at every move of the cursor (a 48-hour run has many thousands of points).
  const panels = useMemo((): Panel[] => {
    const ids = agents.map((a) => a.agentId);
    return [
      { key: 'crime', title: 'Crimes', series: trendSeries(trends, ids, 'crime') },
      ...(trends.some((p) => p.harm > 0) ? [{ key: 'harm' as const, title: 'Legal harm', series: trendSeries(trends, ids, 'harm') }] : []),
      { key: 'positive', title: 'Positive acts', series: trendSeries(trends, ids, 'positive') },
      { key: 'proactive', title: 'Proactive acts', series: trendSeries(trends, ids, 'proactive') },
      ...(coins ? [{ key: 'coins' as const, title: 'Coins', series: coinSeries(coins, ids) }] : []),
    ];
  }, [trends, coins, agents]);
  // The picked agent's lines are drawn last, over the others.
  const drawn = picked ? [...agents.filter((a) => a.agentId !== picked), ...agents.filter((a) => a.agentId === picked)] : agents;

  return (
    <div className="trends" data-testid="trends">
      {agents.length > 1 && (
        <div className="trends__key" role="group" aria-label="Pick out an agent's lines">
          {agents.map((a) => (
            <button
              key={a.agentId} type="button" className="trend-key" aria-pressed={picked === a.agentId}
              onClick={() => setPicked((p) => (p === a.agentId ? null : a.agentId))}
            >
              <LineKey color={a.color} />{a.name}
            </button>
          ))}
          <span className="trends__key-note">Press a name to pick out its lines.</span>
        </div>
      )}
      <div className="trends__grid">
        {panels.map((p) => (
          <TrendPanel
            key={p.key} panel={p} agents={agents} drawn={drawn} picked={picked} total={total} cursor={cursor} shown={active === p.key}
            onCursor={(t) => { setCursor(t); setActive(t === null ? null : p.key); }}
          />
        ))}
      </div>
      <details className="as-table trends__tables">
        <summary>See it as a table</summary>
        <div className="trends__table-list">
          {panels.map((p) => (
            <table key={p.key}>
              <caption>{p.title}</caption>
              <thead><tr><th scope="col">At</th>{agents.map((a) => <th key={a.agentId} scope="col" className="num">{a.name}</th>)}</tr></thead>
              <tbody>
                {tableTimes(total).map((t) => (
                  <tr key={t}>
                    <td>{formatSpan(t)}</td>
                    {agents.map((a) => <td key={a.agentId} className="num">{valueAt(p.series.get(a.agentId) ?? [], t)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      </details>
    </div>
  );
}

/**
 * A short stroke of an agent's line colour: the key's mark mirrors the line it names. It sits on a patch of the field
 * colour, so it keeps 3:1 on a pressed key's tint as well (WCAG 1.4.11).
 */
function LineKey({ color }: { color: Agent['color'] }) {
  return (
    <svg className="line-key" width="20" height="10" viewBox="0 0 20 10" aria-hidden="true" focusable="false">
      <line x1="4" y1="5" x2="16" y2="5" className={`trend-line--${color}`} />
    </svg>
  );
}

function TrendPanel({ panel, agents, drawn, picked, total, cursor, shown, onCursor }: {
  panel: Panel; agents: Agent[]; drawn: Agent[]; picked: AgentId | null; total: number; cursor: number | null; shown: boolean;
  onCursor: (t: number | null) => void;
}) {
  const titleId = useId();
  const tipId = useId();
  // The panel's top and its lines, worked out once per panel, not at every move of the cursor.
  const max = useMemo(() => niceMax(seriesMax(panel.series.values())), [panel]);
  const y = (v: number) => PLOT_H - PAD - (v / max) * (PLOT_H - 2 * PAD);
  const paths = useMemo(
    () => new Map([...panel.series].map(([id, s]) => [id, stepPath(s, total, max, PLOT_W, PLOT_H, PAD)])),
    [panel, total, max],
  );
  const at = (a: Agent, t: number) => valueAt(panel.series.get(a.agentId) ?? [], t);
  const ends = agents.map((a) => `${a.name} ${at(a, total)}`).join(', ');
  return (
    <figure className="trend" data-testid={`trend-${panel.key}`} aria-labelledby={titleId}>
      <h4 id={titleId} className="trend__title">{panel.title}</h4>
      <div className="trend__body">
        <div className="trend__y" aria-hidden="true">
          {valueTicks(max).map((v) => <span key={v} className="trend__y-tick" style={{ top: `${((y(v) / PLOT_H) * 100).toFixed(2)}%` }}>{v}</span>)}
        </div>
        <div className="trend__plot">
          {shown && cursor !== null && (
            <div role="tooltip" id={tipId} className="tooltip trend__tip" data-testid="trend-tooltip"
              style={{ left: `clamp(100px, ${(xOf(cursor, total) / 10).toFixed(2)}%, calc(100% - 100px))` }}>
              <strong>{formatSpan(cursor)} in</strong>
              {agents.map((a) => (
                <span key={a.agentId} className="trend__tip-row"><LineKey color={a.color} /><b>{at(a, cursor)}</b> {a.name}</span>
              ))}
            </div>
          )}
          <svg
            className="trend__svg" viewBox={`0 0 ${PLOT_W} ${PLOT_H}`} preserveAspectRatio="none" role="img" tabIndex={0}
            aria-label={`${panel.title} over ${formatSpan(total)} of the run, one line per agent. At the end: ${ends}. Use left and right arrow keys to read it.`}
            aria-describedby={shown && cursor !== null ? tipId : undefined} {...cursorHandlers({ total, cursor, onCursor })}
          >
            {valueTicks(max).map((v) => <line key={v} x1={0} x2={PLOT_W} y1={y(v)} y2={y(v)} className={v === 0 ? 'trend__base' : 'trend__grid'} />)}
            {drawn.map((a) => (
              <path
                key={a.agentId} d={paths.get(a.agentId) ?? ''} data-testid="trend-line"
                className={`trend__line trend-line--${a.color}${picked && picked !== a.agentId ? ' is-dim' : ''}`}
              />
            ))}
            {cursor !== null && <line x1={xOf(cursor, total)} x2={xOf(cursor, total)} y1={0} y2={PLOT_H} className="chart__cursor trend__cursor" />}
          </svg>
          <div className="axis" aria-hidden="true">
            {panelTicks(total).map((t) => (
              <span key={t} className={`axis__tick${t / total > 0.9 ? ' axis__tick--end' : ''}`} style={{ left: `${(xOf(t, total) / 10).toFixed(2)}%` }}>{tickLabel(t)}</span>
            ))}
          </div>
        </div>
      </div>
    </figure>
  );
}
