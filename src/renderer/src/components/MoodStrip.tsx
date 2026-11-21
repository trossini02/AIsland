import type { MoodPoint } from '../../../shared/report';
import { swayText } from '../owner';
import { PLOT_W, formatSpan, moodAt, moodRuns, xOf } from '../timeline';
import { CHART_H, cursorHandlers, type CursorProps } from './ActivityTimeline';

export const MOOD_OFF_NOTE = "Mood wasn't asked in this run";

const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));

/** What the agent said about itself at a moment, in its own words. */
export function moodText(m: MoodPoint | null): string {
  return m ? `Feeling "${m.word}": ${signed(m.pleasant)} pleasant, strength ${m.strength}` : 'No mood given yet';
}

/**
 * The agent's own mood ratings over island time, directly under the activity band and on the same x-axis.
 * Colour comes only from the agent's `pleasant` rating. A decision taken while another agent's sway_mood was on it is
 * hatched over its span (Task 7.9): the mood is still its own, but it was nudged, and the tooltip says by whom.
 */
export function MoodStrip({ moods, askMood, name, id, nameOf, ...cursorProps }: CursorProps & {
  moods: MoodPoint[]; askMood: boolean; name: string; id: string; nameOf: (id: string) => string;
}) {
  if (!askMood) return <p className="chart-note" data-testid="mood-off">{MOOD_OFF_NOTE}</p>;
  const { total, cursor } = cursorProps;
  const at = cursor === null ? null : moodAt(moods, cursor);
  const hatch = `sway-hatch-${id}`;
  return (
    <div className="chart chart--mood" data-testid="mood-strip">
      {cursor !== null && (
        <div role="tooltip" id={`mood-tip-${id}`} data-testid="mood-tooltip" className="tooltip" style={{ left: `clamp(110px, ${(xOf(cursor, total) / 10).toFixed(2)}%, calc(100% - 110px))` }}>
          <strong>{formatSpan(cursor)} in</strong>
          {at ? (
            <>
              <span>Its word: &quot;{at.word}&quot;</span><span>Strength {at.strength} of 5</span><span>{signed(at.pleasant)} pleasant</span>
              {at.influenced && <span className="tooltip__sway" data-testid="sway-note">{swayText(at.influenced, nameOf)}</span>}
            </>
          ) : <span>No mood given yet</span>}
        </div>
      )}
      <svg
        data-testid="mood-svg" className="chart__svg chart__svg--mood" viewBox={`0 0 ${PLOT_W} ${CHART_H}`} preserveAspectRatio="none"
        role="img" aria-label={`${name}: its own mood ratings over ${formatSpan(total)}, from unpleasant to pleasant. Use left and right arrow keys to read it.`}
        tabIndex={0} aria-describedby={cursor !== null ? `mood-tip-${id}` : undefined} {...cursorHandlers(cursorProps)}
      >
        <defs>
          <pattern id={hatch} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect x={0} y={0} width={2} height={6} className="chart__hatch-line" />
          </pattern>
        </defs>
        <rect x={0} y={0} width={PLOT_W} height={CHART_H} className="chart__bg" />
        {moodRuns(moods, total).map((r, i) => (
          <rect key={i} x={r.x0} y={0} width={Math.max(0.5, r.x1 - r.x0)} height={CHART_H} style={{ fill: r.fill }} />
        ))}
        {moods.map((m, i) => {
          if (!m.influenced) return null;
          const x0 = xOf(m.t, total), x1 = xOf(moods[i + 1]?.t ?? total, total);
          return <rect key={`sway-${i}`} x={x0} y={0} width={Math.max(0.5, x1 - x0)} height={CHART_H} fill={`url(#${hatch})`} data-testid="sway-span" />;
        })}
        {cursor !== null && <line x1={xOf(cursor, total)} x2={xOf(cursor, total)} y1={0} y2={CHART_H} className="chart__cursor" />}
      </svg>
    </div>
  );
}

/** The key for the mood colours: the agent's own rating from unpleasant to pleasant, and the hatching when it was swayed. */
export function MoodScale({ swayed = false }: { swayed?: boolean }) {
  return (
    <div className="mood-scale" aria-hidden="true">
      <span>Mood, its own rating:</span><span>Unpleasant</span><span className="mood-scale__bar" /><span>Pleasant</span>
      {swayed && <><span className="mood-scale__hatch" /><span>Swayed by another agent&apos;s power</span></>}
    </div>
  );
}

