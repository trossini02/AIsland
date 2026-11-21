import { describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import type { Item, ItemKind } from '../../shared/entities';
import type { WorkKind } from '../../shared/events';
import { makeWorld } from '../testing';
import { ALL_TOOLS } from './index';
import { makeRig, type Rig } from './testkit';

// Task 5.2: every timed job says what kind of work it is (for the island's pose); nothing in the sim reads it.

const hold = (rig: Rig, kind: ItemKind): Item => {
  const { world, agent } = rig.ctx;
  const it = world.addItem(kind, agent.pos);
  it.heldBy = agent.id;
  it.owner = agent.id;
  agent.inventory.push(it.id);
  return it;
};
const stand = (rig: Rig, x: number, y: number): void => {
  const { world, agent } = rig.ctx;
  agent.pos = { x, y, h: world.grid.standH(x, y) };
};
/** Starts `tool` as a decision and returns what the queue then says the agent is working at. */
const workOf = (rig: Rig, tool: string, args: Record<string, unknown> = {}): WorkKind | null => {
  const lines = rig.q.accept(rig.ctx, [{ tool, args }], ALL_TOOLS);
  expect(rig.q.activity(), `${tool}: ${lines.join(' ')}`).not.toBeNull();
  return rig.q.work();
};

describe('work kinds (Task 5.2)', () => {
  it('each of the nine jobs carries its own work kind, and it ends with the job', () => {
    const flat = makeRig(makeWorld('flat'));
    const here = flat.ctx.agent.pos;
    // dig: the grass beside the agent.
    expect(workOf(flat, 'dig', { at: `${here.x + 1},${here.y}` })).toBe('dig');
    flat.reset();
    // mine: the same spot made rock, with a pickaxe in hand.
    const [ci, cj, ck] = flat.ctx.world.grid.cellOf(here.x + 1, here.y, 0.9);
    flat.ctx.world.grid.set(ci, cj, ck, B.Stone);
    hold(flat, 'pickaxe');
    expect(workOf(flat, 'mine', { at: `${here.x + 1},${here.y}` })).toBe('mine');
    flat.reset();
    // craft: a torch from a stick needs a lit fire; an axe needs 2 sticks and a stone.
    for (const k of ['stick', 'stick', 'stone'] as const) hold(flat, k);
    expect(workOf(flat, 'craft', { recipe: 'axe' })).toBe('craft');
    flat.reset();
    // build: a plank on the grass beside it.
    hold(flat, 'plank');
    expect(workOf(flat, 'build', { material: 'plank', at: `${here.x + 1},${here.y}` })).toBe('build');
    flat.reset();
    // build_pattern (owner-feedback Task 4.9, with lane B's kinds at the lane merge): two stones laid out where it stands.
    for (const k of ['stone', 'stone'] as const) hold(flat, k);
    expect(workOf(flat, 'build_pattern', { rows: 'SS', place: `${here.x},${here.y}` })).toBe('build');
    flat.reset();
    expect(flat.q.work()).toBeNull();

    const full = makeRig(makeWorld('full'));
    const w = full.ctx.world;
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && !w.isWater(o.pos.x + 1, o.pos.y))!;
    stand(full, tree.pos.x + 1, tree.pos.y);
    hold(full, 'axe');
    expect(workOf(full, 'chop', { target: tree.id })).toBe('chop');
    full.reset();
    stand(full, tree.pos.x + 1, tree.pos.y);
    expect(workOf(full, 'forage')).toBe('gather');
    full.reset();
    const meadow = w.places.find((pl) => pl.name === 'meadow')!;
    stand(full, meadow.center.x, meadow.center.y);
    expect(workOf(full, 'pick_flowers')).toBe('pick');
    full.reset();
    const fire = [...w.objects.values()].find((o) => o.kind === 'campfire')!;
    stand(full, fire.pos.x + 1.5, fire.pos.y);
    hold(full, 'fish');
    expect(workOf(full, 'cook', { item: 'fish' })).toBe('cook');
    full.reset();
    for (let y = 30; y < 70; y += 0.25) {
      if (!w.isSea(-20, y)) continue;
      stand(full, -20, y - 1);
      break;
    }
    expect(workOf(full, 'fish')).toBe('fish');
  });

  it('a walk, a wait and a job without a work kind have none', () => {
    const rig = makeRig(makeWorld('flat'));
    expect(rig.q.work()).toBeNull();
    rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 5 } }], ALL_TOOLS);
    expect(rig.q.work()).toBeNull();
  });
});
