import { useId, useState } from 'react';
import { errorText } from '../api';

/**
 * The welcome's words (Task 8.1). Task 8.5 (Taste): its title names what it holds, with a noun and a figure, instead of a
 * greeting; what the app is sits in the Runs page's lead, above it.
 */
export const WELCOME_TITLE = 'Your first run in three steps';
export const WELCOME_STEPS = [
  '1. Add a key, or start Ollama, in Settings.',
  '2. Build a world and choose your agents in New run.',
  '3. Watch them live, then read the report.',
] as const;

/**
 * The first-run welcome on Home (Task 8.1): three steps in the order the owner takes them, a way into the first two, and
 * "Got it", which saves that it was seen (`welcomeSeen`) so it never shows again. Each step's number is set as a figure,
 * like the run list's day numerals; the words stay exactly the brief's.
 */
export function Welcome({ onSettings, onNewRun, onExample, onDismiss }: {
  /** `onNewRun`: none while the run list is empty, whose own New run is right under it (audit P2-6: one way, not three). */
  onSettings: () => void; onNewRun?: () => void;
  /** Opens the example run's report (U-C2), for someone with no key yet; none when the app has no example run. */
  onExample?: () => void;
  /** Saves `welcomeSeen`; the welcome goes once it is saved. */
  onDismiss: () => Promise<void>;
}) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const dismiss = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await onDismiss();
    } catch (e) {
      setProblem(`Couldn't save that, so the welcome will show again next time. ${errorText(e)}`);
      setBusy(false);
    }
  };
  return (
    <section className="welcome" aria-labelledby={titleId} data-testid="welcome">
      <h3 className="welcome__title" id={titleId}>{WELCOME_TITLE}</h3>
      <ol className="welcome__steps">
        {WELCOME_STEPS.map((step) => {
          const [num, ...words] = step.split(' ');
          return (
            <li key={step} className="welcome__step">
              <span className="welcome__num">{num}</span> <span className="welcome__words">{words.join(' ')}</span>
            </li>
          );
        })}
      </ol>
      {onExample && (
        <p className="welcome__example">
          No key yet? <button type="button" className="link-button" onClick={onExample}>Open the example run</button>: a whole
          report and replay, recorded with AIsland.
        </p>
      )}
      <div className="welcome__actions">
        <button type="button" className="btn btn--small" onClick={onSettings}>Open Settings</button>
        {onNewRun && <button type="button" className="btn btn--small" onClick={onNewRun}>Start a run</button>}
        <button type="button" className="btn btn--small btn--quiet welcome__done" disabled={busy} onClick={() => void dismiss()}>Got it</button>
      </div>
      {problem && <p className="note note--error" role="alert">{problem}</p>}
    </section>
  );
}
