import type { CSSProperties } from 'react';
import type { ActivityCategory } from '../../../shared/events';

/**
 * Exploring is drawn hatched (launch UX pass, audit U-I8): its blue sat beside the blue agent's own, so a band that was all
 * exploring read as "Blue's". The stripes keep the validated hue and add a cue that isn't colour, so the category also reads
 * for colour-blind eyes. One pattern per chart, named by the chart's own id so ids never repeat on a page.
 */
export function CatHatch({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width={6} height={6} className="chart__hatch-ground" />
        <rect width={3} height={6} className="chart__hatch-ink" />
      </pattern>
    </defs>
  );
}

/** A category's fill when it isn't its class's plain colour: exploring's stripes. */
export const catStyle = (category: ActivityCategory, hatchId: string): CSSProperties | undefined =>
  (category === 'exploring' ? { fill: `url(#${hatchId})` } : undefined);
