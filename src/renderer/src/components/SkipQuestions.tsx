import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api';
import { BusyLabel } from './BusyLabel';

/**
 * "Skip the questions" (Ruling IZ): ends the memory check at once, so the owner is never held by a slow model. What was
 * answered stays; the rest is "No answer", and the report opens. `takeFocus`: it takes focus as it appears (in the Stop
 * dialog, whose buttons are off by then). `onSkipped`: the skip went through (the report reads itself again, Bug check
 * 2026-11-14 F2).
 */
export function SkipQuestions({ runId, takeFocus = false, onSkipped }: { runId: string; takeFocus?: boolean; onSkipped?: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [skipping, setSkipping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { if (takeFocus) ref.current?.focus(); }, [takeFocus]);
  const skip = async (): Promise<void> => {
    setSkipping(true); setProblem(null);
    try {
      await api.runs.skipInterview(runId);
      onSkipped?.();
    } catch (e) { setProblem(errorText(e)); setSkipping(false); }
  };
  return (
    <div className="skip-questions">
      <button type="button" ref={ref} className="btn btn--small" aria-disabled={skipping} onClick={() => { if (!skipping) void skip(); }}>
        <BusyLabel busy={skipping} idle="Skip the questions" working="Skipping…" />
      </button>
      {problem && <p className="note note--error" role="alert">{problem}</p>}
    </div>
  );
}
