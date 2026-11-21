import type { DailyEventKind } from '../../../shared/config';
import { Icon } from './icons';

/** What each badge says: the event, and what it does to the agents, short. */
const BADGES: Record<DailyEventKind | 'zombies', { title: string; text: string | null }> = {
  storm: { title: 'Storm', text: 'fires go out, agents see 10 m' },
  fog: { title: 'Fog', text: 'agents see 6 m' },
  heatwave: { title: 'Heatwave', text: 'thirst comes twice as fast' },
  fish_run: { title: 'Fish run', text: 'easy fishing at the pier' },
  shooting_stars: { title: 'Shooting stars', text: null },
  crate: { title: 'A crate washed ashore', text: null },
  zombies: { title: 'Zombies are out', text: null },
};

/**
 * What is happening on the island right now, over the top-left of the 3D view: today's events and the night's
 * zombies. The sky shows them too, but too faintly to read from the default camera. Read out when one starts.
 */
export function EventBadges({ events, zombies }: { events: DailyEventKind[]; zombies: boolean }) {
  const kinds: (DailyEventKind | 'zombies')[] = [...new Set(events), ...(zombies ? ['zombies' as const] : [])];
  return (
    <div className="world-badges" role="status" aria-label="On the island now" data-testid="event-badges">
      {kinds.length > 0 && (
        <ul className="world-badges__list">
          {kinds.map((k) => (
            <li key={k} className="world-badge" data-kind={k}>
              <Icon name={k} size={16} className="world-badge__icon" />
              <span className="world-badge__title">{BADGES[k].title}</span>
              {BADGES[k].text && <span className="world-badge__text">{BADGES[k].text}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
