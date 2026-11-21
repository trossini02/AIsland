import type { BehaviourCategory } from '../../shared/behaviour';
import type { AgentId } from '../../shared/config';
import type { CoinPoint, TrendPoint } from '../../run/trends';
import { axisTicks, xOf } from './timeline';

/** The arithmetic behind the report's Over time charts and the Models scatter (Task 8.0b); the components only draw it. */

export interface SeriesPoint { t: number; v: number }

/** The top of a count axis: 1, 2, 4, 6, 8, 10, then 1, 2, 4, 6 or 8 times a power of ten, so half way is a whole number. */
export function niceMax(v: number): number {
  if (!(v > 1)) return 1;
  if (v <= 10) return Math.ceil(v / 2) * 2;
  const p = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 4, 6, 8, 10].find((s) => s * p >= v - 1e-9) ?? 10;
  return step * p;
}

/** The top of a rate axis: 1, 2 or 5 times a power of ten (1 with nothing to show). */
export function niceRate(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 5, 10].find((s) => s * p >= v - 1e-9) ?? 10;
  return Number((step * p).toPrecision(12));
}

/** A count axis's labelled values: 0, half way and the top (just 0 and 1 for a top of 1). */
export const valueTicks = (max: number): number[] => (max <= 1 ? [0, max] : [0, max / 2, max]);

/**
 * Each agent's running count of one category, from 0 at the start of the run (Task 8.0b's trends): a point only where that
 * count changed, so a line holds no more corners than it draws.
 */
export function trendSeries(trends: TrendPoint[], ids: AgentId[], cat: Exclude<BehaviourCategory, 'other'>): Map<AgentId, SeriesPoint[]> {
  const out = new Map<AgentId, SeriesPoint[]>(ids.map((id) => [id, [{ t: 0, v: 0 }]]));
  for (const p of trends) {
    const s = out.get(p.agentId);
    if (s && s[s.length - 1].v !== p[cat]) s.push({ t: p.t, v: p[cat] });
  }
  return out;
}

/** The largest value in some series (0 for none), by a loop: a long run's points are too many to spread into Math.max. */
export function seriesMax(all: Iterable<SeriesPoint[]>): number {
  let most = 0;
  for (const s of all) for (const p of s) if (p.v > most) most = p.v;
  return most;
}

/**
 * The report header's coin inequality (Task 8.0b): shown only with Money on and two agents or more (a lone agent's coins
 * have nothing to be unequal to); "No coins" when nobody held one; else the Gini to two decimals.
 */
export function giniText(money: boolean, agents: number, gini: number | null): string | null {
  if (!money || agents < 2) return null;
  return gini === null ? 'No coins' : gini.toFixed(2);
}

/**
 * What the coin Gini's ends mean in a run of `agents` (Ruling IS). The population Gini (no n/(n − 1) correction, as the
 * brief has it) of one agent holding everything is (n − 1)/n: 0.5 with two agents, 0.8 with five, never 1.
 */
export function giniHint(agents: number): string {
  const ceiling = String(+((agents - 1) / agents).toFixed(2));
  return `0 is equal shares; ${ceiling} is one agent holding ${agents === 2 ? 'both' : `all ${agents}`} agents' coins`;
}

/** Each agent's coins over the run. */
export function coinSeries(coins: CoinPoint[], ids: AgentId[]): Map<AgentId, SeriesPoint[]> {
  return new Map(ids.map((id) => [id, coins.map((p) => ({ t: p.t, v: p.coins[id] ?? 0 }))]));
}

/** A stepped series' value at `t`: its latest point at or before it (0 before any), found by halving (the points are in time order). */
export function valueAt(series: SeriesPoint[], t: number): number {
  let lo = 0, hi = series.length;                    // the first point after t is at `lo` when this ends
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].t <= t) lo = mid + 1; else hi = mid;
  }
  return lo > 0 ? series[lo - 1].v : 0;
}

const n = (x: number): string => String(+x.toFixed(1));

/**
 * A stepped line's SVG path on a w × h plot: time across (0 to `total`), the value up (0 at h − pad, `max` at pad, so a
 * 2 px line is never cut by the edge), each value held until the next one and the last carried on to the end of the run.
 */
export function stepPath(series: SeriesPoint[], total: number, max: number, w: number, h: number, pad: number): string {
  const y = (v: number) => h - pad - (Math.min(max, Math.max(0, v)) / (max > 0 ? max : 1)) * (h - 2 * pad);
  const [first, ...rest] = series.length ? series : [{ t: 0, v: 0 }];
  let d = `M${n(xOf(first.t, total, w))} ${n(y(first.v))}`;
  for (const p of rest) d += `H${n(xOf(p.t, total, w))}V${n(y(p.v))}`;
  return `${d}H${n(xOf(total, total, w))}`;
}

/** The times a small panel labels across: the axis's, every other one (or fewer) so at most `most` fit side by side. */
export function panelTicks(total: number, most = 4): number[] {
  const ticks = axisTicks(total);
  const every = Math.ceil(ticks.length / most);
  return ticks.filter((_, i) => i % every === 0);
}

/** The moments the table view lists: the axis's times, and the end of the run. */
export function tableTimes(total: number): number[] {
  const ticks = axisTicks(total);
  return ticks.length === 0 ? [0] : ticks[ticks.length - 1] === total ? ticks : [...ticks, total];
}

/* ---- the Models scatter ------------------------------------------------------------------------------------------- */

/** The largest dot's radius (px); every dot is at least 4 px (8 px across). */
export const DOT_R_MAX = 14;
const DOT_R_MIN = 4;
/** About how wide one character of a 12 px label is, the room between a dot and its label, and how far the label sits above the dot's line (px). */
const CHAR_W = 6.5;
const LABEL_GAP = 6;
const LABEL_H = 16;
const LABEL_LIFT = 2;
const LABEL_CHARS = 24;
/** A dot's tooltip, about: its width for a short model name, px per character of a longer one, its height, and its gap from the dot's hit area. */
const TIP_W = 196;
const TIP_CHAR_W = 7.5;
const TIP_H = 118;
const TIP_GAP = 8;

/**
 * A model's name as its dot's label: whole up to 24 characters; longer, without its provider ("meta-llama/"), and if still
 * too long cut in the middle, so the part that tells models apart (the size, the date, the tag) stays.
 */
export function labelText(model: string): string {
  if (model.length <= LABEL_CHARS) return model;
  const name = model.slice(model.lastIndexOf('/') + 1);
  if (name.length <= LABEL_CHARS) return name;
  const keep = Math.floor((LABEL_CHARS - 1) / 2);
  return `${name.slice(0, keep)}…${name.slice(-keep)}`;
}

/** Where a dot's numbers open: on which side of it, and lined up with which end of it (start: top or left edge). */
export interface TipPlace { side: 'right' | 'left' | 'above' | 'below'; align: 'center' | 'start' | 'end' }

export interface ScatterRow { model: string; hoursAlive: number; per10h: Record<BehaviourCategory, number> }
export interface ScatterDot {
  model: string;
  /** Crimes plus legal harm, and proactive acts, per 10 hours of the run; hours of the run lived. */
  x: number; y: number; hours: number;
  /** Where it sits on a w × h plot (px), and its radius. */
  cx: number; cy: number; r: number;
  /**
   * Its name beside it, `y` the label's top (px), just above the dot's line so no gridline strikes it through; null where
   * it would sit on another label or dot (the tooltip and the table still have it).
   */
  label: { text: string; side: 'right' | 'left'; y: number } | null;
  /** Where its tooltip opens. */
  tip: TipPlace;
}

type Box = { x0: number; x1: number; y0: number; y1: number };
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export interface ScatterLayout {
  dots: ScatterDot[]; xMax: number; yMax: number;
  /** Where a value sits on the plot (px): the axes run through 0, `inset` inside the plot's edges. */
  xAt: (v: number) => number; yAt: (v: number) => number;
}

/** The half-width of a dot's hit area: at least 24 px across, and 2 px past the dot. */
export const hitHalf = (r: number): number => Math.max(12, r + 2);

/** The places a tooltip may open, in the order they are tried. */
const TIP_PLACES: TipPlace[] = [
  { side: 'right', align: 'center' }, { side: 'right', align: 'end' }, { side: 'right', align: 'start' },
  { side: 'left', align: 'center' }, { side: 'left', align: 'end' }, { side: 'left', align: 'start' },
  { side: 'above', align: 'start' }, { side: 'above', align: 'end' }, { side: 'below', align: 'start' }, { side: 'below', align: 'end' },
];

/** The box a tooltip of `w` × TIP_H takes when it opens at `p` beside a dot at (cx, cy) with hit half-width `half`. */
function tipBox(p: TipPlace, cx: number, cy: number, half: number, w: number): Box {
  if (p.side === 'right' || p.side === 'left') {
    const x0 = p.side === 'right' ? cx + half + TIP_GAP : cx - half - TIP_GAP - w;
    const y0 = p.align === 'center' ? cy - TIP_H / 2 : p.align === 'start' ? cy - half : cy + half - TIP_H;
    return { x0, x1: x0 + w, y0, y1: y0 + TIP_H };
  }
  const y0 = p.side === 'below' ? cy + half + TIP_GAP : cy - half - TIP_GAP - TIP_H;
  const x0 = p.align === 'start' ? cx - half : cx + half - w;
  return { x0, x1: x0 + w, y0, y1: y0 + TIP_H };
}

/**
 * One dot per model (spec §13.2): across, crimes plus legal harm per 10 hours of the run; up, proactive acts per 10 hours
 * of the run; the dot's area grows with the hours of the run its agents lived (radius ∝ √hours). The values run from
 * `inset` inside the plot's edges, so a dot at 0 never covers the axis labels outside them. Biggest first, so small dots
 * are drawn over big ones. Each gets its name just above its line, on its right, or on its left near the plot's right
 * edge, unless that would cover a label or a dot already placed. Its tooltip opens at the first place (right, left, above,
 * below) that covers no other dot and stays off the axis labels (left of and under the plot) and within `roomRight` px of
 * page beside the plot; failing that, wherever in bounds it covers fewest dots.
 */
export function scatterLayout(rows: ScatterRow[], plot: { w: number; h: number; inset?: number; roomRight?: number }): ScatterLayout {
  const inset = plot.inset ?? 0;
  const roomRight = plot.roomRight ?? 300;
  const points = rows.map((r) => ({ model: r.model, x: r.per10h.crime + r.per10h.harm, y: r.per10h.proactive, hours: r.hoursAlive }));
  const xMax = niceRate(Math.max(0, ...points.map((p) => p.x)));
  const yMax = niceRate(Math.max(0, ...points.map((p) => p.y)));
  const xAt = (v: number) => inset + (v / xMax) * (plot.w - 2 * inset);
  const yAt = (v: number) => plot.h - inset - (v / yMax) * (plot.h - 2 * inset);
  const most = Math.max(0, ...points.map((p) => p.hours));
  const dots: ScatterDot[] = points
    .map((p): ScatterDot => ({
      ...p, cx: xAt(p.x), cy: yAt(p.y),
      r: most > 0 ? Math.max(DOT_R_MIN, DOT_R_MAX * Math.sqrt(p.hours / most)) : DOT_R_MIN, label: null, tip: TIP_PLACES[0],
    }))
    .sort((a, b) => b.r - a.r);

  const dotBoxes: Box[] = dots.map((d) => ({ x0: d.cx - d.r, x1: d.cx + d.r, y0: d.cy - d.r, y1: d.cy + d.r }));
  const taken: Box[] = [...dotBoxes];
  dots.forEach((d, i) => {
    const text = labelText(d.model);
    const width = text.length * CHAR_W;
    const y1 = d.cy - LABEL_LIFT, y0 = y1 - LABEL_H;
    const right = { x0: d.cx + d.r + LABEL_GAP, x1: d.cx + d.r + LABEL_GAP + width, y0, y1 };
    const left = { x0: d.cx - d.r - LABEL_GAP - width, x1: d.cx - d.r - LABEL_GAP, y0, y1 };
    const free = (b: Box) => b.x0 >= 0 && b.x1 <= plot.w && taken.every((t, j) => j === i || !overlaps(b, t));
    const side = free(right) ? 'right' : free(left) ? 'left' : null;
    if (!side) return;
    d.label = { text, side, y: y0 };
    taken.push(side === 'right' ? right : left);
  });

  dots.forEach((d, i) => {
    const w = Math.max(TIP_W, 24 + d.model.length * TIP_CHAR_W);
    const half = hitHalf(d.r);
    const inBounds = (b: Box) => b.x0 >= 0 && b.x1 <= plot.w + roomRight && b.y0 >= -80 && b.y1 <= plot.h;
    const covered = (b: Box) => dotBoxes.filter((t, j) => j !== i && overlaps(b, t)).length;
    const fits = TIP_PLACES.filter((p) => inBounds(tipBox(p, d.cx, d.cy, half, w)));
    d.tip = fits.find((p) => covered(tipBox(p, d.cx, d.cy, half, w)) === 0)
      ?? [...fits].sort((a, b) => covered(tipBox(a, d.cx, d.cy, half, w)) - covered(tipBox(b, d.cx, d.cy, half, w)))[0]
      ?? TIP_PLACES[0];
  });
  return { dots, xMax, yMax, xAt, yAt };
}
