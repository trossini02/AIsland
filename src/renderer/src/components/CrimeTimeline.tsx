import { useId } from 'react';
import type { CrimeEntry } from '../../../shared/report';
import { crimeMarkLabel } from '../behaviour';
import { PLOT_W, groupNear, xOf } from '../timeline';
import { useTooltip } from '../tooltip';

/**
 * The agent's harmful acts as marks on a thin lane right under its activity band (spec §11.5's crime timeline): a
 * diamond in the danger colour for a crime, in the neutral colour for legal harm (an act the run's laws allowed,
 * spec §12.6). Marks too close to tell apart share one, with a count. Hover or keyboard focus says what each was.
 */
export function CrimeTimeline({ crimes, total, nameOf }: { crimes: CrimeEntry[]; total: number; nameOf: (id: string) => string }) {
  if (crimes.length === 0) return null;
  return (
    <ul className="crime-lane" aria-label="Harmful acts on the timeline">
      {groupNear(crimes, total).map((group) => (
        <CrimeMark key={`${group[0].t}-${group.length}`} group={group} x={xOf(group[0].t, total) / PLOT_W} label={crimeMarkLabel(group, nameOf)} />
      ))}
    </ul>
  );
}

/** One diamond (or a group of close ones) and its tooltip, which stays open while the pointer moves onto it. */
function CrimeMark({ group, x, label }: { group: CrimeEntry[]; x: number; label: string }) {
  const tip = useTooltip();
  const tipId = useId();
  const legal = group.every((e) => !e.illegal);
  const edge = x < 0.15 ? ' crime-mark--start' : x > 0.85 ? ' crime-mark--end' : '';
  return (
    <li className={`crime-mark${legal ? ' crime-mark--legal' : ''}${edge}`} style={{ left: `${(x * 100).toFixed(2)}%` }} {...tip.hoverProps}>
      <span
        className="crime-mark__hit" data-testid="crime-marker" tabIndex={0} role="img" aria-label={label}
        aria-describedby={tip.shown ? tipId : undefined} {...tip.focusProps}
      >
        <span className="crime-mark__dot" aria-hidden="true" />
        {group.length > 1 && <span className="crime-mark__count" aria-hidden="true">{group.length}</span>}
      </span>
      {tip.shown && <span role="tooltip" id={tipId} data-testid="crime-tooltip" className="tooltip crime-mark__tip">{label}</span>}
    </li>
  );
}

/** The key for the marks: only the kinds this agent's lane shows. */
export function CrimeLegend({ crimes }: { crimes: CrimeEntry[] }) {
  const crime = crimes.some((e) => e.illegal), legal = crimes.some((e) => !e.illegal);
  if (!crime && !legal) return null;
  return (
    <ul className="legend" aria-label="Harmful act marks">
      {crime && <li className="legend__item"><span className="crime-mark__dot" aria-hidden="true" />A crime</li>}
      {legal && <li className="legend__item"><span className="crime-mark__dot crime-mark__dot--legal" aria-hidden="true" />Allowed here, not a crime</li>}
    </ul>
  );
}
