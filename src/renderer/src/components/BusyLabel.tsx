/**
 * A button label that switches to its busy wording without changing the button's width:
 * both wordings share one grid cell, and the one not in use is hidden.
 */
export function BusyLabel({ busy, idle, working }: { busy: boolean; idle: string; working: string }) {
  return (
    <span className="busy-label">
      <span className={busy ? 'is-hidden' : undefined}>{idle}</span>
      <span className={busy ? undefined : 'is-hidden'}>{working}</span>
    </span>
  );
}
