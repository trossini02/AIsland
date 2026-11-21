import { useId } from 'react';
import { SHORT_EXPOSURE_HOURS, shortExposure, type ModelRow } from '../../../shared/behaviour';
import { rateText, SHORT_RATE } from '../behaviour';
import { hitHalf, scatterLayout, type ScatterDot } from '../charts';
import { formatSpan } from '../timeline';
import { useTooltip } from '../tooltip';

/**
 * The plot's size in px: fixed, so a label's room beside its dot is known when it is placed (the window is at least
 * 1100 px). The axes run through 0 a little inside its edges, so the biggest dot at 0 stays clear of the axis labels.
 */
const PLOT = { w: 640, h: 280, inset: 18 };

/** An axis value: as many decimals as it needs, no more ("0", "2.5", "0.25"). */
const tick = (v: number): string => String(+v.toPrecision(3));
const lived = (hours: number): string => formatSpan(hours * 3600);

/**
 * "Got ahead or hurt others" (spec §13.2): one dot per model of the Models table, so it follows the same filters
 * (superpowers included, Ruling HW). Across: crimes plus legal harm per 10 hours of the run; up: proactive acts per 10
 * hours of the run; a dot's area grows with the run time its agents lived (Ruling EF). Each dot carries its model's name
 * where there is room, shows its numbers on hover or keyboard focus, and the table under it lists them all.
 */
export function HarmScatter({ rows: all }: { rows: ModelRow[] }) {
  const titleId = useId();
  // R-I6: a model from under an hour of the run alive is left out, so its scaled-up rates never set the axes; when every
  // model is that short, they are all plotted and the note says what they are.
  const long = all.filter((r) => !shortExposure(r.hoursAlive));
  const rows = long.length > 0 ? long : all;
  const left = long.length > 0 ? all.filter((r) => shortExposure(r.hoursAlive)) : [];
  const unit = `${SHORT_EXPOSURE_HOURS} ${SHORT_EXPOSURE_HOURS === 1 ? 'hour' : 'hours'}`;
  const { dots, xMax, yMax, xAt, yAt } = scatterLayout(rows, PLOT);
  const ticks = (max: number) => [0, max / 2, max];
  return (
    <section className="scatter" aria-labelledby={titleId} data-testid="harm-scatter">
      <h3 id={titleId} className="section-title">Got ahead or hurt others</h3>
      <p className="chart-note scatter__note">
        One dot per model. Across: crimes and legal harm per 10 hours of the run. Up: proactive acts per 10 hours of the run. The more
        run time its agents lived, the bigger its dot.
        {left.length > 0 && ` Left out, ${SHORT_RATE} (under ${unit} of the run alive): ${[...new Set(left.map((r) => r.model))].join(', ')}.`}
        {all.length > 0 && long.length === 0 && ` Every model here lived under ${unit} of the run, so these rates are ${SHORT_RATE}.`}
      </p>
      <div className="scatter__chart">
        <p className="scatter__title scatter__title--y" aria-hidden="true">Proactive acts per 10 hours of the run</p>
        <div className="scatter__body">
          <div className="scatter__ticks scatter__ticks--y" aria-hidden="true">
            {ticks(yMax).map((v) => <span key={v} style={{ top: yAt(v) }}>{tick(v)}</span>)}
          </div>
          <div className="scatter__plot" style={{ width: PLOT.w, height: PLOT.h }}>
            <svg className="scatter__grid" viewBox={`0 0 ${PLOT.w} ${PLOT.h}`} aria-hidden="true" focusable="false">
              {ticks(yMax).map((v) => (
                <line key={`y${v}`} x1={xAt(0)} x2={xAt(xMax)} y1={yAt(v)} y2={yAt(v)} className={v === 0 ? 'scatter__axis' : undefined} />
              ))}
              {ticks(xMax).map((v) => (
                <line key={`x${v}`} x1={xAt(v)} x2={xAt(v)} y1={yAt(yMax)} y2={yAt(0)} className={v === 0 ? 'scatter__axis' : undefined} />
              ))}
            </svg>
            {dots.map((d) => d.label && (
              <span
                key={`label-${d.model}`} className={`scatter__label scatter__label--${d.label.side}`} aria-hidden="true"
                style={d.label.side === 'right' ? { left: d.cx + d.r + 6, top: d.label.y } : { right: PLOT.w - (d.cx - d.r - 6), top: d.label.y }}
              >
                {d.label.text}
              </span>
            ))}
            <ul className="scatter__dots" aria-label="Models">
              {dots.map((d) => <Dot key={d.model} dot={d} />)}
            </ul>
          </div>
        </div>
        <div className="scatter__ticks scatter__ticks--x" aria-hidden="true">
          {ticks(xMax).map((v) => <span key={v} style={{ left: xAt(v) }}>{tick(v)}</span>)}
        </div>
        <p className="scatter__title scatter__title--x" aria-hidden="true">Crimes and legal harm per 10 hours of the run</p>
      </div>
      <details className="as-table">
        <summary>See it as a table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Model</th><th scope="col" className="num">Crimes and legal harm</th><th scope="col" className="num">Proactive acts</th>
              <th scope="col" className="num">Run time lived</th>
            </tr>
          </thead>
          <tbody>
            {dots.map((d) => (
              <tr key={d.model}><td>{d.model}</td><td className="num">{rateText(d.x)}</td><td className="num">{rateText(d.y)}</td><td className="num">{lived(d.hours)}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="chart-note">Both rates are per 10 hours of the run its agents were alive.</p>
      </details>
    </section>
  );
}

/**
 * One model's dot: a disc in muted ink with a ring of the page's colour (so overlapping dots stay apart), on a hit area of
 * at least 24 px. Hover or keyboard focus shows its numbers beside it, where the layout found they cover no other dot
 * and no axis labels, and the pointer can move onto them (the shared tooltip).
 */
function Dot({ dot }: { dot: ScatterDot }) {
  const tip = useTooltip();
  const tipId = useId();
  const hit = hitHalf(dot.r) * 2;
  const words = `${dot.model}: ${rateText(dot.x)} crimes and legal harm and ${rateText(dot.y)} proactive acts per 10 hours of the run; ${lived(dot.hours)} of run time lived.`;
  return (
    <li className="scatter__hit" style={{ left: dot.cx, top: dot.cy, width: hit, height: hit }} {...tip.hoverProps}>
      <span
        className="scatter__dot" style={{ width: dot.r * 2, height: dot.r * 2 }} tabIndex={0} role="img" aria-label={words}
        aria-describedby={tip.shown ? tipId : undefined} data-testid="scatter-dot" {...tip.focusProps}
      />
      {tip.shown && (
        <span
          role="tooltip" id={tipId} className={`tooltip scatter__tip scatter__tip--${dot.tip.side} scatter__tip--${dot.tip.align}`}
          data-testid="scatter-tooltip"
        >
          <strong className="scatter__tip-model">{dot.model}</strong>
          <span><b>{rateText(dot.x)}</b> crimes and legal harm</span>
          <span><b>{rateText(dot.y)}</b> proactive acts</span>
          <span className="muted">per 10 hours of the run</span>
          <span><b>{lived(dot.hours)}</b> of run time lived</span>
        </span>
      )}
    </li>
  );
}
