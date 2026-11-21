import type { LiveState } from '../../../shared/live';

/** What the screen does for a night it has just learned of (Task 2.8, Ruling NF). */
export interface SeenSkip {
  /** Show "The night passes…" for at least the sweep's time. */
  banner: true;
  /** The hour to start the light's sweep from; null when the sweep is on already (the push said the night was passing). */
  sweepFromHour: number | null;
}

/**
 * Notices a skipped night the live pushes may have swallowed (Task 2.8): pushes reach the screen at most twice a second, so
 * a night skipped in 8 to 130 ms can pass between two of them with `nightPassing` never seen. `LiveState.lastNightSkip`
 * stays in every later push; a new `seq` is a new night. The first push seen is the baseline: a night from before the
 * screen opened is not shown again.
 */
export class NightSkipSeen {
  private seq: number | null = null;
  private passing = false;

  push(state: Pick<LiveState, 'nightPassing' | 'lastNightSkip'>): SeenSkip | null {
    const last = state.lastNightSkip;
    const wasPassing = this.passing;
    this.passing = state.nightPassing === true;
    const seq = last?.seq ?? 0;
    const baseline = this.seq === null;
    const isNew = !baseline && seq > this.seq!;
    this.seq = seq;
    if (!isNew || !last) return null;
    return { banner: true, sweepFromHour: wasPassing ? null : last.fromHour };
  }
}
