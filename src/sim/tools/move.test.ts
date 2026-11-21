import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FailStreaks } from '../../run/failStreaks';
import { B } from '../../shared/blocks';
import { bigWorld, classicWorld, defaultRunConfig, fullWorld } from '../../shared/config';
import type { RunEvent } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { nearestFlower } from '../flowers';
import { People } from '../people';
import { StuckWatch } from '../rescue';
import { sightOf } from '../sight';
import { makeWorld } from '../testing';
import { REACH, World } from '../world';
import { generateWorld } from '../worldgen';
import { ALL_TOOLS, toolsFor } from './index';
import { makeParty, type Party } from './party';
import { executeCall } from './registry';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

const tools = ALL_TOOLS;
let rig: Rig;
beforeAll(() => { rig = makeRig(); });
beforeEach(() => rig.reset());
const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, tools);
const walkTo = (target: string, secs = 600) => {
  rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target } }], tools);
  return stepUntilIdle(rig.q, rig.ctx, tools, secs);
};

describe('go_to', () => {
  it('arrives at the pond', () => {
    expect(walkTo('pond', 300).join('\n')).toMatch(/go_to: You arrived at the pond\./);
  });
  it('mentions swimming in the arrival message', () => {
    expect(walkTo('pond', 300).join('\n')).toMatch(/\(you swam \d+ m\)/);
  });
  it('climbs to the lookout', () => {
    walkTo('lookout');
    expect(rig.ctx.agent.pos.h).toBeGreaterThanOrEqual(14);
  });
  it('counts a tree (blocked cell) as arrived within 1.5 m', () => {
    const tree = [...rig.ctx.world.objects.values()].find((o) => o.kind === 'tree')!;
    expect(walkTo(tree.id).join('\n')).toMatch(/go_to: You arrived at the/);
  });
  it('stops beside the furniture it goes to, on the floor, never on top of it', () => {
    const { world, agent } = rig.ctx;
    const floor = world.restingHeight(14, 3);
    for (const kind of ['desk', 'table', 'chest', 'bed', 'fireplace', 'well']) {
      const o = [...world.objects.values()].find((x) => x.kind === kind)!;
      agent.pos = { x: 14, y: 3, h: floor };                                  // the middle of the house
      expect(walkTo(o.id).join('\n'), kind).toMatch(/go_to: You arrived at the [^(]+\(\w+#\d+\)\.$/);
      expect(agent.pos.h, kind).toBeLessThanOrEqual(floor + 0.25);
      expect(Math.hypot(agent.pos.x - o.pos.x, agent.pos.y - o.pos.y), kind).toBeLessThanOrEqual(1.5);
    }
  });
  it('stops beside the well when going to the place "well", not on top of it', () => {
    const { world, agent } = rig.ctx;
    const ground = world.restingHeight(14, 3);
    agent.pos = { x: 14, y: 3, h: ground };
    expect(walkTo('well').join('\n')).toBe('go_to: You arrived at the well.');
    expect(agent.pos.h).toBeLessThanOrEqual(ground + 0.25);
  });
  it('fails clearly on impossible targets', () => {
    expect(call('go_to', { target: 'atlantis' }).message).toMatch(/Known places/);
    expect(call('go_to', { target: '0,70' }).ok).toBe(false);
    expect(call('go_to', { target: '' }).ok).toBe(false);
    expect(call('go_to', { target: 'stone#99999' }).ok).toBe(false);
  });
  it('open sea inside the boundary does not throw and stays inside the world', () => {
    const r = call('go_to', { target: '0,57' });
    expect(typeof r.message).toBe('string');
    expect(Math.hypot(rig.ctx.agent.pos.x, rig.ctx.agent.pos.y)).toBeLessThanOrEqual(rig.ctx.world.boundaryR);
  });
  it('reports how far short it stopped when the spot cannot be reached', () => {
    const w = makeWorld('flat');
    w.boundaryR = 10;
    const r2 = makeRig(w);
    w.addObject('flag', 'far flag', { x: 20, y: 0, h: 1 }, 0.1);
    r2.q.accept(r2.ctx, [{ tool: 'go_to', args: { target: 'flag#1' } }], tools);
    const out = stepUntilIdle(r2.q, r2.ctx, tools, 200).join('\n');
    expect(out).toMatch(/go_to: You can't get all the way there; you stopped \d+ m away\./);
  });

  // Housekeeping part 2 (H1 item 45): at (2.125, −28.875) on the Full island a 1 m step of the ground runs through a walk-map
  // cell, so the cell stands at 4 m and the voxel column at the step's foot at 3 m: a body there plans from its own column
  // (a split start). Its walk to the column beside it, on the same ground in the same cell, went nowhere.
  it('from the foot of a step inside its walk-map cell, walks to the spot beside it in that cell', () => {
    const { agent } = rig.ctx;
    agent.pos = { x: 2.125, y: -28.875, h: 3 };
    expect(rig.ctx.nav.heightAt(2.125, -28.875)).toBe(4);
    expect(walkTo('2.375,-28.875', 30).join('\n')).toBe('go_to: You arrived at the spot.');
    expect(agent.pos).toEqual({ x: 2.375, y: -28.875, h: 3 });
  });
});

/** The flower cells (any colour) whose columns' centres lie within r metres of p. */
function flowerCellsNear(w: World, p: { x: number; y: number }, r: number): number[] {
  const out: number[] = [];
  const [ci, cj] = w.grid.cellOf(p.x, p.y, 0);
  const n = Math.ceil(r / 0.25);
  for (let j = cj - n; j <= cj + n; j++) {
    for (let i = ci - n; i <= ci + n; i++) {
      if (dist2(p, w.grid.centerOf(i, j, 0)) > r) continue;
      for (let k = 0; k < w.grid.dims.nh; k++) if (FLOWER_BLOCKS.includes(w.grid.get(i, j, k))) out.push(w.grid.index(i, j, k));
    }
  }
  return out;
}
const FLOWER_BLOCKS: number[] = [B.FlowerRed, B.FlowerYellow, B.FlowerWhite];

describe('go_to the flowers YOU SEE lists (Task 1.6)', () => {
  it('walks to the nearest flower in sight for "flowers", "flowers (growing)" or "the flowers"', () => {
    for (const target of ['flowers', 'flowers (growing)', 'the flowers']) {
      rig.reset();
      const { world, agent } = rig.ctx;
      // No flower within 2 m of the well: on seed 1's island of world version 3 (Task TR) a few grow there, so they go.
      const well = world.places.find((p) => p.name === 'well')!;
      for (const c of flowerCellsNear(world, well.center, 2)) world.grid.data[c] = B.Air;
      agent.pos = { x: well.center.x, y: well.center.y, h: world.grid.standH(well.center.x, well.center.y) };
      const flower = nearestFlower(world, agent.pos, sightOf(world, agent))!;
      expect(flower, target).not.toBeNull();
      expect(dist2(agent.pos, flower.at), target).toBeGreaterThan(REACH);
      expect(call('go_to', { target }).message, target).toMatch(/^You set off for the flowers \(about \d+ m\)\.$/);
      expect(walkTo(target).join('\n'), target).toMatch(/go_to: You arrived at the flowers\./);
      expect(dist2(agent.pos, flower.at), target).toBeLessThanOrEqual(REACH);
    }
  });

  it('with no flowers in sight it says so as before', () => {
    const flat = makeRig(makeWorld('flat'));
    expect(executeCall(flat.ctx, { tool: 'go_to', args: { target: 'flowers' } }, tools).message).toBe("You don't see any flowers nearby.");
  });
});

// Each test builds a Big island of its own, some seconds on a busy computer (H1: load flakes).
describe('go_to home (Task 1.9)', { timeout: 60_000 }, () => {
  it("walks Purple to her own home, not Yellow's next door", () => {
    const w = new World(bigWorld(1), generateWorld(bigWorld(1)), 3600);
    const r = makeRig(w);
    const homes = [...w.objects.values()].filter((o) => o.kind === 'home');
    homes[3].state.owner = 'agent-4'; homes[4].state.owner = 'agent-5';
    r.ctx.agent.id = 'agent-5';
    r.ctx.agent.pos = { x: homes[3].pos.x + 2, y: homes[3].pos.y + 4, h: homes[3].pos.h };
    const res = executeCall(r.ctx, { tool: 'go_to', args: { target: 'home' } }, tools);
    expect(res.activity).toMatchObject({ kind: 'walk', goal: expect.stringContaining(homes[4].id) });
  });
});

describe('wait and jump', () => {
  it('wait takes 1 to 120 seconds only', () => {
    expect(call('wait', { seconds: 0 }).message).toBe('seconds must be between 1 and 120.');
    expect(call('wait', { seconds: 5 }).activity?.kind).toBe('wait');
  });
  it('jump returns a jump activity', () => {
    expect(call('jump').activity?.kind).toBe('jump');
  });
});

describe('stop (Ruling FX)', () => {
  it('is an instant tool every agent has in every run, neutrally described, with no parameters', () => {
    const def = ALL_TOOLS.find((t) => t.name === 'stop')!;
    expect(def).toMatchObject({ kind: 'instant', category: 'idle', params: {}, description: "Stop what you're doing and stand still." });
    for (const world of [classicWorld(1), fullWorld(1), bigWorld(1)]) expect(toolsFor(defaultRunConfig(world)).map((t) => t.name)).toContain('stop');
  });
});

describe('go_to an agent by name (Task 4.3)', () => {
  /** Red and Blue on a flat island; Red keeps a people book. */
  function party() {
    const p = makeParty(2);
    const people = new People();
    p.ctx('Red').sys.people = people;
    return { p, people };
  }
  const walk = (p: Party, target: string): string[] => {
    p.decide('Red', [{ tool: 'go_to', args: { target } }]);
    return p.tick(60).Red;
  };
  const goEvent = (p: Party) => p.events.filter((e) => e.type === 'action' && e.tool === 'go_to').at(-1) as { ok: boolean } | undefined;

  it("go_to a name out of sight walks to where it was last seen, and fails when it isn't there any more (Ruling MS)", () => {
    const { p, people } = party();
    const stuck = new StuckWatch();
    p.ctx('Red').sys.stuck = stuck;
    const [arrived, failed] = [vi.spyOn(stuck, 'walkArrived'), vi.spyOn(stuck, 'walkFailed')];
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    people.see(p.world);
    p.place('Blue', -20, -20);                                     // 28 m off now: out of sight
    expect(p.call('Red', 'go_to', { target: 'Blue' }).message).toMatch(/^You set off for where you last saw Blue \(about \d+ m\)\.$/);
    expect(walk(p, 'Blue')).toEqual(["go_to: You arrived where you last saw Blue. Blue isn't here now."]);
    expect(goEvent(p)?.ok).toBe(false);                            // a failed call: news (Ruling LZ), and repeats feed the failing notice
    expect(dist2(p.body('Red').pos, { x: 10, y: 0 })).toBeLessThanOrEqual(REACH);
    // The walk itself got there: the rescue watch counts an arrival, never a failed walk (Ruling LM's streak).
    expect([arrived.mock.calls.length, failed.mock.calls.length]).toEqual([1, 0]);
  });

  it('asked again where it already stands, it fails the same way: three raise the failing notice (Ruling MS, Task 1.4)', () => {
    const { p, people } = party();
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    people.see(p.world);
    p.place('Blue', -20, -20);
    const streaks = new FailStreaks();
    for (let i = 0; i < 3; i++) {                                   // the first walks there; the next two start on the spot
      expect(walk(p, 'Blue')).toEqual(["go_to: You arrived where you last saw Blue. Blue isn't here now."]);
      const ev = goEvent(p) as Extract<RunEvent, { type: 'action' }>;
      expect(ev.ok).toBe(false);
      streaks.note(ev);
    }
    expect(p.events.filter((e) => e.type === 'action' && e.tool === 'go_to')).toHaveLength(3);
    expect(streaks.take(p.body('Red').id)).toEqual(["go_to has failed 3 times: you arrived where you last saw Blue. Blue isn't here now."]);
  });

  it('go_to a name last seen at a spot no walk reaches now walks as near as it can, and fails in the stopped-short words (H1)', () => {
    const { p, people } = party();
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    people.see(p.world);
    p.place('Blue', -20, -20);                                     // out of sight
    // A ring of tall stone round where Blue stood: no way in.
    const w = p.world;
    for (let x = 8; x <= 12; x += 0.25) {
      for (let y = -2; y <= 2; y += 0.25) {
        const d = Math.hypot(x - 10, y);
        if (d < 1.5 || d > 2) continue;
        const [i, j, k0] = w.grid.cellOf(x, y, w.grid.standH(x, y));
        for (let k = k0; k < k0 + 16; k++) w.setBlock(i, j, k, B.Stone);
      }
    }
    p.ctx('Red').nav.rebuild(7, -3, 13, 3);
    expect(p.call('Red', 'go_to', { target: 'Blue' }).message).toMatch(/^You set off for where you last saw Blue \(about \d+ m\)\.$/);
    expect(walk(p, 'Blue')).toEqual([expect.stringMatching(/^go_to: You can't get all the way there; you stopped \d+ m away\.$/)]);
    expect(goEvent(p)?.ok).toBe(false);
    expect(dist2(p.body('Red').pos, { x: 10, y: 0 })).toBeGreaterThan(1.5);   // outside the ring
  });

  it('go_to a name seen only lying dead walks to where the body was seen, not refused (Ruling MR)', () => {
    const { p, people } = party();
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    p.kill('Blue');
    people.see(p.world);
    p.place('Red', -20, -20);                                      // the body 36 m off: out of sight
    expect(p.call('Red', 'go_to', { target: 'Blue' }).message).toMatch(/^You set off for where you last saw Blue \(about \d+ m\)\.$/);
    expect(walk(p, 'Blue')).toEqual(['go_to: You arrived where you last saw Blue. Blue is here.']);
  });

  it('… and says it is here when it is', () => {
    const { p, people } = party();
    p.place('Red', 8, 0);
    p.place('Blue', 20, 0);
    people.see(p.world);
    p.place('Red', -10, 0);                                        // 30 m off now: out of sight
    expect(walk(p, 'Blue')).toEqual(['go_to: You arrived where you last saw Blue. Blue is here.']);
  });

  it('go_to a name never seen is refused', () => {
    const { p } = party();
    p.place('Red', 0, 0);
    p.place('Blue', 25, 25);
    expect(p.call('Red', 'go_to', { target: 'Blue' })).toMatchObject({ ok: false, message: "You haven't seen Blue yet, so you don't know where to look." });
  });

  it('go_to a name in sight walks to it as before', () => {
    const { p } = party();
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);                                        // never swept: in sight is enough
    expect(p.call('Red', 'go_to', { target: 'Blue' }).message).toMatch(/^You set off for Blue \(about \d+ m\)\.$/);
    expect(walk(p, 'Blue')).toEqual(['go_to: You arrived at Blue.']);
  });

  it('a hider out of sight is looked for where it was last seen, like anyone else out of sight (Ruling GH)', () => {
    const { p, people } = party();
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    people.see(p.world);
    p.body('Blue').anim = 'crouch';                                // hiding 10 m off: out of sight, and not told apart
    for (const target of ['Blue', 'blue', 'Blue (agent)']) {
      expect(p.call('Red', 'go_to', { target }).message, target).toMatch(/^You set off for where you last saw Blue \(about \d+ m\)\.$/);
    }
    expect(walk(p, 'Blue')).toEqual(['go_to: You arrived where you last saw Blue. Blue is here.']);   // within 4 m, a hider is seen
  });

  it('without a people book it walks to the agent as before', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 25, 25);
    expect(p.call('Red', 'go_to', { target: 'Blue' }).message).toMatch(/^You set off for Blue \(about \d+ m\)\.$/);
  });

  it("the target param says an agent's name leads to where you last saw them", () => {
    expect(tools.find((t) => t.name === 'go_to')!.params.target.description)
      .toBe("A place, an id, an agent's name (to where you last saw them) or x,y.");   // Task 4.12's shorter copy
  });
});
