import { describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { bigWorld, fullWorld, type WorldConfig } from '../../shared/config';
import type { GeneratedWorld, Place } from '../../shared/entities';
import { NavGrid, navCellAt, navCellCentre } from '../nav';
import { World } from '../world';
import { BIG } from './bigLayout';
import { Placer, Registry } from './features';
import { generateWorld, ownPlaces, placeNames } from './index';
import { FULL } from './layout';
import { groundK } from './structures';
import { PATH_HALF, STREAM_HALF, polylineDist } from './terrain';

// Task TR (Ruling PF): the owner asked for the running track to go from every island. World version 3 builds the Full and
// Big islands without it: no track, no lane line, no bridge deck of its own, no "running track" place, and no flattening
// or keeping clear for it, so the ground there is ordinary terrain. Versions 1 and 2 keep it (version.test.ts's pins).

const v = (w: WorldConfig, worldgenVersion: number): WorldConfig => ({ ...w, worldgenVersion });
const TRACK_BLOCKS: number[] = [B.Track, B.TrackLine];

function trackCells(g: GeneratedWorld): number {
  let n = 0;
  for (const b of g.grid.data) if (TRACK_BLOCKS.includes(b)) n++;
  return n;
}

/**
 * The walk-map cells a walk from spawn 0 reaches without swimming (Ruling PF's check): a flood over the walk map's dry
 * cells, by A*'s own edge rule (`passable`: walked or climbed), four ways (no corner to cut). 1 for a cell reached.
 */
function onFoot(cfg: WorldConfig, g: GeneratedWorld): { world: World; nav: NavGrid; seen: Uint8Array } {
  const world = new World(cfg, g, 3600);
  const nav = new NavGrid(world);
  const start = navCellAt(world, g.spawns[0].x, g.spawns[0].y);
  const seen = new Uint8Array(nav.nx * nav.ny);
  const todo = [start];
  seen[start] = 1;
  while (todo.length) {
    const a = todo.pop()!;
    const [i, j] = [a % nav.nx, Math.floor(a / nav.nx)];
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const [bi, bj] = [i + di, j + dj];
      if (bi < 0 || bi >= nav.nx || bj < 0 || bj >= nav.ny) continue;
      const b = bi + nav.nx * bj;
      if (seen[b] || !nav.walkable(b) || !nav.passable(a, b)) continue;
      seen[b] = 1;
      todo.push(b);
    }
  }
  return { world, nav, seen };
}

/**
 * The places a walk from spawn 0 reaches without swimming (`onFoot`). A place is reached when a dry cell with its centre
 * inside the place's circle is: the pond, the stream and the spring are water at their centres.
 */
function placesOnFoot(cfg: WorldConfig, g: GeneratedWorld): string[] {
  const { world, nav, seen } = onFoot(cfg, g);
  const reached = (p: Place): boolean => {
    const r = Math.ceil(p.radius / 0.5) + 1;
    const c = navCellAt(world, p.center.x, p.center.y);
    const [ci, cj] = [c % nav.nx, Math.floor(c / nav.nx)];
    for (let j = cj - r; j <= cj + r; j++) {
      for (let i = ci - r; i <= ci + r; i++) {
        if (i < 0 || i >= nav.nx || j < 0 || j >= nav.ny || !seen[i + nav.nx * j]) continue;
        const at = navCellCentre(world, i + nav.nx * j);
        if (Math.hypot(at.x - p.center.x, at.y - p.center.y) <= p.radius) return true;
      }
    }
    return false;
  };
  return g.places.filter(reached).map((p) => p.name);
}

describe('world version 3: no running track (Task TR, Ruling PF)', () => {
  it('lays no track, lane line or track bridge on the Full and Big islands, and names no running track or bridge', { timeout: 60_000 }, () => {
    for (const base of [fullWorld(1), bigWorld(1)]) {
      const g = generateWorld(v(base, 3));
      expect(trackCells(g), base.island).toBe(0);
      expect(g.trackBridge?.size ?? 0, base.island).toBe(0);
      expect(new World(v(base, 3), g, 3600).trackBridge.size, base.island).toBe(0);
      expect(g.objects.filter((o) => o.kind === 'bridge'), base.island).toEqual([]);
      for (const p of g.places) expect(`${p.name} ${p.aliases.join(' ')} ${p.description}`, `${base.island}: ${p.name}`).not.toMatch(/track/i);
      expect(g.places.map((p) => p.name), base.island).not.toContain('bridge');
    }
    // Version 2 still has them (its pins hold every byte).
    const full2 = generateWorld(v(fullWorld(1), 2));
    expect(trackCells(full2)).toBeGreaterThan(0);
    expect(full2.trackBridge?.size).toBeGreaterThan(0);
    expect(full2.places.map((p) => p.name)).toEqual(expect.arrayContaining(['running track', 'bridge']));
    expect(generateWorld(v(bigWorld(1), 2)).places.map((p) => p.name)).toContain('running track');
  });

  it("knows the island's places without building it: no running track or bridge on version 3", { timeout: 60_000 }, () => {
    for (const base of [fullWorld(1), bigWorld(1)]) {
      const cfg = v(base, 3);
      expect(placeNames(cfg), base.island).toEqual(generateWorld(cfg).places.map((p) => p.name));
      expect(ownPlaces(cfg.island, 3).map((p) => p.name), base.island).not.toContain('running track');
      expect(ownPlaces(cfg.island, 2).map((p) => p.name), base.island).toContain('running track');
    }
    expect(ownPlaces('full', 3).map((p) => p.name)).not.toContain('bridge');
    expect(ownPlaces('full', 1).map((p) => p.name)).toContain('bridge');
  });

  it('leaves ordinary ground where the track ran: grass with its own bumps, not levelled', { timeout: 60_000 }, () => {
    const ring = (g: GeneratedWorld, c: { x: number; y: number }, r: number, fromDeg: number, toDeg: number, island: typeof FULL | typeof BIG) => {
      const tops: number[] = [];
      const heights = new Set<number>();
      for (let deg = fromDeg; deg < toDeg; deg += 0.5) {
        const x = c.x + r * Math.sin((deg * Math.PI) / 180);
        const y = c.y - r * Math.cos((deg * Math.PI) / 180);
        // Away from the paths and the stream, which have their own ground.
        if (island.paths.some((p) => polylineDist(x, y, p) <= PATH_HALF + 1) || polylineDist(x, y, island.stream) <= STREAM_HALF + 1.5) continue;
        const [i, j] = g.grid.cellOf(x, y, 0);
        const k = groundK(g.grid, i, j);
        tops.push(g.grid.get(i, j, k));
        heights.add(k);
      }
      return { tops, heights };
    };
    const full3 = ring(generateWorld(v(fullWorld(1), 3)), FULL.track.c, FULL.track.r, 0, 360, FULL);
    expect(new Set(full3.tops)).toEqual(new Set([B.Grass]));
    expect(full3.heights.size).toBeGreaterThan(1);                 // the grass noise is back
    const full2 = ring(generateWorld(v(fullWorld(1), 2)), FULL.track.c, FULL.track.r, 0, 360, FULL);
    expect(full2.heights.size).toBe(1);                            // version 2's track is levelled
    const big3 = ring(generateWorld(v(bigWorld(1), 3)), BIG.track.c, BIG.track.r, BIG.track.fromDeg, BIG.track.toDeg, BIG);
    expect(new Set(big3.tops)).toEqual(new Set([B.Grass]));
    expect(big3.heights.size).toBeGreaterThan(1);
  });

  it('keeps nothing clear of a track that is not there', { timeout: 60_000 }, () => {
    const g = generateWorld(v(fullWorld(1), 3));
    const onRing = { x: FULL.track.c.x + FULL.track.r, y: FULL.track.c.y };
    expect(new Placer(g.grid, { ...FULL, track: undefined }, new Registry()).clearOfTrack(onRing, 1)).toBe(true);
    expect(new Placer(g.grid, FULL, new Registry()).clearOfTrack(onRing, 1)).toBe(false);
  });

  // Ruling PF: the track's bridge goes with it when nothing needs it. Every named place a walk reaches without swimming on
  // version 2 (spawn 0 to a dry cell in the place's circle) is still reached so on version 3.
  it('every place reached on foot on version 2 is still reached on foot on version 3', { timeout: 120_000 }, () => {
    for (const base of [fullWorld(1), fullWorld(2), fullWorld(918679849), bigWorld(1), bigWorld(909146722)]) {
      const at = `${base.island} seed ${base.seed}`;
      const two = placesOnFoot(v(base, 2), generateWorld(v(base, 2))).filter((n) => n !== 'running track' && n !== 'bridge');
      const three = placesOnFoot(v(base, 3), generateWorld(v(base, 3)));
      expect(two.length, at).toBeGreaterThan(15);
      expect(three, at).toEqual(expect.arrayContaining(two));
    }
  });

  // Fix round 1 (review Minor 4): both banks of the stream where the track bridge crossed it are reached on foot from the
  // same spawn, round the spring, which the place check above shows only place by place.
  it('both banks where the track bridge was are reached on foot, with no bridge there', { timeout: 120_000 }, () => {
    for (const seed of [1, 2, 918679849]) {
      const cfg = v(fullWorld(seed), 3);
      const { world, nav, seen } = onFoot(cfg, generateWorld(cfg));
      /** A dry cell within 1 m of p that the walk reaches. */
      const bank = (p: { x: number; y: number }): boolean => {
        for (let dy = -1; dy <= 1; dy += 0.5) {
          for (let dx = -1; dx <= 1; dx += 0.5) {
            const c = navCellAt(world, p.x + dx, p.y + dy);
            if (c >= 0 && nav.walkable(c) && seen[c]) return true;
          }
        }
        return false;
      };
      expect(bank({ x: FULL.bridge.x, y: FULL.bridge.y - 3 }), `seed ${seed}: north bank`).toBe(true);
      expect(bank({ x: FULL.bridge.x, y: FULL.bridge.y + 3 }), `seed ${seed}: south bank`).toBe(true);
      expect(world.isWater(FULL.bridge.x, FULL.bridge.y), `seed ${seed}: the stream, with no deck over it`).toBe(true);
    }
  });
});
