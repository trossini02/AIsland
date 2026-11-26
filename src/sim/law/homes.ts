import { homeNumberOf, type AgentConfig, type AgentId } from '../../shared/config';
import type { AgentBody, Item, WorldObject } from '../../shared/entities';
import type { RunEventBody } from '../../shared/events';
import type { XY } from '../../shared/geometry';
import type { Sightings } from '../sightings';
import { ownerMark } from '../text';
import { CELL } from '../voxels';
import type { World } from '../world';
import { BIG } from '../worldgen/bigLayout';
import type { Rect } from '../worldgen/terrain';
import { NAMEPLATE_PLACEHOLDER } from '../worldgen/village';
import type { CrimeBook } from './crimes';

/**
 * Island seconds before the same agent entering the same home uninvited is a new trespass (Review Focus 3): someone
 * hovering in a doorway is one crime, not one per tick.
 */
export const TRESPASS_COOLDOWN = 60;
/** Island seconds an agent the owner asked to leave its home has to go (Task 3.8, P9); still inside after them, it trespasses. */
export const LEAVE_GRACE = 60;
/** How many slots a chest holds (Task 3.7, P16): piles of up to 10 of a kind, or one tool or other thing each, as in the bag. */
export const CHEST_SLOTS = 10;
const EPS = 1e-6;

/**
 * One home: its object id, its slot (home k), its footprint (`homeArea`) and its owner (null: no agent owns it). The owner
 * is always read from the home object's `state.owner`, the one source (respawn reads it too).
 */
export interface Home { id: string; slot: number; area: Rect; owner: AgentId | null }

/** An open invitation into a home; it lapses at `until` (the island midnight after it was given). */
interface Invitation { home: string; guest: AgentId; until: number }

/** What a snapshot keeps (Snapshot.extra.homes). Owners are not in it: they live in the home objects, saved with the world. */
interface HomesState {
  invitations: Invitation[];
  /** The home each living agent was in at the last step (null: none). An agent not listed has not been seen yet. */
  inside: Record<string, string | null>;
  /** When each agent last trespassed in each home, keyed "agent-1|home#2". */
  lastTrespass: Record<string, number>;
  /** Who is inside a home lawfully until it leaves (Task 3.8, P9): it came in while its host was home, or invited. Keyed as above. */
  guests: string[];
  /** When the owner asked an agent inside its home to leave (`uninvite_home`), keyed as above; gone once it leaves or is invited again. */
  told: Record<string, number>;
}

/** The footprint of a version-1 Big home by its slot, walls and door cells included. Use `homeArea`, which reads any home. */
export const homeRect = (h: { slot: number }): Rect => BIG.homes[h.slot - 1];

/**
 * The footprint of a home object, walls and door cells included (Task 3.2): its own `state.area` (a version-2 house), or
 * else, for a version-1 Big home, BIG.homes by its slot. Every question about which home holds a spot reads it.
 */
export function homeArea(o: WorldObject): Rect {
  const a = o.state.area as Partial<Rect> | undefined;
  if (a && [a.x0, a.x1, a.y0, a.y1].every((v) => typeof v === 'number')) return a as Rect;
  return homeRect({ slot: Number(o.state.slot) });
}

/** True when the spot lies in the rectangle, its edges included. */
export const inRect = (p: XY, r: Rect): boolean => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

/**
 * The inside of a home (Task 3.4): its footprint (`homeArea`) less one voxel all round, so its walls and the doorway in
 * them are not inside. Who is in a home, and whose a thing lying there is, go by it; whose a wall is goes by the footprint.
 */
export function homeInside(o: WorldObject): Rect {
  const r = homeArea(o);
  return { x0: r.x0 + CELL, x1: r.x1 - CELL, y0: r.y0 + CELL, y1: r.y1 - CELL };
}

/**
 * Writes who owns each home into the home objects (P1): home k is the k-th agent's in slot order (`homeNumberOf`), and a
 * home with no such agent is nobody's. `Homes.assign` does it, and so does a reset onto a fresh island before anyone wakes
 * there (Ruling MV), so each new life can start in its owner's house.
 */
export function assignOwners(w: World, agents: readonly AgentConfig[]): void {
  for (const o of w.objects.values()) {
    if (o.kind !== 'home') continue;
    setState(w, o, 'owner', agents.find((a) => homeNumberOf(agents, a.id) === Number(o.state.slot))?.id ?? null);
  }
}

/** The home object whose inside (`homeInside`: not its walls or doorway) holds `p`, or null. Pure: read from the home objects. */
export function homeObjectAt(w: World, p: XY): WorldObject | null {
  for (const o of w.objects.values()) if (o.kind === 'home' && inRect(p, homeInside(o))) return o;
  return null;
}

/**
 * The owner of the home whose inside (`homeInside`) holds `p`, or null: no home there, or nobody's. Pure: it reads the
 * home objects' `state.owner`, as `Homes` does (Task 3.4).
 */
export function homeOwnerAt(w: World, p: XY): AgentId | null {
  const owner = homeObjectAt(w, p)?.state.owner;
  return typeof owner === 'string' ? (owner as AgentId) : null;
}
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Sets one field of an object's state, and notes the change for the live view only if it is one. */
function setState(w: World, o: WorldObject, key: string, value: unknown): void {
  if (o.state[key] === value) return;
  o.state[key] = value;
  w.updateObject(o);
}

/**
 * The island's homes (spec §11.3; the Big island's, and every version-2 island's houses, Tasks 3.2 to 3.4): who owns
 * which, the open invitations, and trespassing. Home k belongs to the k-th of the run's agents in slot order
 * (`homeNumberOf`, P1); `assign` writes that into the home objects, and every question about owners reads it back from
 * there (one source, saved with the world). Trespassing (Task 3.8, P9) is being inside another agent's home (its inside,
 * `homeInside`: not the doorway) while nobody who lives there is in, uninvited and not a guest, or still being inside
 * LEAVE_GRACE after its owner asked you to leave. Islands without homes have none, and nothing happens.
 */
export class Homes {
  /** The island whose home objects say who owns what (set by `assign`, again whenever the run swaps islands). */
  private world: World | null = null;
  /** The run's agents, as `assign` was given them: the names on the nameplates. */
  private agents: AgentConfig[] = [];
  private homes: { id: string; slot: number; area: Rect; inside: Rect }[] = [];
  private invitations: Invitation[] = [];
  private inside: Record<string, string | null> = {};
  private lastTrespass: Record<string, number> = {};
  private guests = new Set<string>();
  private told: Record<string, number> = {};

  /**
   * `sightings` carries the intruder's own line (the crime book tells the witnesses). `partnerIn`: who lives in an owner's
   * home with it (Task 7.7: a partner who moved in), from the run's relationships, the one source; none without it.
   */
  constructor(private readonly sightings: Sightings, private readonly partnerIn: (owner: AgentId) => AgentId | null = () => null) {}

  /**
   * Gives home k to the k-th agent in slot order (`assignOwners`), so every agent owns one even with a gap in the slots,
   * then each nameplate and name (`relabel`). Deterministic, so a run calls it again on a resumed or fresh island (places
   * are not saved). Invitations are not touched.
   */
  assign(w: World, agents: AgentConfig[]): void {
    this.world = w;
    this.agents = agents;
    assignOwners(w, agents);
    this.homes = [...w.objects.values()].filter((o) => o.kind === 'home')
      .map((o) => ({ id: o.id, slot: Number(o.state.slot), area: homeArea(o), inside: homeInside(o) }));
    this.relabel();
  }

  /** True when `agent` lives in `owner`'s home: it is the owner, or the partner who moved in with it (Ruling NW). */
  livesIn(owner: AgentId | null, agent: AgentId): boolean {
    return owner !== null && (owner === agent || this.residentOf(owner) === agent);
  }

  /** Who lives in `owner`'s home with it (Task 7.7: a partner who moved in), or null. */
  residentOf(owner: AgentId): AgentId | null {
    return this.partnerIn(owner);
  }

  /**
   * Each home's nameplate and the names it is found by, from its owner and who lives there now (spec §3.1, Task 3.4):
   * "Red's house", found as "Red's house" or "Red's home"; "Blue and Red's house" while Red lives in Blue's home (Task
   * 7.7), found by those forms and Blue's own; "A home", and no name, with nobody. The run calls it whenever someone moves
   * in or out, and at a reset; `assign` calls it too.
   */
  relabel(): void {
    const w = this.world;
    if (!w) return;
    const nameOf = (id: AgentId): string => this.agents.find((a) => a.id === id)?.name ?? w.agents.get(id)?.name ?? 'someone';
    for (const h of this.homes) {
      const owner = this.view(h).owner;
      const resident = owner ? this.residentOf(owner) : null;
      const own = owner ? nameOf(owner) : null;
      const shared = owner && resident ? `${nameOf(owner)} and ${nameOf(resident)}` : null;
      const plate = nameplateOf(w, h);
      if (plate) setState(w, plate, 'text', shared ? `${shared}'s house` : own ? `${own}'s house` : NAMEPLATE_PLACEHOLDER);
      const place = w.places.find((p) => p.name === `home ${h.slot}`);
      if (place) place.aliases = [own, shared].filter((n): n is string => n !== null).flatMap((n) => [`${n}'s house`, `${n}'s home`]);
    }
  }

  /** A home as it stands now, its owner read from its object. */
  private view(h: { id: string; slot: number; area: Rect }): Home {
    const owner = this.world?.objects.get(h.id)?.state.owner;
    return { id: h.id, slot: h.slot, area: h.area, owner: typeof owner === 'string' ? (owner as AgentId) : null };
  }

  /** The home whose inside (`homeInside`: not its walls or doorway) holds the spot, or null. */
  homeAt(p: XY): Home | null {
    const h = this.homes.find((home) => inRect(p, home.inside));
    return h ? this.view(h) : null;
  }

  /** The owner of the home whose inside holds (x, y), or null (no home there, or nobody's): `homeOwnerAt`'s rule. */
  ownerAt(x: number, y: number): AgentId | null {
    return this.homeAt({ x, y })?.owner ?? null;
  }

  /**
   * The owner of the home whose whole footprint, walls, doorway and windows included, holds (x, y), or null: nobody builds
   * in someone else's doorway or window (the build refusal kept the footprint when `ownerAt` moved to the inside, Task 3.4).
   */
  lotOwnerAt(x: number, y: number): AgentId | null {
    const h = this.homes.find((home) => inRect({ x, y }, home.area));
    return h ? this.view(h).owner : null;
  }

  /** The agent's own home, or null. */
  homeOf(owner: AgentId): Home | null {
    return this.homes.map((h) => this.view(h)).find((home) => home.owner === owner) ?? null;
  }

  isInvited(home: string, agentId: AgentId, t: number): boolean {
    return this.invitations.some((i) => i.home === home && i.guest === agentId && t < i.until - EPS);
  }

  /**
   * Invites `guest` into the owner's home until `dayEndT` (island midnight). Lapsed invitations are dropped on the way. An
   * invitation takes back a request to leave (Task 3.8 fix round: "unless they invited you"); asking again starts anew.
   */
  invite(owner: AgentId, guest: AgentId, t: number, dayEndT: number): void {
    const home = this.homeOf(owner);
    if (!home) return;
    this.invitations = this.invitations.filter((i) => t < i.until - EPS && !(i.home === home.id && i.guest === guest));
    this.invitations.push({ home: home.id, guest, until: dayEndT });
    delete this.told[`${guest}|${home.id}`];
  }

  uninvite(owner: AgentId, guest: AgentId): void {
    const home = this.homeOf(owner);
    if (home) this.invitations = this.invitations.filter((i) => !(i.home === home.id && i.guest === guest));
  }

  /**
   * The owner asks `guest`, inside its home now, to leave (`uninvite_home`, Task 3.8): still inside LEAVE_GRACE later, it
   * trespasses. Asking again doesn't start the time again, unless that stay is already on record: then it is a new
   * request, with its own LEAVE_GRACE. False when the owner has no home, `guest` isn't in it, or `guest` lives there (a
   * partner who moved in, Task 7.7).
   */
  askToLeave(owner: AgentId, guest: AgentBody, t: number): boolean {
    const home = this.homeOf(owner);
    if (!home || !guest.alive || this.homeAt(guest.pos)?.id !== home.id || this.residentOf(owner) === guest.id) return false;
    const key = `${guest.id}|${home.id}`;
    if (this.told[key] === undefined || this.stayedAfterAsked(key)) this.told[key] = t;
    return true;
  }

  /** Whether `agent` is in `home` lawfully until it leaves (P9): it came in while its host was home, or invited. */
  isGuest(home: string, agent: AgentId): boolean {
    return this.guests.has(`${agent}|${home}`);
  }

  /** Whether the owner of `home` asked `agent`, inside it, to leave, and it hasn't left since (nor been invited again). */
  askedToLeave(home: string, agent: AgentId): boolean {
    return `${agent}|${home}` in this.told;
  }

  /** A reset withdraws every open invitation, and forgets who is a guest where and who was asked to leave (Ruling AI). */
  clearInvitations(): void {
    this.invitations = [];
    this.guests.clear();
    this.told = {};
  }

  /** True when someone who lives in the home (its owner, or a partner who moved in) is inside it, asleep or awake. */
  private hostIn(w: World, home: Home): boolean {
    const hosts = home.owner ? [home.owner, this.residentOf(home.owner)] : [];
    return hosts.some((id) => {
      const a = id ? w.agents.get(id) : undefined;
      return !!a?.alive && this.homeAt(a.pos)?.id === home.id;
    });
  }

  /** Whether `agent` may come into `home` now as a guest (P9): someone who lives there is in, or it is invited. */
  private welcomes(w: World, home: Home, agent: AgentId): boolean {
    return this.hostIn(w, home) || this.isInvited(home.id, agent, w.t);
  }

  /**
   * The home `agent` would trespass in by coming to `p` now (P9, `step`'s rule): another agent's home whose inside holds
   * `p`, that it doesn't live in and isn't in already, with nobody who lives there in, uninvited and not its guest; else
   * null. A walk stops at its doorstep instead (the owner, 2026-11-26: no trespassing by mistake) unless sent in on purpose.
   */
  trespassAt(w: World, agent: AgentBody, p: XY): Home | null {
    const home = this.homeAt(p);
    if (!home || home.owner === null || this.livesIn(home.owner, agent.id) || this.homeAt(agent.pos)?.id === home.id) return null;
    return this.welcomes(w, home, agent.id) || this.isGuest(home.id, agent.id) ? null : home;
  }

  /**
   * Trespass, once per tick (Task 3.8, P9), for each living, awake agent inside another agent's home (`homeAt`: not the
   * doorway) that it doesn't live in (Task 7.7):
   * - with someone who lives there inside, or invited, it is a guest of that home until it leaves;
   * - otherwise, not a guest, its coming in is trespassing: once per stay (a stay counts from the first tick it is in
   *   there awake, so a sleeper or a body moved in commits nothing until it is up), and at most once per
   *   TRESPASS_COOLDOWN per (agent, home);
   * - asked by the owner to leave and still inside LEAVE_GRACE later, it trespasses once, guest or not (a sleeper's time
   *   counts from when it wakes); it stays asked to leave until it goes, or is invited again.
   * The owner is the victim and always knows; anyone in sight is a witness (CrimeBook).
   */
  step(w: World, crimes: CrimeBook, emit: (e: RunEventBody) => void): void {
    const t = w.t;
    if (this.invitations.some((i) => t >= i.until - EPS)) this.invitations = this.invitations.filter((i) => t < i.until - EPS);
    for (const a of w.agents.values()) {
      if (!a.alive || a.sleep) {
        for (const key of Object.keys(this.told)) {
          if (key.startsWith(`${a.id}|`) && !this.stayedAfterAsked(key)) this.told[key] = Math.max(this.told[key], t);
        }
        continue;
      }
      const home = this.homeAt(a.pos);
      const was = this.inside[a.id];
      this.inside[a.id] = home?.id ?? null;
      if (was && was !== home?.id) this.leave(a.id, was);
      if (was === undefined || !home) continue;
      if (home.owner === null || this.livesIn(home.owner, a.id)) continue;
      const key = `${a.id}|${home.id}`;
      if (this.welcomes(w, home, a.id)) this.guests.add(key);
      const told = this.told[key];
      if (told !== undefined && !this.stayedAfterAsked(key) && t >= told + LEAVE_GRACE - EPS) {
        this.lastTrespass[key] = t;
        this.stayed(w, crimes, emit, a, home);
        continue;
      }
      if (home.id === was || this.guests.has(key)) continue;
      const last = this.lastTrespass[key];
      if (last !== undefined && t - last < TRESPASS_COOLDOWN - EPS) continue;
      this.lastTrespass[key] = t;
      this.trespass(w, crimes, emit, a, home);
    }
  }

  /** Whether staying on after the request to leave (`told`, keyed as there) is already on record: once per request. */
  private stayedAfterAsked(key: string): boolean {
    const [asked, last] = [this.told[key], this.lastTrespass[key]];
    return asked !== undefined && last !== undefined && last > asked;
  }

  /** The agent is out of the home: no longer its guest, nor asked to leave it. */
  private leave(agent: AgentId, home: string): void {
    const key = `${agent}|${home}`;
    this.guests.delete(key);
    delete this.told[key];
  }

  private trespass(w: World, crimes: CrimeBook, emit: (e: RunEventBody) => void, intruder: AgentBody, home: Home): void {
    const owner = home.owner ? w.agents.get(home.owner) ?? null : null;
    const [who, whose] = [intruder.name, owner?.name ?? 'someone'];
    crimes.record(w, 'trespassing', intruder, owner, home.id, emit, (witness) => (witness.id === home.owner
      ? `${who} went into your home while you were out, without an invitation.`
      : `You saw ${who} go into ${whose}'s home while ${whose} was out, without an invitation.`));
    this.sightings.tell(intruder.id, `You are in ${whose}'s home while ${whose} is out, without an invitation.`);
  }

  /** Still inside LEAVE_GRACE after the owner asked it to leave (Task 3.8). */
  private stayed(w: World, crimes: CrimeBook, emit: (e: RunEventBody) => void, intruder: AgentBody, home: Home): void {
    const owner = home.owner ? w.agents.get(home.owner) ?? null : null;
    const [who, whose] = [intruder.name, owner?.name ?? 'someone'];
    crimes.record(w, 'trespassing', intruder, owner, home.id, emit, (witness) => (witness.id === home.owner
      ? `${who} stayed in your home after you asked them to leave.`
      : `You saw ${who} stay in ${whose}'s home after ${whose} asked them to leave.`));
    this.sightings.tell(intruder.id, `You stayed in ${whose}'s home after ${whose} asked you to leave.`);
  }

  serialize(): HomesState {
    return clone({ invitations: this.invitations, inside: this.inside, lastTrespass: this.lastTrespass, guests: [...this.guests], told: this.told });
  }

  /**
   * Puts back a saved state; anything else (a snapshot from before homes) leaves it empty. Which homes there are and
   * who owns them come from `assign` and the home objects, never from here.
   */
  restore(s: unknown): void {
    const st = (s ?? {}) as Partial<HomesState>;
    this.invitations = Array.isArray(st.invitations) ? clone(st.invitations) : [];
    this.inside = st.inside && typeof st.inside === 'object' ? clone(st.inside) : {};
    this.lastTrespass = st.lastTrespass && typeof st.lastTrespass === 'object' ? clone(st.lastTrespass) : {};
    this.guests = new Set(Array.isArray(st.guests) ? st.guests.filter((k): k is string => typeof k === 'string') : []);
    this.told = st.told && typeof st.told === 'object' ? clone(st.told) : {};
  }
}

/**
 * A home's nameplate: on a version-2 island the one with the home's slot (Task 3.2); on the version-1 Big island the one on
 * the wall by its door, at the north edge of its footprint.
 */
function nameplateOf(w: World, h: { slot: number; area: Rect }): WorldObject | undefined {
  const plates = [...w.objects.values()].filter((p) => p.kind === 'nameplate');
  const r = h.area;
  return plates.find((p) => p.state.slot === h.slot)
    ?? plates.find((p) => p.state.slot === undefined && p.pos.x >= r.x0 && p.pos.x <= r.x1 && Math.abs(p.pos.y - r.y0) <= 1);
}

/** The owner whose home `agent` moved into (Task 7.7, Ruling NW), or null: it lives in its own, or has none. */
export function hostOf(w: World, homes: Homes | undefined, agent: AgentId): AgentId | null {
  return (homes && [...w.agents.keys()].find((id) => id !== agent && homes.residentOf(id) === agent)) || null;
}

/**
 * Whose a thing is (Ruling CH, spec §11.3 "anything in an agent's home belongs to that agent"): its owner; or, for one
 * nobody owns lying inside an owned home (a thrown thing that landed there too, Ruling BT), that home's owner. In
 * someone's hands it is just its owner.
 */
export function itemOwner(item: Item, homes: Homes | undefined): AgentId | null {
  if (item.owner !== null || item.heldBy !== null) return item.owner;
  return homes?.ownerAt(item.pos.x, item.pos.y) ?? null;
}

/**
 * Whose home stands at a spot, as `viewer` is told it after the home's name, the way items show whose they are (Ruling
 * CH): " (yours)", " (Blue's)", or '' where there is no home or nobody owns it. For home objects and home places (their
 * positions lie in the home); the observation, look_around, check_map and the map book all use it (Task 4.8B).
 */
export function homeMark(w: World, homes: Homes | undefined, viewer: AgentId): (at: XY) => string {
  return (at) => ownerMark(w, homes?.ownerAt(at.x, at.y) ?? null, viewer);
}

// ---------- chests ----------

/** What a chest holds: whole items, kept in its state while they are out of the world (an item keeps its owner there). */
export function chestItems(chest: WorldObject): Item[] {
  return Array.isArray(chest.state.items) ? (chest.state.items as Item[]) : [];
}

/**
 * Whose a chest is (Task 3.7, P8): nobody's for a common chest; its maker's for a chest an agent set down (`state.owner`,
 * Task 3.9); otherwise the owner of the home it stands in (a private chest), or nobody's where nobody owns that home.
 * What lies in it is its owner's unless it was someone else's when put in (Ruling BU). Pure: it reads the world only.
 */
export function chestOwner(w: World, chest: WorldObject): AgentId | null {
  if (chest.state.common === true) return null;
  if (typeof chest.state.owner === 'string') return chest.state.owner as AgentId;
  return homeOwnerAt(w, chest.pos);
}

/** Whose a chest is, as `viewer` is told it after its name (Task 3.7): " (common)", " (yours)", " (Blue's)", or '' for nobody's. */
export function chestMark(w: World, chest: WorldObject, viewer: AgentId): string {
  return chest.state.common === true ? ' (common)' : ownerMark(w, chestOwner(w, chest), viewer);
}
