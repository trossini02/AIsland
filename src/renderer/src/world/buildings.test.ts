import { describe, expect, it } from 'vitest';
import { ALL_ILLEGAL, fullWorld, type WorldConfig } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import { generateWorld } from '../../../sim/worldgen';
import { WALL_TOP_M, buildingsOf } from './buildings';
import { zoneOf } from './roofCut';

// Task 5.8 (P5): the generated buildings the view can see into, one per door object with a building's area.

const police = (w: WorldConfig): WorldConfig => ({ ...w, law: { enforcement: 'police', officer: 'agent-1', illegal: { ...ALL_ILLEGAL } } });
/** Each home owned by the agent of its slot, as `Homes.assign` makes it for a run of `n` agents. */
const owned = (objects: readonly WorldObject[], n: number): WorldObject[] =>
  objects.map((o) => (o.kind === 'home' && Number(o.state.slot) <= n ? { ...o, state: { ...o.state, owner: `agent-${o.state.slot}` } } : o));

describe('buildingsOf (Task 5.8)', () => {
  it('finds every generated building and its owner on a version-2 island', () => {
    const gen = generateWorld(police({ ...fullWorld(1), homes: 3 }));
    const doors = gen.objects.filter((o) => o.kind === 'door');
    const found = buildingsOf(owned(gen.objects, 3));
    // The cabin, homes 1 to 3 and the police post, in the doors' order.
    expect(found.map((b) => b.id)).toEqual(doors.map((d) => d.id));
    expect(found).toHaveLength(5);
    expect(found.map((b) => b.home)).toEqual([null, 1, 2, 3, null]);
    expect(found.map((b) => b.owner)).toEqual([null, 'agent-1', 'agent-2', 'agent-3', null]);
    for (const [n, b] of found.entries()) {
      const d = doors[n];
      expect(b.area).toEqual(d.state.area);
      expect(b.floorH).toBe(d.pos.h);
      expect(b.door).toEqual({ side: d.state.side, x: d.pos.x, y: d.pos.y });
    }
    for (const k of [1, 2, 3]) {
      const home = gen.objects.find((o) => o.kind === 'home' && o.state.slot === k)!;
      expect(found.find((b) => b.home === k)!.area).toEqual(home.state.area);
    }
    expect(WALL_TOP_M).toBe(2.75);
  });

  it('a version-1 island has no buildings and no roof zones', () => {
    const gen = generateWorld({ ...fullWorld(1), worldgenVersion: 1 });
    expect(buildingsOf(gen.objects)).toEqual([]);
    const zone = zoneOf(buildingsOf(gen.objects), gen.grid.dims);
    const { nx, ny, nh } = gen.grid.dims;
    let zoned = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) for (const k of [0, nh >> 2, nh >> 1, nh - 1]) if (zone(i, j, k) !== -1) zoned++;
    expect(zoned).toBe(0);
  });

  it('a door an agent hung is not a building', () => {
    const hung: WorldObject = {
      id: 'door#20', kind: 'door', name: 'door', pos: { x: 3, y: 4, h: 1 }, radius: 0.5,
      state: { open: false, closed: true, side: 'north', owner: 'agent-1', built: true, room: [] },
    };
    expect(buildingsOf([hung])).toEqual([]);
    // Nor is a door whose area isn't a rectangle.
    expect(buildingsOf([{ ...hung, state: { ...hung.state, area: { x0: 1, x1: 2 } } }])).toEqual([]);
  });
});
