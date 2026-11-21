import { useEffect, useMemo, useState } from 'react';

/** How long a tooltip waits after the pointer leaves its mark, so the pointer can cross the gap onto the tooltip. */
export const TOOLTIP_CLOSE_MS = 150;

interface Timers { set(fn: () => void, ms: number): unknown; clear(id: unknown): void }
const browserTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * When a tooltip shows (WCAG 1.4.13): it opens on hover or focus, stays open while the pointer moves from its mark onto
 * it (a close waits TOOLTIP_CLOSE_MS and any open cancels it), and closes at once on blur or Escape.
 */
export function tooltipController(show: (on: boolean) => void, delayMs = TOOLTIP_CLOSE_MS, timers: Timers = browserTimers) {
  let pending: unknown = null;
  const cancel = (): void => { if (pending !== null) { timers.clear(pending); pending = null; } };
  return {
    open(): void { cancel(); show(true); },
    /** The pointer left the mark and its tooltip. */
    leave(): void { cancel(); pending = timers.set(() => { pending = null; show(false); }, delayMs); },
    close(): void { cancel(); show(false); },
    /** Drops a pending close (the component is going away). */
    dispose(): void { cancel(); },
  };
}

/**
 * The shared tooltip behaviour of the report's drop and crime marks and the Models rates. `hoverProps` go on the element
 * that holds both the mark and its tooltip, so moving onto the tooltip keeps it open; `focusProps` on the focusable
 * mark. While it shows, Escape closes it wherever focus is.
 */
export function useTooltip() {
  const [shown, setShown] = useState(false);
  const t = useMemo(() => tooltipController(setShown), []);
  useEffect(() => () => t.dispose(), [t]);
  useEffect(() => {
    if (!shown) return undefined;
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') t.close(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [shown, t]);
  return {
    shown,
    hoverProps: { onPointerEnter: t.open, onPointerLeave: t.leave },
    focusProps: { onFocus: t.open, onBlur: t.close },
  };
}
