import type { LiveState } from '../../../shared/live';
import { ConfirmDialog } from './ConfirmDialog';
import { SkipQuestions } from './SkipQuestions';

/**
 * The Live screen's "Stop this run?" dialog. `stopping`: the owner pressed Stop run, and the agents are now being asked
 * (the dialog stays, busy, until the report opens). `interviewAtEnd`: "Memory check at the end" is on (Task 8.0f).
 *
 * Bug check 2026-11-14 F3: once the run has stopped, by this Stop or by finishing underneath the open dialog, it no longer
 * asks. It says the run has stopped or finished, has no "Keep running", stays busy while the agents answer, and offers
 * their Skip (the banner that has it is hidden while the dialog is open).
 */
export function StopDialog({ runId, status, interviewing, interviewAtEnd, stopping, busy, onConfirm, onCancel }: {
  runId: string; status: LiveState['status'] | undefined; interviewing: boolean; interviewAtEnd: boolean; stopping: boolean; busy: boolean;
  onConfirm: () => void; onCancel: () => void;
}) {
  const over = stopping || status === 'stopped' || status === 'finished';
  const ended = status === 'finished' ? 'The run has finished' : 'The run has stopped';
  return (
    <ConfirmDialog
      title={over ? ended : 'Stop this run?'} confirmLabel="Stop run" cancelLabel={over ? null : 'Keep running'} danger busy={busy || over}
      working="Stopping…"                          // short, so Stop run keeps its width (audit P2-10); the status line says the rest
      onConfirm={onConfirm} onCancel={onCancel}
    >
      {!over && <p>The agents stop for good and you get the report. A stopped run can&apos;t be started again.</p>}
      {interviewAtEnd && (
        <p className="confirm-status" role="status">
          {over ? 'Each agent is answering a few questions about its time here; the report opens when they’re done. You can skip the questions.'
            : 'First, each agent answers a few questions about its time here (the memory check).'}
        </p>
      )}
      {over && (stopping || interviewing) && <SkipQuestions runId={runId} takeFocus />}
    </ConfirmDialog>
  );
}
