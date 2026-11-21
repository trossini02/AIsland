import type { RunConfig } from '../../../shared/config';
import type { Item } from '../../../shared/entities';
import type { Frame, RunEvent } from '../../../shared/events';
import { FX_EVENTS, fxFrom } from '../../../shared/fx';
import type { ReplayData } from '../../../shared/report';
import { SimClock, phaseAt } from '../../../sim/clock';
import type { WorldDelta } from '../../../sim/world';
import type { WorldView } from './WorldView';

/** The part of WorldView a replay drives. */
export type ReplayView = Pick<WorldView, 'load' | 'pushFrame' | 'applyDelta' | 'showSpeech' | 'setClock' | 'queueFx' | 'setHeld'>;

/** Index of the last frame at or before t; -1 when none. Frames are in time order. */
export function frameIndexAt(frames: Frame[], t: number): number {
  let lo = 0, hi = frames.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** The replay window around a highlight: 20 s of island time either side, never before the start or past `end`, the run's end. */
export function replayWindow(t: number, end = Infinity): { t0: number; t1: number } {
  const t0 = Math.max(0, t - 20);
  return { t0, t1: Math.max(t0, Math.min(t + 20, end)) };        // Bug check 2026-11-14 R4: capped at the run's end
}

const EPS = 1e-6;
const noFires = (): WorldDelta['fires'] => ({ started: [], ended: [] });
const emptyDelta = (): WorldDelta => ({ blocks: [], itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: noFires() });

/**
 * Plays a run's stored frames and world changes into a WorldView. Seeking back reloads the base snapshot. Only playing
 * forward shows speech and (Task 5.3) strikes, gestures and shots of fire; a seek or a reload shows none of them, but passes
 * on rescue lifts (Task 5.12), which say where a body is.
 */
export class ReplayPlayer {
  private t: number;
  private eventIdx = 0;
  private frameIdx = -1;
  private isPlaying = false;
  private raf = 0;
  private last = 0;
  private listeners: ((t: number) => void)[] = [];
  private loading: Promise<void>;
  private disposed = false;
  private epoch = 0;
  private reloading = false;
  /** The run's island clock (Task 2.7): the replay is lit by its hour, as the live view is. */
  private readonly clock: SimClock;

  constructor(private readonly view: ReplayView, private readonly data: ReplayData, private readonly config: RunConfig) {
    this.t = data.t0;
    this.clock = new SimClock(config.dayLengthMinutes * 60);
    this.loading = this.reload(data.t0);
  }

  get time(): number { return this.t; }
  get playing(): boolean { return this.isPlaying; }
  /**
   * Island seconds played per real second (launch UX pass): 1 for a highlight's 40 seconds; the whole run's replay plays
   * faster. A step is at most a tenth of a real second, so a window that slept doesn't leap.
   */
  speed = 1;

  ready(): Promise<void> { return this.loading; }
  onTime(cb: (t: number) => void): void { this.listeners.push(cb); }

  play(): void {
    if (this.isPlaying || this.disposed) return;
    // Playing from now (Bug check 2026-11-14 R4), so the times a restart's seek reports are a playing replay's. A pause
    // during that seek wins, and a second play then starts one loop, not two.
    this.isPlaying = true;
    const start = (): void => {
      if (this.disposed || !this.isPlaying || this.raf) return;
      this.last = performance.now();
      const step = (now: number): void => {
        if (!this.isPlaying) return;
        this.advance(this.speed === 1 ? (now - this.last) / 1000 : Math.min(0.1, (now - this.last) / 1000) * this.speed);
        this.last = now;
        if (this.isPlaying) this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    };
    if (this.t >= this.data.t1) void this.seek(this.data.t0).then(start);
    else start();
  }

  pause(): void {
    this.isPlaying = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Stops playback. The caller disposes the WorldView. */
  dispose(): void {
    this.disposed = true;
    this.epoch++;
    this.pause();
    this.listeners = [];
  }

  /** Moves forward by dt seconds of island time; stops at the end. Speech in the step is shown. */
  advance(dt: number): void {
    if (this.disposed || this.reloading) return;               // a reload is in flight: the state below is stale
    let to = Math.min(this.data.t1, this.t + Math.max(0, dt));
    // A skipped night (Task 2.7) passes as it did live: play jumps to its end while the light sweeps there (Ruling ME). One
    // that outlasts the window plays through, so a moment inside it can still be watched.
    const night = this.data.nightSkips?.find((s) => s.from <= to + EPS && s.to > this.t + EPS && s.to <= this.data.t1 + EPS);
    if (night) {
      to = Math.min(this.data.t1, Math.max(to, night.to));
      this.showClock(this.t, true);
    }
    if (to >= this.data.t1) this.pause();                       // first, so the end is reported as stopped (Bug check 2026-11-14 R4)
    this.moveForward(to, true);
  }

  async seek(t: number): Promise<void> {
    await this.loading;
    if (this.disposed) return;
    const to = Math.min(this.data.t1, Math.max(this.data.t0, t));
    if (to < this.t) {
      this.loading = this.reload(to);
      await this.loading;
      return;
    }
    this.moveForward(to, false);
  }

  private async reload(upTo: number): Promise<void> {
    const my = ++this.epoch;
    this.reloading = true;
    const { base } = this.data;
    const agents = base.agents.map((a): Frame['agents'][number] => [a.id, a.pos.x, a.pos.y, a.pos.h, a.facing, a.anim]);
    const frame: Frame = { t: base.t, agents, items: [] };
    try {
      await this.view.load({ config: this.config, edits: base.edits, items: base.items, objects: base.objects, frame, fires: this.data.fires ?? [] });
    } finally {
      if (my === this.epoch) this.reloading = false;
    }
    if (my !== this.epoch || this.disposed) return;
    // What each holds at t0 (Task 5.3), before the window's frames bring their own changes; an old run: nothing.
    this.view.setHeld(this.data.held ?? {});
    this.eventIdx = 0;
    this.frameIdx = -1;
    this.t = base.t;
    this.moveForward(upTo, false);
  }

  private moveForward(to: number, speak: boolean): void {
    const { events, frames } = this.data;
    const fx: RunEvent[] = [];
    while (this.eventIdx < events.length && events[this.eventIdx].t <= to) {
      const e = events[this.eventIdx];
      const shown = speak && e.t > this.t;
      this.applyEvent(e, shown);
      // A rescue lift is where a body is, not an effect: a seek passes it on too, so the body jumps there (Task 5.12 fix round 1).
      if (FX_EVENTS.has(e.type) && (shown || (e.type === 'rescue' && e.t > this.t))) fx.push(e);
      this.eventIdx++;
    }
    const fi = frameIndexAt(frames, to);
    // Every frame in between goes in, in order: each carries the items that moved in it.
    for (let i = this.frameIdx + 1; i <= fi; i++) this.view.pushFrame(frames[i]);
    if (fi > this.frameIdx) this.frameIdx = fi;
    this.showClock(to, false, !speak);                          // a seek or a reload: the light is there at once
    // After the frames, so a frame that jumps the picture's clock can't drop them (one batch: a shot marks its hit).
    const effects = fx.length ? fxFrom(fx) : [];
    if (effects.length) this.view.queueFx(effects);
    this.t = to;
    for (const cb of this.listeners) cb(to);
  }

  /**
   * Lights the island as at island time `t` (Task 2.7); `passing`: a skipped night starts to pass there; `instant`: a seek,
   * which ends any sweep of the light (fix round 1), so going back just after a jump never sweeps round the day.
   */
  private showClock(t: number, passing: boolean, instant = false): void {
    const hour = this.clock.hourOfDay(t);
    this.view.setClock(hour, phaseAt(hour), passing, instant);
  }

  private applyEvent(e: RunEvent, speak: boolean): void {
    if (e.type === 'block') {
      this.view.applyDelta({ ...emptyDelta(), blocks: [[e.cell, e.b]] });
    } else if (e.type === 'world_delta') {
      // Task 5.9: a change a seek or a reload passes is drawn at rest (no door swinging, no lid opening), as a seek plays
      // no effects; one played on as the replay runs is drawn as it comes.
      this.view.applyDelta({
        blocks: [], itemsAdded: e.itemsAdded, itemsRemoved: e.itemsRemoved,
        objectsChanged: e.objectsChanged, objectsRemoved: e.objectsRemoved, fires: e.fires ?? noFires(),
      }, e.t, !speak);
    } else if (e.type === 'item_spawned') {
      const item = { id: e.itemId, kind: e.kind, pos: e.pos, vel: null, heldBy: null, owner: null, meta: {} } as Item;
      this.view.applyDelta({ ...emptyDelta(), itemsAdded: [item] });
    } else if (e.type === 'speech' && speak) {
      this.view.showSpeech(e.agentId, e.text, e.volume);
    }
  }
}
