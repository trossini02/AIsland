import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorText } from '../api';
import { fromRows, readPrice, toRows, type PriceRow } from '../screens/priceTable';
import { BusyLabel } from './BusyLabel';

type Field = 'input' | 'output' | 'cacheRead';
/** A row with a stable key, so removing one never moves another row's typing. */
type Row = PriceRow & { uid: number };
const FIELDS: { key: Field; head: string; label: string }[] = [
  { key: 'input', head: 'Input', label: 'input price' },
  { key: 'output', head: 'Output', label: 'output price' },
  { key: 'cacheRead', head: 'Cached input', label: 'cached input price' },
];

const badPrice = (s: string, optional: boolean): boolean => (s.trim() === '' ? !optional : readPrice(s) === null);

/** The owner's OpenAI price table: dollars per million tokens, checked here and again by the app before it is saved. */
export function PriceTableEditor() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const nextUid = useRef(0);
  const keyed = (list: PriceRow[]): Row[] => list.map((r) => ({ ...r, uid: nextUid.current++ }));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  // Bug check 2026-11-14 M2: a removed row's Remove is gone, so focus goes on to the next row's Remove, or to Add a model.
  const removeButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const addRef = useRef<HTMLButtonElement>(null);
  const focusRow = useRef<number | null>(null);
  useEffect(() => {
    const i = focusRow.current;
    if (i === null) return;
    focusRow.current = null;
    (removeButtons.current[i] ?? addRef.current)?.focus();
  });

  useEffect(() => {
    let alive = true;
    api.prices.getOpenAI()
      .then((t) => { if (alive) setRows(keyed(toRows(t))); })
      .catch((e: unknown) => { if (alive) setNote({ ok: false, text: errorText(e) }); });
    return () => { alive = false; };
  }, []);

  const edit = (uid: number, change: Partial<PriceRow>): void => {
    setRows((r) => r && r.map((row) => (row.uid === uid ? { ...row, ...change } : row)));
    setNote(null);
  };

  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!rows) return;
    setTried(true);
    const checked = fromRows(rows);
    if (!checked.ok) { setNote({ ok: false, text: checked.problems.join(' ') }); return; }
    setSaving(true);
    setNote(null);
    try {
      await api.prices.setOpenAI(checked.table);
      setRows(keyed(toRows(checked.table)));
      setTried(false);
      setNote({ ok: true, text: 'Prices saved.' });
    } catch (err) {
      setNote({ ok: false, text: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="prices">
      <summary>Edit the price table</summary>
      <p className="help">
        AIsland works out what OpenAI models cost from this table, in dollars per million tokens. Check it against OpenAI&apos;s
        price page now and then. Leave Cached input empty when there is no cached price: cached tokens then cost the input price.
      </p>
      {rows === null && !note && <p className="muted">Loading the prices…</p>}
      {rows && (
        <form onSubmit={(e) => void save(e)} noValidate>
          <table className="data-table prices__table">
            <thead>
              <tr>
                <th scope="col">Model</th>
                {FIELDS.map((f) => <th key={f.key} scope="col" className="num">{f.head}</th>)}
                <th scope="col"><span className="sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const name = r.model.trim() || `Row ${i + 1}`;
                return (
                  <tr key={r.uid}>
                    <td>
                      <input
                        className="input input--fill prices__model" aria-label={`Row ${i + 1} model name`} value={r.model} spellCheck={false} autoComplete="off"
                        aria-invalid={tried && r.model.trim() === '' ? true : undefined}
                        onChange={(e) => edit(r.uid, { model: e.target.value })}
                      />
                    </td>
                    {FIELDS.map((f) => (
                      <td key={f.key} className="num">
                        <input
                          className="input input--fill num-input prices__num" aria-label={`${name} ${f.label}`} inputMode="decimal" autoComplete="off"
                          value={r[f.key]} placeholder={f.key === 'cacheRead' ? 'none' : undefined}
                          aria-invalid={tried && badPrice(r[f.key], f.key === 'cacheRead') ? true : undefined}
                          onChange={(e) => edit(r.uid, { [f.key]: e.target.value })}
                        />
                      </td>
                    ))}
                    <td>
                      <button
                        type="button" ref={(el) => { removeButtons.current[i] = el; }} className="btn btn--small btn--quiet" aria-label={`Remove ${name}`}
                        onClick={() => { focusRow.current = i; setRows(rows.filter((x) => x.uid !== r.uid)); }}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="prices__actions">
            <button type="button" ref={addRef} className="btn" onClick={() => setRows([...rows, ...keyed([{ model: '', input: '', output: '', cacheRead: '', reasoning: null }])])}>
              Add a model
            </button>
            <button type="submit" className="btn btn--primary" disabled={saving}><BusyLabel busy={saving} idle="Save prices" working="Saving…" /></button>
          </div>
        </form>
      )}
      {note && (
        <p data-testid="prices-note" className={`note ${note.ok ? 'note--ok' : 'note--error'}`} role={note.ok ? 'status' : 'alert'}>{note.text}</p>
      )}
    </details>
  );
}
