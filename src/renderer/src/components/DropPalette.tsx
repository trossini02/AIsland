import { useCallback, useEffect, useRef, useState } from 'react';
import type { XY } from '../../../shared/geometry';
import { DROPPABLE, DROP_EFFECTS, dropName, type DroppableKind } from '../../../shared/items';
import { api, errorText } from '../api';
import { Icon } from './icons';

/** What the palette needs from the 3D view: its pick mode, and the map point at the centre of the view. */
export interface DropTarget {
  setPickMode(cb: ((p: XY) => void) | null): void;
  viewCentre(): XY | null;
}

const RESULT_MS = 4000;
const title = (s: string): string => `${s[0].toUpperCase()}${s.slice(1)}`;

type DropChoice = { kind: DroppableKind; name: string; effect: string };

/** What the palette offers of `kinds`, in order: each item, its name ("Walkie-talkie pair" for the pair, Task 3.10) and what it does. */
export const dropChoices = (kinds: readonly DroppableKind[]): DropChoice[] =>
  kinds.map((kind) => ({ kind, name: title(dropName(kind)), effect: DROP_EFFECTS[kind] }));

/** Every item the palette can offer. */
export const DROP_CHOICES: DropChoice[] = dropChoices(DROPPABLE);

/** The hint while an item is picked: "Click a spot on the island to drop the running shoes." */
export const dropHint = (kind: DroppableKind): string => `Click a spot on the island to drop the ${dropName(kind)}.`;

/**
 * The owner's drops (spec §4.5): pick an item, then click a spot on the island and it falls from the sky. Esc or Cancel
 * puts the item back. "Drop at the centre" does it without a pointer. A refused spot keeps the item picked and says why.
 * `kinds`: what this run's owner may drop (`droppableIn`: no walkie-talkie pair where nobody can talk, Ruling OO).
 */
export function DropPalette({ runId, target, disabled, kinds }: {
  runId: string; target: () => DropTarget | null; disabled: boolean; kinds: readonly DroppableKind[];
}) {
  const choices = dropChoices(kinds);
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState<DroppableKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const centre = useRef<HTMLButtonElement>(null);
  const pickRef = useRef<DroppableKind | null>(null);
  /** A drop on its way to the island: a second click (or a double click) meanwhile is ignored, so one pick drops once. */
  const sending = useRef(false);

  const stopPicking = useCallback((refocus: boolean): void => {
    pickRef.current = null;
    setPicking(null);
    target()?.setPickMode(null);
    if (refocus) requestAnimationFrame(() => trigger.current?.focus());
  }, [target]);

  const dropAt = useCallback(async (p: XY): Promise<void> => {
    const kind = pickRef.current;
    if (!kind || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const r = await api.runs.drop(runId, kind, p.x, p.y);
      setResult(r);
      if (r.ok) stopPicking(true);
    } catch (e) {
      setResult({ ok: false, message: errorText(e) });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }, [runId, stopPicking]);

  const pick = (kind: DroppableKind): void => {
    setOpen(false);
    setResult(null);
    pickRef.current = kind;
    setPicking(kind);
    target()?.setPickMode((p) => { void dropAt(p); });
    requestAnimationFrame(() => centre.current?.focus());           // the list is gone: keyboard focus goes on with the item
  };

  const dropAtCentre = (): void => {
    const p = target()?.viewCentre();
    if (p) void dropAt(p);
  };

  // Esc closes the list or puts the picked item back. Captured first and kept, so nothing else acts on the same Esc (the
  // island doesn't also stop following). A modal dialog on top, like "Stop this run?", has its own Esc: that one closes
  // the dialog only, and the item stays picked.
  useEffect(() => {
    if (!open && !picking) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('dialog:modal')) return;
      e.preventDefault();
      e.stopPropagation();
      if (picking) stopPicking(true);
      else { setOpen(false); trigger.current?.focus(); }
    };
    const onDown = (e: PointerEvent): void => { if (open && !root.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onDown, true); };
  }, [open, picking, stopPicking]);

  useEffect(() => { if (open) firstItem.current?.focus(); }, [open]);
  useEffect(() => { if (disabled) { setOpen(false); stopPicking(false); } }, [disabled, stopPicking]);
  useEffect(() => () => target()?.setPickMode(null), [target]);
  useEffect(() => {
    if (!result?.ok) return;
    const id = setTimeout(() => setResult(null), RESULT_MS);
    return () => clearTimeout(id);
  }, [result]);

  return (
    <div className="drop" ref={root}>
      {result && (
        <p className={`drop__result${result.ok ? '' : ' drop__result--error'}`} role={result.ok ? 'status' : 'alert'} data-testid="drop-result">
          {result.message}
        </p>
      )}
      {open && (
        <div className="drop__panel" id={`drop-panel-${runId}`} role="group" aria-labelledby={`drop-title-${runId}`}>
          <p className="drop__title" id={`drop-title-${runId}`}>Drop an item from the sky</p>
          <p className="drop__help">Pick one, then click a spot on the island.</p>
          <ul className="drop__items">
            {choices.map(({ kind, name, effect }, i) => (
              <li key={kind}>
                <button type="button" className="drop__item" ref={i === 0 ? firstItem : undefined} onClick={() => pick(kind)}>
                  <Icon name={kind} className="drop__icon" />
                  <span className="drop__text">
                    <span className="drop__name">{name}</span>
                    <span className="drop__effect">{effect}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {picking ? (
        <div className="drop__hint" data-testid="drop-hint">
          <Icon name={picking} className="drop__icon" />
          <span className="drop__hint-text">
            {dropHint(picking)}<span className="drop__esc"> Esc cancels.</span>
          </span>
          <button type="button" ref={centre} className="btn btn--small" disabled={busy} onClick={dropAtCentre}>Drop at the centre</button>
          <button type="button" className="btn btn--small btn--quiet" onClick={() => stopPicking(true)}>Cancel</button>
        </div>
      ) : (
        <button
          type="button" ref={trigger} className="btn drop__trigger" disabled={disabled}
          aria-expanded={open} aria-controls={open ? `drop-panel-${runId}` : undefined} onClick={() => setOpen((o) => !o)}
        >
          <Icon name="drop" />
          Drop an item
        </button>
      )}
    </div>
  );
}
