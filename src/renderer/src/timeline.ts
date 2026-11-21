import type { ActivityCategory } from '../../shared/events';
import type { ActivitySpan, MoodPoint } from '../../shared/report';
import { dropPhrase } from '../../shared/items';
import { formatSpan } from '../../shared/text';

/** Width of the shared plot in SVG units. Both charts use it, so equal island times line up exactly. */
export const PLOT_W = 1000;

/** Legend order. Adjacent entries are the pairs that must stay apart for colour-blind readers (see DESIGN.md). */
export const CATEGORIES: { id: ActivityCategory; label: string }[] = [
  { id: 'exploring', label: 'Exploring' }, { id: 'building', label: 'Building' }, { id: 'writing', label: 'Writing' },
  { id: 'talking', label: 'Talking' }, { id: 'eating', label: 'Eating' }, { id: 'playing', label: 'Playing' },
  { id: 'working', label: 'Working' }, { id: 'resting', label: 'Resting' }, { id: 'fighting', label: 'Fighting' },
  { id: 'idle', label: 'Idle' },
];

export const categoryLabel = (id: ActivityCategory): string => CATEGORIES.find((c) => c.id === id)?.label ?? id;

/** Island time to an x position on the plot, clamped to it. */
export function xOf(t: number, total: number, width: number = PLOT_W): number {
  if (!(total > 0)) return 0;
  return Math.min(1, Math.max(0, t / total)) * width;
}

/** The island time under a position given as a fraction (0..1) of the plot width. */
export const timeAt = (fraction: number, total: number): number => Math.min(1, Math.max(0, fraction)) * total;

/**
 * Diverging fill from the agent's own `pleasant` rating (-5..+5): unpleasant pole, grey middle, pleasant pole.
 * Nothing else feeds the colour.
 */
export function moodFill(pleasant: number): string {
  const p = Math.max(-5, Math.min(5, pleasant));
  if (p === 0) return 'var(--mood-mid)';
  const pole = p > 0 ? 'var(--mood-pos)' : 'var(--mood-neg)';
  const pct = Math.abs(p) / 5 * 100;
  if (pct >= 100) return pole;
  return `color-mix(in srgb, ${pole} ${pct}%, var(--mood-mid))`;
}

/** One span of the mood strip: from x0 to x1 on the plot, in one fill. */
export interface MoodRun { x0: number; x1: number; fill: string }

/**
 * The mood strip's spans (Task 8.3): neighbouring decisions with the same rating join into one span, so a long run of the
 * same feeling is one block, with no seam between slivers; every change of rating still starts a span of its own.
 */
export function moodRuns(moods: readonly { t: number; pleasant: number }[], total: number, width: number = PLOT_W): MoodRun[] {
  const runs: MoodRun[] = [];
  moods.forEach((m, i) => {
    const fill = moodFill(m.pleasant), x0 = xOf(m.t, total, width), x1 = xOf(moods[i + 1]?.t ?? total, total, width);
    const last = runs[runs.length - 1];
    if (last && last.fill === fill) last.x1 = x1;
    else runs.push({ x0, x1, fill });
  });
  return runs;
}

export function categoryAt(spans: ActivitySpan[], t: number): ActivityCategory | null {
  return spans.find((s) => t >= s.t0 && t < s.t1)?.category ?? null;
}

/** The agent's latest rating at or before t. */
export function moodAt(moods: MoodPoint[], t: number): MoodPoint | null {
  let found: MoodPoint | null = null;
  for (const m of moods) { if (m.t <= t) found = m; else break; }
  return found;
}

export interface DropMark { t: number; kind: string }

/** Drops closer than this share a marker (a fraction of the run): about 20 px of a 1000 px band, so markers never overlap. */
export const DROP_GROUP = 0.02;

/** The drops in time order, grouped so drops too close to tell apart on the timeline share one marker. */
export const groupDrops = (drops: DropMark[], total: number): DropMark[][] => groupNear(drops, total);

/** Marks in time order, grouped so marks too close to tell apart (DROP_GROUP of the run) share one marker. */
export function groupNear<T extends { t: number }>(marks: T[], total: number): T[][] {
  const groups: T[][] = [];
  for (const d of [...marks].sort((a, b) => a.t - b.t)) {
    const g = groups[groups.length - 1];
    if (g && d.t - g[0].t <= DROP_GROUP * total) g.push(d);
    else groups.push([d]);
  }
  return groups;
}

/** "a, b and c". */
const listed = (parts: string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** The words on a drop marker: what the owner dropped and when ("You dropped running shoes, 12 min in"). */
export function dropLabel(drops: DropMark | DropMark[]): string {
  const list = Array.isArray(drops) ? drops : [drops];
  const first = formatSpan(list[0].t), last = formatSpan(list[list.length - 1].t);
  return `You dropped ${listed(list.map((d) => dropPhrase(d.kind)))}, ${first === last ? first : `from ${first} to ${last}`} in`;
}

/** A length of island time in plain words. */
/**
 * A span to the second ("2 min 5 s", "1 h 5 s", "0 s"), for names that must tell apart moments seconds apart, such as
 * decisions at a 10 s pace (Ruling IJ). formatSpan rounds to the minute, which suits reading, not telling apart.
 */
export function formatSpanExact(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return [h ? `${h} h` : '', m ? `${m} min` : '', sec || s === 0 ? `${sec} s` : ''].filter(Boolean).join(' ');
}

/** A length of island time in plain words, to the minute: shared with the run's own lines (Task 8.0i: "Goal reached: …"). */
export { formatSpan };

const STEPS = [5, 10, 30, 60, 300, 600, 1800, 3600, 7200, 14400, 21600, 43200, 86400];
/** Axis tick times: round numbers, about six across the run. */
export function axisTicks(total: number): number[] {
  if (!(total > 0)) return [];
  const step = STEPS.find((s) => total / s <= 7) ?? STEPS[STEPS.length - 1];
  const out: number[] = [];
  for (let t = 0; t <= total; t += step) out.push(t);
  return out;
}

export function tickLabel(t: number): string {
  if (t === 0) return '0';
  if (t < 60) return `${t} s`;
  return t < 3600 ? `${+(t / 60).toFixed(1)} min` : `${+(t / 3600).toFixed(1)} h`;      // 90 s is "1.5 min", never a second "2 min"
}
