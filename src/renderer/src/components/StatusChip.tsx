import type { RunMeta } from '../../../shared/events';

const LABEL: Record<RunMeta['status'], string> = { running: 'Running', paused: 'Paused', stopped: 'Stopped', finished: 'Finished' };

/** A run's status in one word, on a tint that matches it. */
export function StatusChip({ status }: { status: RunMeta['status'] }) {
  return <span className={`chip chip--${status}`}>{LABEL[status]}</span>;
}
