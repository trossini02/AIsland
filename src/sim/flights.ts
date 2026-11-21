import type { AgentId } from '../shared/config';
import type { AgentBody, Item } from '../shared/entities';
import { KICK, launchVelocity, stepItem, THROW, type Flight } from './physics';
import type { RecordBook, RunEventBody } from './tools/registry';
import type { World } from './world';

/** What a snapshot keeps of a FlightTracker. */
export interface FlightState { flights: Flight[]; streaks: [AgentId, number][] }

/** How a throw leaves the hand: a compass bearing, an elevation above level, and a strength 0..1. */
export interface Launch { bearing: number; elevation: number; strength: number }

const one = (n: number) => n.toFixed(1);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Items in the air. Each landing becomes an outcome line for the thrower, and may set personal records. */
export class FlightTracker {
  private flights = new Map<string, Flight>();
  private streaks = new Map<AgentId, number>();

  has(itemId: string): boolean { return this.flights.has(itemId); }

  get flying(): number { return this.flights.size; }

  serialize(): FlightState {
    return { flights: [...this.flights.values()].map((f) => ({ ...f, start: { ...f.start } })), streaks: [...this.streaks] };
  }

  restore(s: FlightState): void {
    this.flights = new Map(s.flights.map((f) => [f.itemId, { ...f, start: { ...f.start } }]));
    this.streaks = new Map(s.streaks);
  }

  /**
   * A reset: every catch streak starts again. On a kept island what is in the air still lands, but its
   * thrower lived another life and is told nothing; on a new island it is gone with the old one.
   */
  newLife(islandKept: boolean): void {
    this.streaks.clear();
    if (!islandKept) this.flights.clear();
    for (const f of this.flights.values()) f.throwerId = null;
  }

  /** The thrower is gone (it died): its flights still land, but nobody is told, and its streak ends. */
  detach(agentId: AgentId): void {
    this.streaks.delete(agentId);
    for (const f of this.flights.values()) if (f.throwerId === agentId) f.throwerId = null;
  }

  /**
   * Launches `item` from the thrower's hand. With no thrower (or no launch) the item flies from where
   * it is with the velocity it already has.
   */
  start(item: Item, thrower: AgentBody | null, launch?: Launch, nowT = 0): void {
    if (thrower && launch) {
      item.pos = { x: thrower.pos.x, y: thrower.pos.y, h: thrower.pos.h + THROW.handHeight };
      item.vel = launchVelocity(launch.bearing, launch.elevation, launch.strength, thrower, item.kind === 'big_rock');
    }
    item.heldBy = null;
    this.track(item, thrower, nowT, false);
  }

  /**
   * A kick (Task 7.2): the item flies from where it lies, KICK.angleDeg above level at `strength` × KICK.maxSpeed along a
   * compass bearing. It is otherwise a throw: the same flight, the same landing line, and Ruling BT's ownership.
   */
  kick(item: Item, kicker: AgentBody, bearing: number, strength: number, nowT: number): void {
    const speed = Math.min(1, Math.max(0, strength)) * KICK.maxSpeed;
    const b = (bearing * Math.PI) / 180;
    const e = (KICK.angleDeg * Math.PI) / 180;
    item.vel = { x: speed * Math.cos(e) * Math.sin(b), y: -speed * Math.cos(e) * Math.cos(b), h: speed * Math.sin(e) };   // north is -y
    this.track(item, kicker, nowT, true);
  }

  private track(item: Item, by: AgentBody | null, nowT: number, kick: boolean): void {
    // Ruling BT: only the owner's throw (or one of a thing nobody owns) gives the thing up; a stolen or borrowed one stays its owner's.
    const releasesOwner = item.owner === null || item.owner === by?.id;
    this.flights.set(item.id, {
      itemId: item.id, throwerId: by?.id ?? null, start: { ...item.pos }, maxH: item.pos.h, startT: nowT, bounces: 0, releasesOwner,
      ...(kick ? { kick: true } : {}),
    });
  }

  /** Advances every flight by dt; returns the outcome line of each one that ended. */
  step(ctx: { world: World; emit: (e: RunEventBody) => void; records: RecordBook }, dt: number): { agentId: AgentId; text: string }[] {
    const out: { agentId: AgentId; text: string }[] = [];
    for (const [id, f] of [...this.flights]) {
      const item = ctx.world.items.get(id);
      if (!item || item.heldBy !== null) { this.flights.delete(id); continue; }   // gone or grabbed mid-air
      const landing = stepItem(ctx.world, item, f, dt);
      if (!landing) continue;
      this.flights.delete(id);
      // Ruling BT: the owner's throw is nobody's once it lands and the catcher's once caught, so playing catch is never theft.
      if (f.releasesOwner !== false) item.owner = landing.caughtBy;
      const who = f.throwerId;
      if (!who) continue;
      const { records, emit } = ctx;
      const flewLine = `${id} flew ${one(landing.distanceM)} m, up to ${one(landing.maxHeightM)} m high, and landed on ${landing.surface}.`;
      if (f.kick) {
        records.check(who, 'longest kick', round1(landing.distanceM), 'm', emit);
        out.push({ agentId: who, text: flewLine });
        continue;
      }
      records.check(who, 'throw height', round1(landing.maxHeightM), 'm', emit);
      if (landing.caughtBy) {
        const n = (this.streaks.get(who) ?? 0) + 1;
        this.streaks.set(who, n);
        records.check(who, 'catch streak', n, 'catches', emit);
        out.push({ agentId: who, text: `You caught ${id} (${n} in a row).` });
      } else {
        this.streaks.set(who, 0);
        records.check(who, 'throw distance', round1(landing.distanceM), 'm', emit);
        out.push({ agentId: who, text: flewLine });
      }
    }
    return out;
  }
}
