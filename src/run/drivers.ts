/** Island seconds per tick. */
export const DT = 0.1;

/** Calls `tick` over and over until stopped. */
export interface Driver { start(tick: (dt: number) => Promise<void>): void; stop(): void }

const logTickError = (error: unknown): void => console.error('Run tick failed:', error);

/** The most real time a late or slow tick is made up for at once (so a stall never turns into a burst). */
const MAX_CATCH_UP_S = 0.25;
/** A long catch-up batch lets I/O and timers in (a macrotask) after this many ticks. */
const YIELD_EVERY = 50;

const macrotask = (): Promise<void> => new Promise((r) => setImmediate(r));

/**
 * Ticks DT for every DT/speed of real time. Timers fire late (Windows wakes a short interval only about
 * every 15.6 ms), so each wake-up runs as many ticks as the real time that passed calls for, up to a
 * quarter of a second's worth, letting other work in every 50 ticks. A tick that is still running makes
 * the next wake-up wait. A batch belongs to one start(): after stop(), even a quick start() again,
 * it runs no further tick.
 */
export class RealtimeDriver implements Driver {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private generation = 0;

  constructor(private readonly speed = 1, private readonly now: () => number = () => performance.now()) {}

  start(tick: (dt: number) => Promise<void>): void {
    this.stop();
    const mine = this.generation;
    let last = this.now();
    let owed = 0;                                       // island seconds the clock is behind real time
    const cap = Math.max(DT, MAX_CATCH_UP_S * this.speed);
    this.timer = setInterval(() => {
      const t = this.now();
      owed = Math.min(owed + ((t - last) / 1000) * this.speed, cap);
      last = t;
      if (this.busy || owed < DT - 1e-9) return;
      const n = Math.floor(owed / DT + 1e-9);
      owed -= n * DT;
      this.busy = true;
      void (async () => {
        for (let i = 0; i < n && this.generation === mine; i++) {
          if (i > 0 && i % YIELD_EVERY === 0) await macrotask();
          if (this.generation === mine) await tick(DT);
        }
      })().catch(logTickError).finally(() => { this.busy = false; });
    }, 100 / this.speed);
  }

  stop(): void {
    this.generation++;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Ticks back to back (headless runs), letting I/O in with setImmediate every 100 ticks. */
export class FastDriver implements Driver {
  private generation = 0;

  start(tick: (dt: number) => Promise<void>): void {
    const mine = ++this.generation;
    void (async () => {
      for (let n = 1; this.generation === mine; n++) {
        await tick(DT).catch(logTickError);
        if (n % 100 === 0) await new Promise((r) => setImmediate(r));
      }
    })();
  }

  stop(): void { this.generation++; }
}
