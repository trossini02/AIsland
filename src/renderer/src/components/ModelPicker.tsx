import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import type { ModelInfo } from '../../../shared/agentTypes';
import type { ProviderId } from '../../../shared/config';
import { api, errorText } from '../api';
import { formatPrice } from '../format';
import { ollamaHelp } from '../keyNote';
import { checkModelsAgain, checkedAgainNote, modelListTry, onCheckAgain } from '../modelLists';
import { BusyLabel } from './BusyLabel';
import { HelpTip } from './HelpTip';

const SHOWN = 80;

type Loaded = { provider: ProviderId; models: ModelInfo[]; error: string | null };

const priceText = (provider: ProviderId, m: ModelInfo, long: boolean): string =>
  provider === 'ollama' ? (long ? 'free (runs on this computer)' : 'free') : formatPrice(m.price);

/**
 * A searchable list of the models a provider offers, each with its price. A list that didn't load says why under the field
 * at rest, with Check again (audit P1-3), unless `quiet` (the card already says what to do: a key to add in Settings).
 */
export function ModelPicker({ provider, value, onChange, label = 'Model', help, field, quiet = false, onError }: {
  provider: ProviderId; value: string; onChange: (model: string) => void; label?: string;
  /** A help tip beside the label (Task 8.1). */
  help?: string;
  /** The field's name for New run's Start reasons (`data-field`), which focus it. */
  field?: string;
  quiet?: boolean;
  /** Hears the list's error once it is known, and null while it loads or once it loaded (New run's Start reason). */
  onError?: (error: string | null) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Check again asks for the list once more: pressed under any list of this provider, every one of them asks (review M8). */
  const attempt = useSyncExternalStore(onCheckAgain, () => modelListTry(provider), () => modelListTry(provider));
  /**
   * This list's own Check again is waiting for its answer (review I2): the warning, and the button with focus, stay where
   * they are meanwhile, and `said` reads out how it went ("Checking…", then the answer), never silence.
   */
  const [checking, setChecking] = useState(false);
  const [said, setSaid] = useState('');
  const pressed = useRef(false);
  const againRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const warnId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputId = useId();
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let alive = true;
    const answered = (next: Loaded): void => {
      if (!alive) return;
      if (pressed.current) {
        pressed.current = false;
        setChecking(false);
        setSaid(checkedAgainNote(next.error));
        // The list loaded, so the warning and its button go: focus moves on to the Model field, never to the page.
        if (next.error === null && document.activeElement === againRef.current) inputRef.current?.focus();
      }
      setLoaded(next);
    };
    api.models.list(provider)
      .then((r) => answered({ provider, models: r.models, error: r.ok ? null : (r.error ?? "Couldn't load the model list.") }))
      .catch((e: unknown) => answered({ provider, models: [], error: errorText(e) }));
    return () => { alive = false; };
  }, [provider, attempt]);
  useEffect(() => { pressed.current = false; setChecking(false); setSaid(''); }, [provider]);
  const checkAgain = (): void => {
    if (checking) return;
    pressed.current = true;
    setChecking(true);
    setSaid('Checking…');
    checkModelsAgain(provider);
  };

  const ready = loaded?.provider === provider ? loaded : null;
  const heard = useRef(onError);
  heard.current = onError;
  const error = ready?.error ?? null;
  useEffect(() => { heard.current?.(error); }, [error]);
  const models = ready?.models ?? [];
  const chosen = models.find((m) => m.id === value);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q === '' ? models : models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
  }, [models, query]);
  const shown = matches.slice(0, SHOWN);

  useEffect(() => { setActive(0); }, [query, provider]);
  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const pick = (m: ModelInfo): void => { onChange(m.id); setOpen(false); setQuery(''); };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, shown.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter' && open && shown[active]) { e.preventDefault(); pick(shown[active]); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); setQuery(''); }
  };

  const status = ready === null ? 'Loading models…' : ready.error ?? (models.length === 0 ? 'No models found.' : null);
  const fieldText = open ? query : (chosen?.name ?? value);

  return (
    <div className="picker">
      {help ? (
        <div className="label-row">
          <label className="label" htmlFor={inputId}>{label}</label>
          <HelpTip topic={label} text={help} />
        </div>
      ) : <label className="label" htmlFor={inputId}>{label}</label>}
      <input
        id={inputId} ref={inputRef} className="input picker__input" role="combobox" aria-expanded={open} aria-controls={listId} data-field={field}
        aria-describedby={error && !quiet ? warnId : undefined}
        aria-autocomplete="list" aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
        autoComplete="off" spellCheck={false}
        placeholder={provider === 'ollama' ? 'Search your installed models…' : 'Search models…'}
        value={fieldText}
        onFocus={() => setOpen(true)}
        onBlur={() => { setOpen(false); setQuery(''); }}
        onClick={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onKeyDown={onKeyDown}
      />
      <p className="picker__price">{chosen ? priceText(provider, chosen, true) : ' '}</p>
      {error && !quiet && (
        <div className="picker__warn">
          <p className="note--warn" id={warnId}>{ollamaHelp(error, 'Check again')}</p>
          <button type="button" ref={againRef} className="btn btn--small" aria-disabled={checking || undefined} onClick={checkAgain}>
            <BusyLabel busy={checking} idle="Check again" working="Checking…" />
          </button>
          {/* There while the warning is, so each answer is read out, even one that changes nothing on screen. */}
          <p className={said === 'Checking…' ? 'sr-only' : 'help picker__said'} role="status">{said}</p>
        </div>
      )}
      {open && (
        <div className="picker__pop">
          {/* An error is said under the field at rest (audit P1-3); the open list repeats it, without a second alert. */}
          {status && <p className="picker__status" role={ready?.error ? undefined : 'status'}>{status}</p>}
          {/* Never a Tab stop, though it scrolls, and a press on it keeps focus in the field (Bug check 2026-11-14 M1). */}
          <ul id={listId} ref={listRef} className="picker__list" role="listbox" aria-label={label} tabIndex={-1} onMouseDown={(e) => e.preventDefault()}>
            {shown.map((m, i) => (
              <li
                key={m.id} id={`${listId}-${i}`} role="option" aria-selected={m.id === value}
                className={`picker__option${i === active ? ' is-active' : ''}`}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)}
                onMouseMove={() => setActive(i)}
              >
                <span className="picker__name">{m.name}</span>
                <span className="picker__cost">{priceText(provider, m, false)}</span>
              </li>
            ))}
          </ul>
          {matches.length > SHOWN && <p className="picker__status">Showing {SHOWN} of {matches.length}. Type to narrow the list.</p>}
        </div>
      )}
    </div>
  );
}
