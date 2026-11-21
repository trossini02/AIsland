/**
 * The Live screen's gate for world pushes (bodies, block changes, speech) that come while its island is still loading:
 * held, then run in order once it is loaded. After a failed load nothing more is kept (renderer M3): the screen shows
 * the failure, and a run's pushes would otherwise pile up for as long as it stays open.
 */
export interface LoadGate {
  /** Runs the job now when the island is loaded, keeps it until then, or drops it after a failed load. */
  whenReady(job: () => void): void;
  /** The island is loaded: what was kept runs, in order. */
  open(): void;
  /** The island couldn't be loaded: what was kept is let go. */
  fail(): void;
  readonly ready: boolean;
  /** How many jobs are kept (tests). */
  readonly waiting: number;
}

export function loadGate(): LoadGate {
  let state: 'loading' | 'ready' | 'failed' = 'loading';
  let held: (() => void)[] = [];
  return {
    whenReady(job) {
      if (state === 'ready') job();
      else if (state === 'loading') held.push(job);
    },
    open() {
      state = 'ready';
      const jobs = held;
      held = [];
      for (const job of jobs) job();
    },
    fail() {
      state = 'failed';
      held = [];
    },
    get ready() { return state === 'ready'; },
    get waiting() { return held.length; },
  };
}
