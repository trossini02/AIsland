import { DAWN_HOUR } from '../../../sim/clock';
import { easeInOut } from './easing';

/**
 * How long the light takes to sweep from the night to dawn when the night is skipped (Ruling ME, the owner's "about 2 s"):
 * real time, whatever the island's speed. Reduced motion skips it.
 */
export const NIGHT_SWEEP_MS = 2000;

const wrap = (h: number): number => ((h % 24) + 24) % 24;

/**
 * The hour the light shows `p` (0..1) of the way from `from` to `to`: always forward, through midnight when it must (21 to 6
 * passes 0, never noon), on the strong ease-in-out, so the dark hours rush by and the dawn comes on gently.
 */
export function sweepHour(from: number, to: number, p: number): number {
  const k = p <= 0 ? 0 : p >= 1 ? 1 : easeInOut(p);              // exactly its ends: the clock's own hours
  return wrap(from + wrap(to - from) * k);
}

/** The short way round the clock from `from` to `to`, in hours: −12 to 12. */
const shortWay = (from: number, to: number): number => {
  const d = wrap(to - from);
  return d > 12 ? d - 24 : d;
};

/**
 * One leg of the light's way (fix round 1): from the hour `from`, by the sweep's clock started at `at` (ms), of which the
 * part up to `k0` (eased) had gone when the leg began. `forward`: round the clock forward (the first leg, to dawn);
 * otherwise the short way, so a night cut short brings the light back rather than on round the day.
 */
interface Leg { from: number; at: number; k0: number; forward: boolean }

/**
 * The light while the night is skipped (Ruling ME), as a 3D view draws it. When the night starts passing, the light sweeps
 * from the hour it shows to dawn over `durationMs` (0: at once), whatever the clock says meanwhile, and holds dawn while
 * the night still passes. Once it has passed the sweep ends on the clock's hour (dawn, or the hour a zombie or a reset cut
 * the night short at): it turns there from the light shown, never jumping, in what is left of the sweep's time (a fresh
 * sweep's time once dawn was reached), and then the light follows the clock again. A seek (`instant`) ends it at once.
 */
export class NightSweep {
  private leg: Leg | null = null;
  private passing = false;
  private clock: number | null = null;
  /** The hour last handed out, so a held dawn isn't drawn again each frame. */
  private drawn: number | null = null;

  constructor(private readonly durationMs: number) {}

  /**
   * The island clock's hour and whether the night is passing, at real time `nowMs`; `instant`: a seek, which ends any
   * sweep. True when the light follows the clock (draw this hour now); false while a sweep draws it (see `frame`).
   */
  clockAt(hour: number, passing: boolean, nowMs: number, instant = false): boolean {
    if (instant) this.leg = null;
    else if (passing !== this.passing && this.leg) this.leg = this.turn(nowMs, passing, hour);
    else if (passing && !this.passing) {
      this.leg = { from: this.clock ?? hour, at: nowMs, k0: 0, forward: true };
      this.drawn = null;
    }
    this.passing = passing;
    this.clock = hour;
    return this.leg === null;
  }

  /**
   * The hour to draw on this frame while a sweep is on, and the clock's on the frame it ends; null when there is nothing new
   * to draw (no sweep, or dawn already drawn while the night still passes).
   */
  frame(nowMs: number): number | null {
    const leg = this.leg;
    if (!leg || this.clock === null) return null;
    let hour: number;
    if (this.progress(leg, nowMs) >= 1 && !this.passing) {
      this.leg = null;
      hour = this.clock;
    } else {
      hour = this.hourOf(leg, nowMs, this.passing ? DAWN_HOUR : this.clock);
    }
    if (hour === this.drawn) return null;
    this.drawn = hour;
    return hour;
  }

  /**
   * The night starts or stops passing while a sweep is on: a new leg from the light shown now to the new end, in the time
   * the sweep has left (its own pace goes on), or a whole sweep's time once it had ended; none when it is there already.
   */
  private turn(nowMs: number, passing: boolean, hour: number): Leg | null {
    const leg = this.leg!;
    const shown = this.hourOf(leg, nowMs, this.passing ? DAWN_HOUR : this.clock!);
    const to = passing ? DAWN_HOUR : hour;
    const p = this.progress(leg, nowMs);
    if (p < 1) return { from: shown, at: leg.at, k0: this.eased(p), forward: false };
    return Math.abs(shortWay(shown, to)) < 1e-9 ? null : { from: shown, at: nowMs, k0: 0, forward: false };
  }

  /** How far the sweep's time has gone on `leg`: 0 to 1 (1 at once with no duration). */
  private progress(leg: Leg, nowMs: number): number {
    return this.durationMs > 0 ? Math.min(1, Math.max(0, (nowMs - leg.at) / this.durationMs)) : 1;
  }

  private eased(p: number): number {
    return p <= 0 ? 0 : p >= 1 ? 1 : easeInOut(p);
  }

  /** The hour on `leg` at `nowMs`, heading for `to`. */
  private hourOf(leg: Leg, nowMs: number, to: number): number {
    const k = this.eased(this.progress(leg, nowMs));
    const part = leg.k0 >= 1 ? 1 : Math.max(0, (k - leg.k0) / (1 - leg.k0));
    const way = leg.forward ? wrap(to - leg.from) : shortWay(leg.from, to);
    return wrap(leg.from + way * part);
  }
}
