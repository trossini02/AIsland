import type { DailyEventKind } from '../../../shared/config';
import type { DroppableKind } from '../../../shared/items';

export type IconName = DroppableKind | DailyEventKind | 'zombies' | 'drop' | 'officer' | 'jail' | 'lock' | 'message' | 'prayer' | 'power' | 'reset';

/**
 * Small original line icons: a 20 x 20 grid, one 1.5 stroke weight, round ends, in the current text colour.
 * Dots (eyes, the question mark's point) are filled. Decorative: the words beside them say what they are.
 */
const PATHS: Record<IconName, { d: string; dots?: [number, number][] }> = {
  running_shoes: { d: 'M2.75 15.25V8.5L6 7.25l2.25 2.75h3.25l4.6 1.65c.75.27 1.15.9 1.15 1.6v1.5zM2.75 13h14.5M7.25 8.6l.9-.8M9.6 10l.9-.8' },
  pickaxe: { d: 'M5 16.25l8.25-8.25M8.5 3.5c3.6.35 6.6 2.9 8 7.25M10.5 5.25l3.75 3.75' },
  fishing_rod: { d: 'M3 17L15.25 3.5v9M15.25 12.5v1.25a1.6 1.6 0 01-3.2 0' , dots: [[5.25, 14.6]] },
  seed: { d: 'M10 3.25c3.5 3.5 4.25 7 4.25 9.25a4.25 4.25 0 01-8.5 0c0-2.25.75-5.75 4.25-9.25zM10 8.5v6.25' },
  ball: { d: 'M10 3.25a6.75 6.75 0 110 13.5 6.75 6.75 0 010-13.5zM3.6 8.4c4.1 2.4 8.7 2.4 12.8 0M8.3 3.5c-1.6 4-1.6 9 0 13' },
  mystery_box: { d: 'M3.75 8h12.5v8.75H3.75zM2.75 5.25h14.5V8H2.75zM8.4 10.6a1.65 1.65 0 112.4 1.45c-.5.3-.8.65-.8 1.2', dots: [[10, 15.1]] },
  berries: { d: 'M7 9.75a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM12.75 10.25a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM9.9 5.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM9.9 5.5c.3-1.4 1.4-2.25 3-2.25' },
  fish: { d: 'M2.75 10c3-4.5 8.5-4.5 11.25 0-2.75 4.5-8.25 4.5-11.25 0zM14 10l3.25-3.25v6.5z', dots: [[6.5, 9.4]] },
  stick: { d: 'M3.5 16l13-11.5M9.75 10.5l2.75 2.5M12.5 8l-.75-3' },
  block: { d: 'M10 2.75l6.5 3.5v7.5L10 17.25l-6.5-3.5v-7.5zM3.5 6.25L10 9.75l6.5-3.5M10 9.75v7.5' },
  /** Task 3.10: a walkie-talkie, its aerial up, a speaker grille and a button. */
  walkie_talkie: { d: 'M6.25 7.25h7.5v10h-7.5zM11.75 7.25V2.75M8.25 10h3.5M8.25 12.25h3.5', dots: [[10, 14.9]] },
  storm: { d: 'M6.25 12.25a3.25 3.25 0 01.35-6.48 4.25 4.25 0 018.15 1.4 2.6 2.6 0 01-.5 5.08zM7.25 14.75l-1 2M10.5 14.75l-1 2M13.75 14.75l-1 2' },
  crate: { d: 'M3.25 5.5h13.5v11H3.25zM3.25 9.25h13.5M3.25 12.75h13.5M6.5 5.5v11M13.5 5.5v11' },
  heatwave: { d: 'M10 6.5a3.5 3.5 0 110 7 3.5 3.5 0 010-7zM10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7l1.25 1.25M14.05 14.05l1.25 1.25M4.7 15.3l1.25-1.25M14.05 5.95l1.25-1.25' },
  fog: { d: 'M3 6.5h10.5M6.5 10h10.5M3 13.5h10.5M8 17h6' },
  fish_run: { d: 'M3.5 8.5c2.6-3.75 7.25-3.75 9.6 0-2.35 3.75-7 3.75-9.6 0zM13.1 8.5l2.9-2.75v5.5zM2.5 15.5c1.25-1 2.5-1 3.75 0s2.5 1 3.75 0 2.5-1 3.75 0 2.5 1 3.75 0', dots: [[6.6, 8]] },
  shooting_stars: { d: 'M13.75 2.75l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1zM10 10L3 17M7.75 7.5L4.25 11M12.5 12.25L9.5 15.25' },
  zombies: { d: 'M5.5 3.75h9a1 1 0 011 1v8a1 1 0 01-1 1h-9a1 1 0 01-1-1v-8a1 1 0 011-1zM8 11.25h3.5M4 18c.4-1.8 2.75-3 6-3s5.6 1.2 6 3', dots: [[8, 8], [12.25, 7.5]] },
  drop: { d: 'M10 3v9.5M6.25 9l3.75 3.75L13.75 9M4 16.75h12' },
  officer: { d: 'M10 2.75l5.75 2.25v4.25c0 3.75-2.4 6.5-5.75 7.75-3.35-1.25-5.75-4-5.75-7.75V5zM10 7l.9 1.85 2 .3-1.45 1.4.35 2-1.8-.95-1.8.95.35-2-1.45-1.4 2-.3z' },
  jail: { d: 'M3.5 3.75h13M3.5 16.25h13M6.25 3.75v12.5M10 3.75v12.5M13.75 3.75v12.5' },
  // Stage 7 (Task 7.9): a locked tool, the owner's message, a prayer rising to the sky, and a superpower.
  lock: { d: 'M4.75 9.25h10.5v7.5H4.75zM7 9.25V6.5a3 3 0 016 0v2.75', dots: [[10, 13]] },
  message: { d: 'M3.25 4.25h13.5v9H9l-3.75 3v-3h-2z' },
  prayer: { d: 'M10 17V8.5M6.75 15.5v-4.75M13.25 15.5v-4.75M6.75 6.25L10 3l3.25 3.25' },
  power: { d: 'M11.25 2.75L4.75 11h4.75l-1 6.25L15.25 9H10.5z' },
  /** Reset view (Task 8.1): a turn back round to where it started. */
  reset: { d: 'M4.75 10a5.25 5.25 0 101.55-3.72M6.3 3.5v2.78h2.78' },
};

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  const p = PATHS[name];
  return (
    <svg className={className ? `icon ${className}` : 'icon'} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={p.d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      {p.dots?.map(([x, y]) => <circle key={`${x},${y}`} cx={x} cy={y} r="1" fill="currentColor" />)}
    </svg>
  );
}
