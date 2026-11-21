import type { Place } from '../shared/entities';
import type { World } from './world';

/** Spots agents name (Task 7.4's name_place): at most `max` on an island, each `radius` m round where it was named. */
export const NAMED = { max: 10, radius: 5, maxChars: 30 };

/** What a name may be made of (a named spot's, a group's): letters, digits, spaces, - and '. */
const NAME_CHARS = /^[A-Za-z0-9 '-]+$/;
export const BAD_NAME = "Names can have letters, numbers, spaces, - and ' only.";

/** A name as typed, tidied: trimmed, with each run of spaces as one. */
export const tidyName = (raw: string): string => raw.trim().replace(/\s+/g, ' ');

/** Why a tidied name can't be one, or null: none at all (`empty`), too long, or other characters than NAME_CHARS. */
export function nameRefusal(name: string, maxChars: number, empty: string): string | null {
  if (!name) return empty;
  if (name.length > maxChars) return `That is ${name.length} characters; the limit is ${maxChars}.`;
  return NAME_CHARS.test(name) ? null : BAD_NAME;
}

/** A name as it is compared, in any case: lower case, one space, no leading "the" (as go_to reads a place's name). */
export const nameKey = (s: string): string => s.trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/^the /, '');

const copy = (p: Place): Place => ({ ...p, aliases: [...p.aliases], center: { ...p.center } });

/** A saved place, or null for anything else. */
function placeOf(v: unknown): Place | null {
  const p = v as Partial<Place> | null;
  if (!p || typeof p.name !== 'string' || typeof p.radius !== 'number' || typeof p.description !== 'string') return null;
  if (typeof p.center?.x !== 'number' || typeof p.center?.y !== 'number') return null;
  return { name: p.name, aliases: [], center: { x: p.center.x, y: p.center.y }, radius: p.radius, description: p.description };
}

/**
 * The places agents named (Task 7.4). Each is also one of the island's places, so check_map, YOU SEE and go_to know it.
 * The island's places come from the generator, so they aren't saved with it: these are kept in Snapshot.extra.namedPlaces
 * and put back on the island after a restore (Ruling DJ). A reset keeps them only with the island.
 */
export class NamedPlaces {
  private places: Place[] = [];

  list(): Place[] { return this.places.map(copy); }

  /** Names a spot: kept here and added to the island. */
  add(w: World, place: Place): void {
    this.places.push(copy(place));
    w.places.push(copy(place));
  }

  /** Puts these places on an island whose places came fresh from the generator (a resumed run): each once. */
  applyTo(w: World): void {
    for (const p of this.places) if (!w.places.some((q) => q.name === p.name)) w.places.push(copy(p));
  }

  clear(): void { this.places = []; }

  serialize(): Place[] { return this.list(); }

  /** Puts back saved places; anything else (a snapshot from before Task 7.4) starts with none. */
  restore(s: unknown): void {
    this.places = Array.isArray(s) ? s.map(placeOf).filter((p): p is Place => p !== null) : [];
  }
}
