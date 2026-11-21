import { describe, expect, it, vi } from 'vitest';
import { dist2 } from '../../../shared/geometry';
import type { WorldObject } from '../../../shared/entities';
import { BIG } from '../../../sim/worldgen/bigLayout';
import type { WorldView } from '../world/WorldView';
import { jumpLift } from '../world/gait';
import { B } from '../../../shared/blocks';
import { fullWorld } from '../../../shared/config';
import { WORK_KINDS } from '../../../shared/events';
import { fishingSpot } from '../world/workPoses';
import {
  LINEUP_POSES, burstKinds, burstSpot, generated, lineupCount, lineupLoop, lineupMove, lineupSpot, lineupX, sceneOf, type SceneName,
} from './demoScenes';

// Task 5.1: the picture scenes of the world demo. Their spots come from the generated world, so a layout move moves them.

const NAMES: SceneName[] = [
  'house-outside', 'house-inside', 'door', 'bed', 'bed-partners', 'chest-open', 'attack', 'attack-zombie-hits', 'market', 'onsen', 'port',
  'village-night', 'village-crowd', 'village-five', 'big-town',
];
const scene = (n: SceneName) => sceneOf(n)!;
type Rect = { x0: number; x1: number; y0: number; y1: number };
const inside = (o: WorldObject, r: { x0: number; x1: number; y0: number; y1: number }) => o.pos.x > r.x0 && o.pos.x < r.x1 && o.pos.y > r.y0 && o.pos.y < r.y1;

describe('the picture scenes', () => {
  it('knows all fifteen scenes, and nothing else', () => {
    expect(NAMES).toHaveLength(15);
    expect(NAMES.every((n) => sceneOf(n))).toBe(true);
    expect(NAMES.every((n) => sceneOf(n)!.name === n)).toBe(true);
    expect(sceneOf('nope')).toBeNull();
  });

  it('puts every agent on dry ground inside the island', () => {
    for (const n of NAMES) {
      const s = scene(n);
      const gen = generated(s.world);
      const { x0, y0, nx, ny } = gen.grid.dims;
      for (const [id, x, y] of s.frame(gen).agents) {
        expect(x > x0 && x < x0 + nx * 0.25 && y > y0 && y < y0 + ny * 0.25, `${n} ${id} inside`).toBe(true);
        expect(gen.grid.standH(x, y), `${n} ${id} dry`).toBeGreaterThan(0.1);
      }
    }
  }, 30_000);                                                                     // it makes each scene's island (Task 5.11: Big with ten homes too)

  it("lays the bed scene's sleeper at a bed inside home 1", () => {
    const s = scene('bed');
    const gen = generated(s.world);
    const [a] = s.frame(gen).agents;
    expect(a[5]).toBe('sleep');
    const bed = gen.objects.find((o) => o.kind === 'bed' && inside(o, BIG.homes[0]))!;
    expect(dist2(bed.pos, { x: a[1], y: a[2] })).toBeLessThan(0.3);
  });

  it("lays the bed-partners scene's two sleepers in home 1's one bed, seen from close by and steeply, so home 1's roof is cut (Task 5.9)", () => {
    const s = scene('bed-partners');
    const gen = generated(s.world);
    const f = s.frame(gen);
    expect(f.agents.map((a) => [a[0], a[5]])).toEqual([['agent-1', 'sleep'], ['agent-2', 'sleep']]);
    const bed = gen.objects.find((o) => o.kind === 'bed' && inside(o, BIG.homes[0]))!;
    for (const a of f.agents) expect(dist2(bed.pos, { x: a[1], y: a[2] })).toBeLessThan(0.3);
    // Looking down 45 degrees or more from under 30 m at a point inside home 1: its roof is cut (roofCut.chooseCuts).
    const [east, up, south] = s.camera.from, d = Math.hypot(east, up, south);
    expect(Math.asin(up / d)).toBeGreaterThan(Math.PI / 4);
    expect(d).toBeLessThan(30);
    const [ax, ay] = s.camera.at, r = BIG.homes[0];
    expect(ax > r.x0 && ax < r.x1 && ay > r.y0 && ay < r.y1).toBe(true);
  });

  it("plays the door scene: home 1's door opens, on a copy (Task 5.9)", () => {
    const s = scene('door');
    const gen = generated(s.world);
    const view = { applyDelta: vi.fn() };
    s.play!(view as unknown as WorldView, gen);
    expect(view.applyDelta).toHaveBeenCalledTimes(1);
    const [door] = view.applyDelta.mock.calls[0][0].objectsChanged as WorldObject[];
    expect(door.kind).toBe('door');
    expect(door.state.slot).toBe(1);
    expect(door.state.open).toBe(true);
    expect(gen.objects.find((o) => o.id === door.id)!.state.open).toBe(false);
    // Its agent walks up from outside, clear of the door's swing into the room.
    const [a] = s.frame(gen).agents;
    expect(a[2]).toBeLessThan(door.pos.y);
  });

  it('plays the chest-open scene: something goes into the common chest by the square, on a copy (Task 5.9)', () => {
    const s = scene('chest-open');
    const gen = generated(s.world);
    const view = { applyDelta: vi.fn() };
    s.play!(view as unknown as WorldView, gen);
    const [chest] = view.applyDelta.mock.calls[0][0].objectsChanged as WorldObject[];
    expect(chest.kind).toBe('chest');
    expect(chest.state.common).toBe(true);
    expect((chest.state.items as unknown[]).length).toBe(1);
    expect(gen.objects.find((o) => o.id === chest.id)!.state.items).toEqual([]);
    expect(dist2(chest.pos, { x: s.camera.at[0], y: s.camera.at[1] })).toBeLessThan(0.01);
    expect(s.step).toBe(0.3);
  });

  it("stands the attack scene's agent 0.8–1.2 m from its zombie, holding an axe", () => {
    const s = scene('attack');
    const gen = generated(s.world);
    const f = s.frame(gen);
    const z = f.zombies!.find(([id]) => id === 'z1')!;
    expect(dist2({ x: f.agents[0][1], y: f.agents[0][2] }, { x: z[1], y: z[2] })).toBeGreaterThan(0.8);
    expect(dist2({ x: f.agents[0][1], y: f.agents[0][2] }, { x: z[1], y: z[2] })).toBeLessThan(1.2);
    expect(s.held!['agent-1']!.map((h) => h.kind)).toEqual(['axe']);
  });

  it("plays the attack scene's strike: its own frame again, with agent 1's hit on z1 (Task 5.3)", () => {
    const s = scene('attack');
    const gen = generated(s.world);
    const view = { pushFrame: vi.fn() };
    s.play!(view as unknown as WorldView, gen);
    expect(view.pushFrame).toHaveBeenCalledTimes(1);
    const f = view.pushFrame.mock.calls[0][0];
    expect({ ...f, fx: undefined }).toEqual({ ...s.frame(gen), fx: undefined });
    expect(f.fx).toEqual([{ t: s.frame(gen).t, kind: 'strike', by: 'agent-1', target: 'z1' }]);
  });

  it("plays the zombie's hit back on the same spot: z1 strikes agent 1 (Task 5.7)", () => {
    const s = scene('attack-zombie-hits');
    const gen = generated(s.world);
    expect(s.frame(gen)).toEqual(scene('attack').frame(gen));
    expect(s.camera).toEqual(scene('attack').camera);
    const view = { pushFrame: vi.fn() };
    s.play!(view as unknown as WorldView, gen);
    expect(view.pushFrame.mock.calls[0][0].fx).toEqual([{ t: s.frame(gen).t, kind: 'strike', by: 'z1', target: 'agent-1' }]);
  });

  // Task 5.12 (from Task 5.9's review): the frame-time scene has the ten agents the gate wants, in a village of ten homes.
  it('fills the night village of ten homes with its ten agents, five of them in their own beds', () => {
    const s = scene('village-night');
    const gen = generated(s.world);
    expect(s.world.homes).toBe(10);
    expect(s.agents.length).toBe(10);
    const f = s.frame(gen);
    expect(f.agents.map((a) => a[0]).sort()).toEqual(s.agents.map((a) => a.id).sort());   // each once
    expect(f.zombies!.map(([id]) => id)).toEqual(['z1', 'z2', 'z3']);
    const sleepers = f.agents.filter((a) => a[5] === 'sleep');
    expect(sleepers.map((a) => a[0])).toEqual(['agent-1', 'agent-2', 'agent-3', 'agent-6', 'agent-7']);
    for (const a of sleepers) {
      const home = gen.objects.find((o) => o.kind === 'home' && o.state.slot === Number(a[0].split('-')[1]))!;
      const bed = gen.objects.find((o) => o.kind === 'bed' && inside(o, home.state.area as Rect))!;
      expect(dist2(bed.pos, { x: a[1], y: a[2] }), a[0]).toBeLessThan(0.3);
    }
    expect(f.agents.find((a) => a[0] === 'agent-9')![5]).toBe('sit');
  });

  // Task 5.12: Task 5.1's five-agent night village stays, so the frame time compares like with like against a build from
  // before Stage 5 (which holds five agents at most), from the very same camera as the ten.
  it('keeps the five-agent night village of Task 5.1: three asleep in their own beds, three zombies, the same camera', () => {
    const s = scene('village-five');
    const gen = generated(s.world);
    expect(s.agents.length).toBe(5);
    const f = s.frame(gen);
    expect(f.zombies!.map(([id]) => id)).toEqual(['z1', 'z2', 'z3']);
    const sleepers = f.agents.filter((a) => a[5] === 'sleep');
    expect(sleepers.map((a) => a[0])).toEqual(['agent-1', 'agent-2', 'agent-3']);
    sleepers.forEach((a, k) => {
      const bed = gen.objects.find((o) => o.kind === 'bed' && inside(o, BIG.homes[k]))!;
      expect(dist2(bed.pos, { x: a[1], y: a[2] })).toBeLessThan(0.3);
    });
    expect(s.camera).toEqual(scene('village-night').camera);
  });

  // Task 5.12 (Review Focus 3): ten agents and eight zombies at night, two partners in one bed, and the camera close and
  // steep over that house, so its roof is cut while they lie under it.
  it('crowds the night village: eight zombies, agents 1 and 2 in home 1\'s bed, the camera steep over home 1', () => {
    const s = scene('village-crowd');
    const gen = generated(s.world);
    expect(s.agents.length).toBe(10);
    const f = s.frame(gen);
    expect(f.zombies!).toHaveLength(8);
    const bed1 = gen.objects.find((o) => o.kind === 'bed' && inside(o, BIG.homes[0]))!;
    for (const id of ['agent-1', 'agent-2']) {
      const a = f.agents.find((x) => x[0] === id)!;
      expect(a[5], id).toBe('sleep');
      expect(dist2(bed1.pos, { x: a[1], y: a[2] }), id).toBeLessThan(0.3);
    }
    for (const [id, x, y] of f.zombies!) {
      expect(gen.objects.some((o) => o.kind === 'home' && inside({ pos: { x, y } } as never, o.state.area as Rect)), `${id} outside every house`).toBe(false);
    }
    const [dx, up, dz] = s.camera.from;
    expect(Math.atan2(up, Math.hypot(dx, dz))).toBeGreaterThan(Math.PI / 4);          // steep enough to cut home 1's roof
    expect(inside({ pos: { x: s.camera.at[0], y: s.camera.at[1] } } as never, BIG.homes[0])).toBe(true);
  });

  it('gives every home its owner, as a run does', () => {
    const s = scene('village-night');
    const objs = s.objects!(generated(s.world));
    for (let k = 1; k <= s.agents.length; k++) {
      expect(objs.find((o) => o.kind === 'home' && o.state.slot === k)!.state.owner, `home ${k}`).toBe(`agent-${k}`);
    }
  });

  it('keeps the generated world as it was (the owners go on copies)', () => {
    const s = scene('village-night');
    const gen = generated(s.world);
    s.objects!(gen);
    expect(gen.objects.find((o) => o.kind === 'home')!.state.owner).toBeNull();
  });
});

describe("the lineup's motion (Task 5.4)", () => {
  it('walks, runs and swims towards the camera at the sim\'s speeds, back at the start at once each loop', () => {
    for (const [pose, speed] of [['walk', 1.4], ['run', 3.5], ['swim', 0.8]] as const) {
      const a = lineupMove(pose, 0.2), b = lineupMove(pose, 0.4);
      expect(a.anim, pose).toBe(pose);
      expect((b.dy - a.dy) / 0.2, pose).toBeCloseTo(speed, 6);
      const loop = lineupLoop(pose)!;
      expect(Math.round(loop / 0.2) * 0.2, pose).toBeCloseTo(loop, 9);            // a loop ends on a frame
      expect(lineupMove(pose, loop - 0.001).dy, pose).toBeGreaterThan(lineupMove(pose, loop).dy);
      expect(Math.abs(lineupMove(pose, loop / 2).dy), pose).toBeLessThan(0.1);    // about its spot
    }
  });

  it('climbs up, or down, a metre at the sim\'s climbing speed', () => {
    expect(lineupMove('climb', 0.4).dh - lineupMove('climb', 0.2).dh).toBeCloseTo(0.1, 6);
    expect(lineupMove('climb_down', 0.4).dh - lineupMove('climb_down', 0.2).dh).toBeCloseTo(-0.1, 6);
    expect(lineupMove('climb_down', 0.2).anim).toBe('climb');
    expect(lineupMove('climb_down', 0).dh).toBeCloseTo(1, 6);
  });

  it("jumps every 1.2 s on the sim's arc, standing between jumps; the rest stand still", () => {
    expect(lineupMove('jump', 0.2)).toEqual({ dy: 0, dh: 0, anim: 'idle' });
    const up = lineupMove('jump', 0.6);
    expect(up.anim).toBe('jump');
    expect(up.dh).toBeCloseTo(jumpLift(0.4), 9);
    expect(lineupMove('jump', 1.1).anim).toBe('idle');
    expect(lineupMove('jump', 1.8)).toEqual(lineupMove('jump', 0.6));
    for (const pose of ['idle', 'sleep', 'sit', 'carry', 'dead', 'crouch'] as const) {
      expect(lineupMove(pose, 0.7), pose).toEqual({ dy: 0, dh: 0, anim: pose });
      expect(lineupLoop(pose), pose).toBeNull();
    }
  });
});

describe('the lineup at work (Task 5.6)', () => {
  it('shows a job or a knocked-down body as its act, over a body that stands', () => {
    for (const act of [...WORK_KINDS, 'knocked'] as const) {
      expect(LINEUP_POSES, act).toContain(act);
      expect(lineupMove(act, 0.7), act).toEqual({ dy: 0, dh: 0, anim: 'idle', act });
      expect(lineupLoop(act), act).toBeNull();
    }
  });

  it('stands where `&at=` says: its own spot by default, or the edge of the pond', () => {
    expect(lineupSpot(null)).toEqual({ x: 0, y: 30 });
    expect(lineupSpot('nowhere')).toEqual({ x: 0, y: 30 });
    expect(lineupSpot('pond')).not.toEqual(lineupSpot(null));
    expect(lineupX(lineupSpot(null), 0)).toBeCloseTo(-3.2, 9);
    expect(lineupX(lineupSpot(null), 4)).toBeCloseTo(3.2, 9);
  });

  // Task 3.11: `&count=N` (1 to 10, else the five) stands that many in the lineup, centred on the same spot.
  it('with `&count=10` the ten stand centred on its spot, evenly apart, on dry and level ground; five stand as before', () => {
    expect([null, '', '0', '11', '2.5', 'ten', '1', '10', '7'].map(lineupCount)).toEqual([5, 5, 5, 5, 5, 5, 1, 10, 7]);
    const spot = lineupSpot(null);
    for (let i = 0; i < 5; i++) expect(lineupX(spot, i, 5), `the five: ${i}`).toBe(lineupX(spot, i));
    const xs = Array.from({ length: 10 }, (_, i) => lineupX(spot, i, 10));
    expect(xs[0] + xs[9]).toBeCloseTo(2 * spot.x, 9);
    for (let i = 1; i < 10; i++) expect(xs[i] - xs[i - 1], `gap ${i}`).toBeCloseTo(xs[1] - xs[0], 9);
    expect(xs[1] - xs[0]).toBeGreaterThan(1);                                       // shoulder to shoulder, not overlapping
    const g = generated(fullWorld(1)).grid;
    const middle = g.standH(spot.x, spot.y);
    xs.forEach((x, i) => {
      const [ci, cj] = g.cellOf(x, spot.y, 0);
      expect(g.get(ci, cj, g.topAny(ci, cj)), `agent ${i + 1} at ${x.toFixed(2)}: dry`).not.toBe(B.Water);
      expect(Math.abs(g.standH(x, spot.y) - middle), `agent ${i + 1} at ${x.toFixed(2)}: level with the middle`).toBeLessThan(1);
    });
  });

  it("at the pond's edge the first of the five has the pond 1.5 to 3 m ahead (it faces the camera, south), and all five stand on dry land", () => {
    const g = generated(fullWorld(1)).grid;
    const spot = lineupSpot('pond');
    for (let i = 0; i < 5; i++) {
      for (const dx of [-0.25, 0, 0.25]) {               // its feet, either side
        const x = lineupX(spot, i) + dx;
        const [ci, cj] = g.cellOf(x, spot.y, 0);
        expect(g.get(ci, cj, g.topAny(ci, cj)), `agent ${i + 1} at ${x.toFixed(2)}: dry`).not.toBe(B.Water);
        expect(g.standH(x, spot.y), `agent ${i + 1}: on land`).toBeGreaterThan(0.25);
      }
    }
    const x = lineupX(spot, 0);
    const water = fishingSpot(g, x, spot.y, g.standH(x, spot.y), 180)!;
    expect(water).not.toBeNull();
    expect(water.y - spot.y).toBeGreaterThan(1.5);
    expect(water.y - spot.y).toBeLessThan(3);
  });
});

describe('the lineup falls (Task 5.7 fix round 1)', () => {
  it("a body that falls stands through the picture's play and drops dead on its last frame (6003.2 s), standing again after", () => {
    expect(LINEUP_POSES).toContain('fall');
    expect(lineupMove('fall', 6000).anim).toBe('idle');
    expect(lineupMove('fall', 6003).anim).toBe('idle');
    expect(lineupMove('fall', 6003.2).anim).toBe('dead');
    expect(lineupMove('fall', 6004).anim).toBe('idle');
    expect(lineupLoop('fall')).toBeNull();
  });
});

describe('the burst picture (Task 5.5)', () => {
  it('names the kinds it knows, in order, and drops the rest', () => {
    expect(burstKinds('chips,nope,sparks')).toEqual(['chips', 'sparks']);
    expect(burstKinds(null)).toEqual([]);
  });

  it('puts the bursts 0.6 m apart, centred on the lineup', () => {
    const spots = [0, 1, 2, 3].map((i) => burstSpot(i, 4, { x: 10, y: 30 }));
    expect(spots[1].x - spots[0].x).toBeCloseTo(0.6, 9);
    expect((spots[0].x + spots[3].x) / 2).toBeCloseTo(10, 9);
  });
});
