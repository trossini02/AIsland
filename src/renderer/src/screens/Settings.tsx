import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ProviderId } from '../../../shared/config';
import { api, errorText } from '../api';
import { BusyLabel } from '../components/BusyLabel';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PriceTableEditor } from '../components/PriceTableEditor';
import { ollamaHelp, savedNote, type Note } from '../keyNote';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Keys and addresses. A saved key is never shown again: the renderer only ever learns "Saved" or "Not set". */
export function Settings() {
  return (
    <section className="settings">
      <div className="page-head">
        <h2 className="page-title" tabIndex={-1}>Settings</h2>
      </div>
      <KeyRow
        provider="openrouter" name="OpenRouter" site="openrouter.ai"
        help="OpenRouter connects AIsland to cloud AI models, and it charges for what they use. Your key is stored encrypted on this computer and only ever sent to OpenRouter."
      />
      <KeyRow
        provider="anthropic" name="Anthropic" site="platform.claude.com"
        help="An Anthropic key lets agents use Claude models directly, and Anthropic charges for what they use. Your key is stored encrypted on this computer and only ever sent to Anthropic."
      />
      <KeyRow
        provider="openai" name="OpenAI" site="platform.openai.com"
        help="An OpenAI key lets agents use OpenAI models directly, and OpenAI charges for what they use. Your key is stored encrypted on this computer and only ever sent to OpenAI."
      >
        <PriceTableEditor />
      </KeyRow>
      <OllamaAddress />
    </section>
  );
}

/**
 * One provider's key: paste, Save, Test, and Remove key once saved (renderer M5). The status is all it ever shows of a saved
 * key. Its help links to the provider's own key page (audit P1-7), and a Save runs the free Test at once, so a key the
 * provider refuses shows here, not when a run won't start.
 */
function KeyRow({ provider, name, site, help, children }: { provider: ProviderId; name: string; site: string; help: string; children?: ReactNode }) {
  const [saved, setSaved] = useState<boolean | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null);
  /** The free check after a Save is on its way: Save and Remove stay pressable meanwhile. */
  const [checking, setChecking] = useState(false);
  /** Counts saves and removals, so a check that answers after the next one is dropped. */
  const turn = useRef(0);
  /** The owner asked to remove the saved key: the question is open. */
  const [removing, setRemoving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [linkFailed, setLinkFailed] = useState(false);
  const inputId = `${provider}-key`;
  const noteId = `${provider}-note`;
  const testHintId = `${provider}-test-hint`;

  useEffect(() => {
    let alive = true;
    api.keys.status()
      .then((s) => { if (alive) setSaved(s[provider]); })
      .catch((e: unknown) => { if (alive) setNote({ ok: false, text: errorText(e) }); });
    return () => { alive = false; };
  }, [provider]);

  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy('save');
    setNote(null);
    try {
      const r = await api.keys.set(provider, key);
      if (r.ok) {
        setKey('');
        setSaved(true);
        void checkSaved(++turn.current);
      } else {
        setNote({ ok: false, text: r.error ?? "The key wasn't saved. Try again." });
      }
    } catch (err) {
      setNote({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  /** The free check after a Save: "Saved. OpenRouter accepted it." or "Saved, but …". */
  const checkSaved = async (mine: number): Promise<void> => {
    setChecking(true);
    setNote({ ok: true, text: `Saved. Checking it with ${name}…` });
    let next: Note;
    try {
      next = savedNote(name, await api.keys.test(provider));
    } catch (err) {
      next = { ok: false, text: `Saved, but it couldn't be checked: ${errorText(err)}` };
    }
    if (mine !== turn.current) return;
    setNote(next);
    setChecking(false);
  };

  const test = async (): Promise<void> => {
    if (!saved || checking) return;                      // nothing to test yet (the hint under it says so, audit P2-7), or a check is on its way
    setBusy('test');
    setNote(null);
    try {
      const r = await api.keys.test(provider);
      setNote({ ok: r.ok, text: r.message });
    } catch (err) {
      setNote({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (): Promise<void> => {
    setBusy('remove');
    turn.current++;
    setChecking(false);
    setNote(null);
    try {
      await api.keys.clear(provider);
      setSaved(false);
    } catch (err) {
      setNote({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
      setRemoving(false);
    }
  };

  return (
    <div className="setting">
      <form className="setting__entry" onSubmit={(e) => void save(e)} aria-labelledby={`${provider}-title`}>
        <div className="setting__about">
          <h3 className="setting__title" id={`${provider}-title`}>{name}</h3>
          <p className="help">{help}</p>
          <p className="help setting__link-row">
            <button
              type="button" className="link-button" aria-describedby={linkFailed ? `${provider}-link-failed` : undefined}
              onClick={() => { setLinkFailed(false); api.keys.openPage(provider).catch(() => setLinkFailed(true)); }}
            >
              Get a key at {site}
            </button>
            <span className="sr-only"> (opens in your browser)</span>
          </p>
          {linkFailed && <p className="note note--error" id={`${provider}-link-failed`} role="alert">Your browser didn&apos;t open. Go to {site} to make a key.</p>}
        </div>
        <div className="setting__body">
          <label className="label" htmlFor={inputId}>{name} key</label>
          <div className="field-row">
            <input
              id={inputId} name={inputId} className="input" type="password" autoComplete="off" spellCheck={false}
              placeholder={saved ? 'Paste a new key to replace it…' : 'Paste your key…'}
              value={key} onChange={(e) => setKey(e.target.value)}
              aria-describedby={note ? noteId : undefined} aria-invalid={note && !note.ok && !note.text.startsWith('Saved') ? true : undefined}
            />
            <button type="submit" className="btn btn--primary" disabled={busy !== null}>Save</button>
            {/* With no key saved there is nothing to test: off, with the reason under the row (audit P2-7). */}
            <button
              type="button" className="btn" disabled={busy !== null} aria-disabled={saved === false || checking || undefined}
              aria-describedby={saved === false ? testHintId : undefined} onClick={() => void test()}
            >
              <BusyLabel busy={busy === 'test' || checking} idle="Test" working="Testing…" />
            </button>
            {saved && (
              <button type="button" className="btn btn--quiet" disabled={busy !== null} onClick={() => setRemoving(true)}>Remove key</button>
            )}
          </div>
          <p className="setting__status" aria-live="polite">
            {saved !== null && (
              <>
                <span className="sr-only">Key: </span>
                <span data-testid={`${provider}-status`} className={`chip ${saved ? 'chip--saved' : 'chip--unset'}`}>{saved ? 'Saved' : 'Not set'}</span>
              </>
            )}
          </p>
          {saved === false && <p className="help" id={testHintId}>Save a key first, then Test checks it with {name}.</p>}
          {note && <p id={noteId} className={`note ${note.ok ? 'note--ok' : 'note--error'}`} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
        </div>
      </form>
      {children && <div className="setting__more">{children}</div>}
      {removing && (
        <ConfirmDialog
          title={`Remove the ${name} key?`} confirmLabel="Remove key" cancelLabel="Keep it" danger busy={busy === 'remove'}
          working="Removing…" onConfirm={() => { void remove(); }} onCancel={() => setRemoving(false)}
        >
          <p>AIsland forgets it on this computer. Runs with a {name} agent can&apos;t start or go on until you paste a key again.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function OllamaAddress() {
  const [url, setUrl] = useState('');
  const [stored, setStored] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<Note | null>(null);

  useEffect(() => {
    let alive = true;
    api.settings.get()
      .then((s) => { if (alive) { setStored(s.ollamaUrl); setUrl(s.ollamaUrl); } })
      .catch((e: unknown) => { if (alive) setResult({ ok: false, text: errorText(e) }); });
    return () => { alive = false; };
  }, []);

  // Check saves a changed address first, then asks Ollama for its models.
  const check = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setChecking(true);
    setResult(null);
    try {
      if (url.trim() !== stored) {
        const s = await api.settings.set({ ollamaUrl: url });
        setStored(s.ollamaUrl);
        setUrl(s.ollamaUrl);
      }
      const r = await api.models.list('ollama');
      setResult(r.ok
        ? { ok: true, text: `Ollama is running: ${plural(r.models.length, 'model', 'models')} installed.` }
        : { ok: false, text: ollamaHelp(r.error ?? "Couldn't reach Ollama.", 'Check') });
    } catch (err) {
      setResult({ ok: false, text: errorText(err) });
    } finally {
      setChecking(false);
    }
  };

  return (
    <form className="setting setting__entry" onSubmit={(e) => void check(e)}>
      <div className="setting__about">
        <h3 className="setting__title">Ollama</h3>
        <p className="help">
          Ollama runs AI models on this computer, for free. AIsland talks to it at this address. Check saves the address and
          looks for your installed models.
        </p>
      </div>
      <div className="setting__body">
        <label className="label" htmlFor="ollama-url">Ollama address</label>
        <div className="field-row">
          <input
            id="ollama-url" name="ollama-url" className="input" type="text" inputMode="url" autoComplete="off" spellCheck={false}
            value={url} onChange={(e) => setUrl(e.target.value)}
          />
          <button type="submit" className="btn" disabled={checking || stored === null}><BusyLabel busy={checking} idle="Check" working="Checking…" /></button>
        </div>
        {result && (
          <p data-testid="ollama-result" className={`note ${result.ok ? 'note--ok' : 'note--error'}`} role={result.ok ? 'status' : 'alert'}>
            {result.text}
          </p>
        )}
      </div>
    </form>
  );
}
