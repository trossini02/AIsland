import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { helpTipController } from '../helpTip';

/**
 * A "?" button with a short plain-words explanation (Task 8.1). It is a keyboard stop of its own, opens on a click, Enter or
 * Space, and closes on another press, Escape (focus stays on, or comes back to, its button) or a press anywhere else. The
 * words show in a polite status region that is always there, so a screen reader reads them out as they open.
 *
 * It never goes inside a `<label>` (a click would also flip that label's control), and a legend it sits in names its group
 * by the words alone (`TipLegend`): its name, "Help: Money", comes from its own hidden words, so no `getByLabel` or group
 * name ever picks it up. Only one tip is open at a time, and focus leaving it closes it (Ruling KH).
 */
export function HelpTip({ topic, text }: { topic: string; text: string }) {
  const bubbleId = useId();
  const [open, setOpen] = useState(false);
  const tip = useMemo(() => helpTipController(setOpen), []);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    // Escape is this tip's only while focus is in it (its button); anywhere else it belongs to that control (Ruling KH).
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !tip.escape(wrap.current?.contains(document.activeElement) === true)) return;
      e.preventDefault();                                            // one Escape does one thing: it closes this tip
      e.stopPropagation();
      button.current?.focus();
    };
    const onDown = (e: PointerEvent): void => { if (!wrap.current?.contains(e.target as Node)) tip.outside(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open, tip]);
  // Closed when the page goes away with it open, so the group never keeps a tip that is gone.
  useEffect(() => () => tip.focusLeft(), [tip]);
  // Its words open beside the "?", to its right, so they never cover the title they explain (audit P5: below, they covered
  // "Full island"); where that would cross the right edge of the part of the page it sits in (review minor 10: never into
  // the cost column), they open above the "?" instead, from its right edge.
  const bubble = useRef<HTMLSpanElement>(null);
  const [above, setAbove] = useState(false);
  useLayoutEffect(() => {
    if (!open || !bubble.current || !wrap.current) { setAbove(false); return; }
    const column = wrap.current.closest('.setup-section, .agent-card') ?? document.body;
    const right = Math.min(column.getBoundingClientRect().right, document.documentElement.clientWidth);
    setAbove(wrap.current.getBoundingClientRect().right + 8 + bubble.current.offsetWidth > right);
  }, [open]);

  return (
    <span
      className="helptip" ref={wrap}
      // Focus leaving the tip closes it (Ruling KH); moving between its own parts doesn't.
      onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget as Node | null)) tip.focusLeft(); }}
    >
      <button
        type="button" ref={button} className="helptip__button" aria-expanded={open} aria-controls={bubbleId}
        onClick={() => tip.press()}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
          <circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M7.6 7.9a2.4 2.4 0 1 1 3.55 2.1c-.75.42-1.15.93-1.15 1.75v.35" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="10" cy="14.6" r="0.95" fill="currentColor" />
        </svg>
        <span className="sr-only">Help: {topic}</span>
      </button>
      <span className="helptip__region" role="status" id={bubbleId}>
        {open && <span ref={bubble} className={`helptip__bubble${above ? ' helptip__bubble--above' : ''}`} data-testid="help-tip">{text}</span>}
      </span>
    </span>
  );
}

/**
 * A fieldset's legend with a help tip. The fieldset takes its name from `id` (aria-labelledby), the words alone, so the tip's
 * button never becomes part of the group's name ("Law", not "Law Help: Law").
 */
export function TipLegend({ id, topic, text, className = 'label', children }: {
  id: string; topic: string; text: string; className?: string; children: ReactNode;
}) {
  return (
    <legend className={className}>
      <span id={id}>{children}</span>
      <HelpTip topic={topic} text={text} />
    </legend>
  );
}
