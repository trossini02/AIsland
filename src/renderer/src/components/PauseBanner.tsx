import { useState } from 'react';
import type { LiveState } from '../../../shared/live';
import { api, errorText } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { formatUsd } from '../format';

const HEADLINE: Record<string, string> = {
  spending_limit: 'Paused: you reached your spending limit',
  auth: 'Paused: an AI provider turned down its key',
  credits: 'Paused: an AI provider is out of credits',
  crash_resume: 'AIsland closed during this run',
  provider_down: 'Paused: an AI provider is not answering',
  cost_unknown: 'Paused: the cost of an answer is unknown',
};

/** The pauses Settings can help with (audit P2-24): a key, credits, a provider not answering, a price to add. */
const SETTINGS_HELP: readonly string[] = ['auth', 'credits', 'provider_down', 'cost_unknown'];

/**
 * The new limit the Raise box starts with: twice the old limit, or twice what is spent when that is more (a $0 limit
 * pauses a paid run once it has cost something, final review M5), in whole cents.
 */
export function suggestedLimit(limit: number | null, spent: number): number {
  return Math.ceil(Math.max(limit ?? 0, spent) * 2 * 100 - 1e-6) / 100;
}

/** Why the run stopped by itself, in plain words, with what the owner can do about it. */
export function PauseBanner({ live, onSettings }: { live: LiveState; onSettings: () => void }) {
  const [raising, setRaising] = useState(false);
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The owner asked to go on with no limit (re-review N6): the confirm is open. */
  const [unlimiting, setUnlimiting] = useState(false);
  const reason = live.pauseReason;
  if (live.status !== 'paused' || reason === null || reason === 'user') return null;

  const run = async (job: () => Promise<void>): Promise<void> => {
    setBusy(true); setError(null);
    try { await job(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const resume = (): Promise<void> => run(() => api.runs.resume(live.runId));
  const raise = (): Promise<void> => run(async () => {
    const usd = Number(amount);
    if (!amount.trim() || !Number.isFinite(usd) || usd <= live.costUsd) {
      throw new Error(`Type a limit above what's spent so far (${formatUsd(live.costUsd)}).`);
    }
    await api.runs.setLimit(live.runId, usd);
    await api.runs.resume(live.runId);
    setRaising(false);
  });
  // When the price can't be added (an Anthropic or OpenRouter model), the only way on but Stop (re-review N6).
  // The dialog closes either way (review M6): a failure's words show on the banner, which the dialog would cover.
  const resumeUnlimited = (): Promise<void> => run(async () => {
    try {
      await api.runs.setLimit(live.runId, null);
      await api.runs.resume(live.runId);
    } finally {
      setUnlimiting(false);
    }
  });

  return (
    <>
      <div className="banner pause-banner" role="alert" data-testid="pause-banner">
        <div className="banner__body">
          <p className="banner__title">{HEADLINE[reason] ?? 'Paused'}</p>
          {/* After a close, one line that says where Resume carries on from, not the title again (audit P2-24). */}
          {reason === 'crash_resume'
            ? <p className="banner__text">Resume to carry on from {live.clockLabel}.</p>
            : live.pauseMessage && <p className="banner__text">{live.pauseMessage}</p>}
          {reason === 'cost_unknown' && (
            <p className="banner__text">To go on, add the model&apos;s price in Settings, then press Resume. Otherwise, press Stop.</p>
          )}
          {raising && (
            <form className="pause-banner__raise" onSubmit={(e) => { e.preventDefault(); void raise(); }}>
              <label className="label" htmlFor="new-limit">New spending limit (US$)</label>
              <input
                id="new-limit" className="input" type="number" inputMode="decimal" min="0" step="0.5" autoFocus
                value={amount} onChange={(e) => setAmount(e.target.value)}
              />
              <button type="submit" className="btn btn--primary" disabled={busy}>Raise and resume</button>
              <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => setRaising(false)}>Cancel</button>
            </form>
          )}
          {error && <p className="note note--error" role="alert">{error}</p>}
        </div>
        {!raising && (
          <div className="pause-banner__actions">
            {reason === 'spending_limit' && (
              <button
                type="button" className="btn" disabled={busy}
                onClick={() => { setAmount(String(suggestedLimit(live.spendingLimitUsd, live.costUsd))); setRaising(true); }}
              >
                Raise limit
              </button>
            )}
            {reason === 'cost_unknown' && (
              <button type="button" className="btn" disabled={busy} onClick={() => setUnlimiting(true)}>Resume with no limit</button>
            )}
            {SETTINGS_HELP.includes(reason) && <button type="button" className="btn" onClick={onSettings}>Open Settings</button>}
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => { void resume(); }}>Resume</button>
          </div>
        )}
      </div>
      {unlimiting && (
        <ConfirmDialog
          title="Go on with no spending limit?" confirmLabel="Resume with no limit" cancelLabel="Keep the limit" danger busy={busy}
          working="Resuming…" onConfirm={() => { void resumeUnlimited(); }} onCancel={() => setUnlimiting(false)}
        >
          <p>The run will go on until you stop it, and nothing will pause it for cost. The price of a model in it is unknown, so its cost can&apos;t be counted.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
