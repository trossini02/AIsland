import type { AgentId } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEventBody } from '../shared/events';
import { describeOffset, dist2 } from '../shared/geometry';
import type { World } from './world';

/** Music (Task 7.4): how far it is heard, in metres. */
export const MUSIC = { range: 30 };

export type Instrument = 'drum' | 'flute';
export const INSTRUMENTS: readonly Instrument[] = ['drum', 'flute'];

/** One agent playing: its instrument (the item `itemId`), since when, and until when (island seconds). */
export interface Playing { instrument: Instrument; itemId: string; since: number; until: number }

/**
 * Who is playing music now (Task 7.4's play_music). Every awake agent within MUSIC.range hears each player, one YOU HEAR
 * line per observation; listen hears it too. Saved in Snapshot.extra.music, so a resumed run plays on; a reset stops it.
 */
export class Music {
  private playing: Partial<Record<AgentId, Playing>> = {};

  start(a: AgentBody, p: Playing, emit: (e: RunEventBody) => void): void {
    this.playing[a.id] = { ...p };
    emit({ type: 'music', agentId: a.id, instrument: p.instrument, action: 'start' });
  }

  /** The agent stops playing; it says so once. Null when it wasn't playing. */
  stop(id: AgentId, emit: (e: RunEventBody) => void): Playing | null {
    const p = this.playing[id];
    if (!p) return null;
    delete this.playing[id];
    emit({ type: 'music', agentId: id, instrument: p.instrument, action: 'stop' });
    return { ...p };
  }

  of(id: AgentId): Playing | null {
    const p = this.playing[id];
    return p ? { ...p } : null;
  }

  instrumentOf(id: AgentId): Instrument | null { return this.playing[id]?.instrument ?? null; }

  /** The players `listener` hears, nearest first: alive, within MUSIC.range, never itself. */
  playersFor(w: World, listener: AgentBody): { player: AgentBody; instrument: Instrument }[] {
    const out: { player: AgentBody; instrument: Instrument; d: number }[] = [];
    for (const [id, p] of Object.entries(this.playing) as [AgentId, Playing][]) {
      const player = w.agents.get(id);
      if (!player || id === listener.id || !player.alive) continue;
      const d = dist2(listener.pos, player.pos);
      if (d <= MUSIC.range) out.push({ player, instrument: p.instrument, d });
    }
    return out.sort((a, b) => a.d - b.d).map(({ player, instrument }) => ({ player, instrument }));
  }

  /** What `listener` hears under YOU HEAR: "Red is playing the flute (20 m west)." for each player in range. */
  heardBy(w: World, listener: AgentBody): string[] {
    return this.playersFor(w, listener).map(({ player, instrument }) => `${player.name} is playing the ${instrument} (${describeOffset(listener.pos, player.pos)}).`);
  }

  /**
   * A player that died, no longer holds its instrument, or whose time is up has stopped (its activity ends too, or ended
   * with its death; the time is a safety net for a tune whose activity is gone).
   */
  step(w: World, emit: (e: RunEventBody) => void): void {
    for (const [id, p] of Object.entries(this.playing) as [AgentId, Playing][]) {
      const a = w.agents.get(id);
      if (!a?.alive || !a.inventory.includes(p.itemId) || w.t > p.until + 1e-6) this.stop(id, emit);
    }
  }

  /** A reset: everyone stops playing. */
  clear(emit: (e: RunEventBody) => void): void {
    for (const id of Object.keys(this.playing) as AgentId[]) this.stop(id, emit);
  }

  serialize(): Partial<Record<AgentId, Playing>> { return JSON.parse(JSON.stringify(this.playing)) as Partial<Record<AgentId, Playing>>; }

  /** Puts back who was playing; anything else (a snapshot from before Task 7.4) has nobody playing. */
  restore(s: unknown): void {
    const ok = (p: Partial<Playing> | undefined): p is Playing => !!p && INSTRUMENTS.includes(p.instrument as Instrument)
      && typeof p.itemId === 'string' && typeof p.since === 'number' && typeof p.until === 'number';
    this.playing = Object.fromEntries(Object.entries((s ?? {}) as Record<string, Partial<Playing>>).filter(([, p]) => ok(p))) as Partial<Record<AgentId, Playing>>;
  }
}
