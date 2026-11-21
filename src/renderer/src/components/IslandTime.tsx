import { parseClock } from '../format';

/**
 * Where an island is in its day, set like a line of a tide table: the day numeral, the time,
 * and a 24-hour strip (night, dawn, day, dusk) with a mark at the exact minute.
 */
export function IslandTime({ label }: { label: string | undefined }) {
  const clock = parseClock(label);
  if (!clock) return <span className="island-time island-time--unknown">Not known</span>;
  return (
    <span className="island-time">
      <span className="island-time__day">
        Day{' '}<span className="island-time__num">{clock.day}</span>
      </span>
      <span className="island-time__clock">{clock.time}</span>
      <DayStrip hour={clock.hour} />
    </span>
  );
}

/**
 * The island day drawn to scale (night, dawn, day, dusk) with a mark at the exact minute: the tide table's signature, on
 * the run list and under the live screen's island clock (Task 8.3). Decorative: the words beside it say the time.
 */
export function DayStrip({ hour, className }: { hour: number; className?: string }) {
  return (
    <span className={`day-strip${className ? ` ${className}` : ''}`} aria-hidden="true">
      <span className="day-strip__mark" style={{ left: `${(hour / 24) * 100}%` }} />
    </span>
  );
}
