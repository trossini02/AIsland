import { useId } from 'react';
import type { PairReport } from '../../../shared/report';
import { relationshipLine, relationshipStatus } from '../owner';
import { formatSpan } from '../timeline';
import { useTooltip } from '../tooltip';

/**
 * A pair's relationship in the "Between agents" table (Task 7.9): where the two stood when the run ended, and, on hover or
 * keyboard focus, every relationship act between them in time order ("2 min in: Blue asked Red out"). The shared tooltip
 * behaviour: the pointer can move onto it, and Escape closes it. A pair with no acts shows a quiet "None".
 */
export function RelationshipTimeline({ pair, nameOf }: { pair: PairReport; nameOf: (id: string) => string }) {
  const tip = useTooltip();
  const tipId = useId();
  const status = relationshipStatus(pair.status);
  if (pair.relationship.length === 0) return <span className="rel rel--none">{status}</span>;
  return (
    <span className="rel" {...tip.hoverProps}>
      <span
        className="rel__status" tabIndex={0} data-testid="relationship-status"
        aria-describedby={tip.shown ? tipId : undefined} {...tip.focusProps}
      >
        {status}
      </span>
      {tip.shown && (
        <span role="tooltip" id={tipId} className="tooltip rel__tip" data-testid="relationship-timeline">
          <span className="rel__tip-head">{nameOf(pair.a)} and {nameOf(pair.b)}</span>
          <ol className="rel__acts">
            {pair.relationship.map((act, i) => (
              <li key={i}><span className="rel__at">{formatSpan(act.t)} in</span> {relationshipLine(act, pair, nameOf)}</li>
            ))}
          </ol>
        </span>
      )}
    </span>
  );
}
