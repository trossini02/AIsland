import { useId, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { DROPPABLE, type DroppableKind } from '../../../shared/items';
import type { ActivitySpan } from '../../../shared/report';
import type { OwnerMark as OwnerMarkData } from '../owner';
import { CATEGORIES, PLOT_W, dropLabel, formatSpan, formatSpanExact, groupDrops, groupNear, xOf, type DropMark } from '../timeline';
import { useTooltip } from '../tooltip';
import { Icon, type IconName } from './icons';
import { CatHatch, catStyle } from './CatHatch';

export interface CursorProps { total: number; cursor: number | null; onCursor: (t: number | null) => void }

/** Pointer and keyboard handlers that move the shared cursor along the island-time axis. */
export function cursorHandlers({ total, cursor, onCursor }: CursorProps) {
  return {
    onPointerMove: (e: PointerEvent<SVGSVGElement>) => {
      const box = e.currentTarget.getBoundingClientRect();
      if (box.width > 0) onCursor(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * total);
    },
    onPointerLeave: () => onCursor(null),
    onFocus: () => { if (cursor === null) onCursor(0); },
    onBlur: () => onCursor(null),
    onKeyDown: (e: KeyboardEvent<SVGSVGElement>) => {
      const step = e.shiftKey ? total / 10 : total / 50;
      if (e.key === 'ArrowRight') { e.preventDefault(); onCursor(Math.min(total, (cursor ?? 0) + step)); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); onCursor(Math.max(0, (cursor ?? 0) - step)); }
      else if (e.key === 'Escape') onCursor(null);
    },
  };
}

export const CHART_H = 28;

/** A band over island time, one colour per activity category. Hover or arrow keys read it at a moment. */
export function ActivityTimeline({ spans, name, ...cursorProps }: CursorProps & { spans: ActivitySpan[]; name: string }) {
  const { total, cursor } = cursorProps;
  const hatch = `hatch-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  return (
    <div className="chart">
      <svg
        data-testid="activity" className="chart__svg" viewBox={`0 0 ${PLOT_W} ${CHART_H}`} preserveAspectRatio="none"
        role="img" aria-label={`${name}: what it was doing over ${formatSpan(total)}. Use left and right arrow keys to read it at a moment.`}
        tabIndex={0} {...cursorHandlers(cursorProps)}
      >
        <rect x={0} y={0} width={PLOT_W} height={CHART_H} className="chart__bg" />
        {spans.map((s, i) => {
          const x0 = xOf(s.t0, total), x1 = xOf(s.t1, total);
          return <rect key={i} x={x0} y={0} width={Math.max(0.5, x1 - x0)} height={CHART_H} className={`chart__cat chart__cat--${s.category}`} style={catStyle(s.category, hatch)} />;
        })}
        {cursor !== null && <line x1={xOf(cursor, total)} x2={xOf(cursor, total)} y1={0} y2={CHART_H} className="chart__cursor" />}
        {/* Last, so the band's own shapes come first (a reader of the chart, or a test, meets the band before the pattern). */}
        <CatHatch id={hatch} />
      </svg>
    </div>
  );
}

/**
 * The timeline's Inspect button (Task 8.0a): opens the inspector on the agent's decision at the moment last read on the
 * bands (by pointer or arrow keys), which it keeps once the pointer or focus has left them, so the button always has a
 * moment to open; before any is read, the start of the run. Its words are its whole name (WCAG 2.5.3 Label in Name),
 * to the second.
 */
export function InspectMoment({ name, moment, onInspect }: { name: string; moment: number; onInspect: (t: number, opener: HTMLElement) => void }) {
  return (
    <button type="button" className="btn btn--small inspect-moment" onClick={(e) => onInspect(moment, e.currentTarget)}>
      Inspect {name}’s decision at {formatSpanExact(moment)}
    </button>
  );
}

export type Drop = DropMark;

/**
 * The owner's drops over the charts (spec §4.5: "every drop is marked on the timeline"): a thin ink rule through the
 * bands at the drop's island time, with the item's icon in a lane above them. Hover or focus shows "You dropped …".
 * In the same lane (Task 7.9), `marks`: the owner's messages this agent got and its prayers, each with its own icon
 * ("You to Red: …", "Red prayed: …"). Laid over the plots it marks, so `children` (the bands) keep their own pointer and
 * keyboard reading underneath.
 */
export function DropMarkers({ drops, marks = [], total, children }: { drops: Drop[]; marks?: OwnerMarkData[]; total: number; children: ReactNode }) {
  if (drops.length === 0 && marks.length === 0) return <>{children}</>;
  return (
    <div className="drops">
      {children}
      {drops.length > 0 && (
        <ul className="drops__marks" aria-label="Your drops">
          {groupDrops(drops, total).map((group) => <DropMark key={`${group[0].t}-${group.length}`} group={group} x={xOf(group[0].t, total) / PLOT_W} />)}
        </ul>
      )}
      {marks.length > 0 && (
        <ul className="drops__marks" aria-label="Your messages and its prayers">
          {groupNear(marks, total).map((group) => <OwnerMark key={`${group[0].t}-${group.length}`} group={group} x={xOf(group[0].t, total) / PLOT_W} />)}
        </ul>
      )}
    </div>
  );
}

/** A message or a prayer (or a group of close ones) on the timeline, in the drop's chip, with its icon. */
function OwnerMark({ group, x }: { group: OwnerMarkData[]; x: number }) {
  return (
    <LaneMark
      x={x} count={group.length} icon={group.some((m) => m.kind === 'prayer') ? 'prayer' : 'message'} label={group.map((m) => m.label).join('; ')}
      testId="owner" tip={group.map((m, i) => <span key={i}>{m.label}</span>)}
    />
  );
}

/** One drop chip (or a group of close ones). */
function DropMark({ group, x }: { group: Drop[]; x: number }) {
  const label = dropLabel(group);
  const kind = group[0].kind;
  return <LaneMark x={x} count={group.length} icon={isIcon(kind) ? kind : 'drop'} label={label} testId="drop" tip={label} />;
}

/**
 * The shared shell of a mark in the lane above the bands: a 24px chip with its icon (and a count for a group), a 1px ink
 * rule down through the bands, and a tooltip that stays open while the pointer moves onto it. `x` is 0..1 of the plot;
 * near either end the tooltip opens inward, so it stays inside the panel.
 */
function LaneMark({ x, count, icon, label, testId, tip }: {
  x: number; count: number; icon: IconName; label: string; testId: 'drop' | 'owner'; tip: ReactNode;
}) {
  const tooltip = useTooltip();
  const tipId = useId();
  const edge = x < 0.15 ? ' drop-mark--start' : x > 0.85 ? ' drop-mark--end' : '';
  return (
    <li className={`drop-mark${edge}`} style={{ left: `${(x * 100).toFixed(2)}%` }} {...tooltip.hoverProps}>
      <span
        className="drop-mark__hit" data-testid={`${testId}-marker`} tabIndex={0} role="img" aria-label={label}
        aria-describedby={tooltip.shown ? tipId : undefined} {...tooltip.focusProps}
      >
        <Icon name={icon} size={16} className="drop-mark__icon" />
        {count > 1 && <span className="drop-mark__count" aria-hidden="true">{count}</span>}
      </span>
      <span className="drop-mark__rule" aria-hidden="true" />
      {tooltip.shown && <span role="tooltip" id={tipId} data-testid={`${testId}-tooltip`} className="tooltip drop-mark__tip">{tip}</span>}
    </li>
  );
}

const isIcon = (kind: string): kind is DroppableKind => (DROPPABLE as readonly string[]).includes(kind);

/** The colour key for the activity band: only the categories this agent actually did. */
export function ActivityLegend({ spans, label = 'Activity colours' }: { spans: ActivitySpan[]; label?: string }) {
  const used = CATEGORIES.filter((c) => spans.some((s) => s.category === c.id));
  return (
    <ul className="legend" aria-label={label}>
      {used.map((c) => (
        <li key={c.id} className="legend__item"><span className={`legend__swatch chart__cat--${c.id}`} aria-hidden="true" />{c.label}</li>
      ))}
    </ul>
  );
}
