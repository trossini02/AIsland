import type { WorldConfig } from '../../shared/config';
import { NO_TRACK_SINCE, WORLDGEN_VERSION } from '../../shared/versions';
import type { GeneratedWorld } from '../../shared/entities';
import type { Place } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { SPAWNS as BIG_SPAWNS, bigPlaces, generateBig } from './big';
import { SPAWNS as CLASSIC_SPAWNS, classicPlaces, generateClassic } from './classic';
import { SPAWNS as FULL_SPAWNS, fullPlaces, generateFull } from './full';
import { SPAWNS_V2, bigVillagePlaces, classicVillagePlaces, comebackSpot, fullVillagePlaces, houseSlots } from './houses';

/**
 * Builds the island a run asks for, with the generator it was made with (Task 0.2, R-OF8): version 1 (also a world from
 * before versions) is the generator as it was before them, byte for byte. A version this app doesn't have is refused.
 * Deterministic per config. A police run's Full island has a police post (Task 4.6). Version 2 (Tasks 3.2 and 3.3) adds a
 * house for each of `homes` agents: the Full island's village, the Big island's homes 6 to 10 behind its five, and the
 * Classic island's houses round its meadow. Version 3 (Task TR) builds the Full and Big islands without their running track
 * (`hasTrack`); its Classic island is version 2's.
 */
export function generateWorld(cfg: WorldConfig): GeneratedWorld {
  const v = cfg.worldgenVersion ?? 1;
  if (!Number.isInteger(v) || v < 1 || v > WORLDGEN_VERSION) throw new Error(`This island was made by a newer version of the app (world version ${v}).`);
  const v2 = v >= 2 ? { homes: cfg.homes } : undefined;
  const track = hasTrack(cfg);
  switch (cfg.island) {
    case 'classic': return generateClassic(cfg.seed, v2);
    case 'full': return generateFull(cfg.seed, cfg.places, cfg.law?.enforcement === 'police', v2, track);
    case 'big': return generateBig(cfg.seed, cfg.places, v2, track);
  }
}

/**
 * The island has a running track (Task TR, Ruling PF): the Full and Big islands of world versions 1 and 2 do; version 3 took
 * it away at the owner's request, and the Classic island never had one.
 */
export const hasTrack = (w: Pick<WorldConfig, 'island' | 'worldgenVersion'>): boolean =>
  w.island !== 'classic' && (w.worldgenVersion ?? 1) < NO_TRACK_SINCE;

/**
 * The names of the island's own places, in the order the generated island has them, without building it (Task 8.0i: the
 * goal's meeting place is checked on every setup change). The optional places follow the world's settings: on the Big
 * island the market is the shop's other name, not a place of its own; the Classic island has none. A Full police run's
 * police post is left out: it is placed only where it fits, which depends on the seed. A version-2 island adds its
 * houses' places (`villagePlaces`).
 */
export function placeNames(cfg: Pick<WorldConfig, 'island' | 'places' | 'worldgenVersion' | 'homes'>): string[] {
  const own = ownPlaces(cfg.island, cfg.worldgenVersion).map((p) => p.name);
  const optional = cfg.island === 'classic' ? []
    : [cfg.island === 'full' && cfg.places.market ? 'market' : null, cfg.places.onsen ? 'onsen' : null, cfg.places.port ? 'port' : null];
  return [...own, ...optional.filter((n): n is string => n !== null), ...villagePlaces(cfg).map((p) => p.name)];
}

/**
 * A version-2 island's village places, as fresh objects, in the order the generated island has them: on the Full island
 * its `homes` houses and the village square (Task 3.2); on the Big island homes 6 to `homes` (its first five are among its
 * own places); on the Classic island its `homes` houses (Task 3.3). None on version 1.
 */
export function villagePlaces(cfg: Pick<WorldConfig, 'island' | 'worldgenVersion' | 'homes'>): Place[] {
  if ((cfg.worldgenVersion ?? 1) < 2) return [];
  return cfg.island === 'full' ? fullVillagePlaces(cfg.homes) : cfg.island === 'big' ? bigVillagePlaces(cfg.homes) : classicVillagePlaces(cfg.homes);
}

/**
 * The island's own places, as fresh objects, without its optional ones (the market, the onsen, the port): fixed per island
 * and world version (version 3 has no running track, Task TR).
 */
export function ownPlaces(island: WorldConfig['island'], worldgenVersion: number): Place[] {
  const track = hasTrack({ island, worldgenVersion });
  return island === 'classic' ? classicPlaces() : island === 'big' ? bigPlaces(track) : fullPlaces(track);
}

/**
 * Where agents start the first life, in slot order (Task 8.0i, Ruling JS): agent n stands at spot n (World.addAgent; and at
 * a reset on an island without houses). Fixed per island and world version (a version-2 island has ten, Tasks 3.2 and 3.3,
 * the first five version 1's), so the setup can read it without building the island. A life after a reset starts in each
 * agent's own house where there is one (Ruling MV, `homeStarts`). `version` is the run's own, never left out (final review
 * M2), so an old run never starts at a newer version's spots.
 */
export function spawnSpots(island: WorldConfig['island'], version: number): XY[] {
  const spots = version >= 2 ? SPAWNS_V2[island] : island === 'classic' ? CLASSIC_SPAWNS : island === 'big' ? BIG_SPAWNS : FULL_SPAWNS;
  return spots.map((s) => ({ x: s.x, y: s.y }));
}

/**
 * The island has homes to own (Task 3.4): every version-2 island has a house per agent; of version 1's, only the Big island
 * had homes. Invitations and moving in need them; a run saved on a version-1 Full or Classic island had none.
 */
export const hasHouses = (w: Pick<WorldConfig, 'island' | 'worldgenVersion'>): boolean => w.island === 'big' || (w.worldgenVersion ?? 1) >= 2;

/**
 * Where each home's owner comes back to life and starts a life after a reset (Task 3.4, Ruling MV), in home order (home k's
 * at k − 1), without building the island: 1.5 m in from each house's door (`comebackSpot`, the rule `comebackPlace` follows
 * on the built island). None on version 1 (old runs are never reset again).
 */
export function homeStarts(cfg: Pick<WorldConfig, 'island' | 'worldgenVersion' | 'homes'>): XY[] {
  return (cfg.worldgenVersion ?? 1) >= 2 ? houseSlots(cfg.island, cfg.homes).map(comebackSpot) : [];
}
