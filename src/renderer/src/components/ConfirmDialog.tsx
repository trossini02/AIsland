import { useRef, type ReactNode } from 'react';
import { BusyLabel } from './BusyLabel';
import { useModalDialog } from './useModalDialog';

/**
 * An in-app yes/no question (never window.confirm). It uses the browser's modal dialog, so focus stays inside,
 * Escape means "no", and focus returns to where it was. Focus starts on the safe choice.
 */
export function ConfirmDialog({ title, children, confirmLabel, cancelLabel, danger = false, busy = false, working, onConfirm, onCancel }: {
  title: string; children: ReactNode; confirmLabel: string;
  /** Null: there is no going back any more, so no cancel button (a run that stopped under its Stop dialog, Bug check 2026-11-14 F3). */
  cancelLabel: string | null;
  danger?: boolean; busy?: boolean;
  /** What the confirm button says while busy, in the same width (BusyLabel); without it, it keeps its label. */
  working?: string;
  onConfirm: () => void; onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const ref = useModalDialog(cancelRef);

  return (
    <dialog
      ref={ref} className="dialog" aria-labelledby="dialog-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}
    >
      <h2 id="dialog-title" className="dialog__title">{title}</h2>
      <div className="dialog__body">{children}</div>
      <div className="dialog__actions">
        {cancelLabel !== null && <button type="button" className="btn" ref={cancelRef} disabled={busy} onClick={onCancel}>{cancelLabel}</button>}
        <button type="button" className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`} disabled={busy} onClick={onConfirm}>
          {working ? <BusyLabel busy={busy} idle={confirmLabel} working={working} /> : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
