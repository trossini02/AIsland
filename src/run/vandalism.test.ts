import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { defaultRunConfig, fullWorld, type AgentId } from '../shared/config';
import { ActionQueue } from '../sim/actionQueue';
import { ownerOfCell } from '../sim/law/crimes';
import { Rng } from '../sim/rng';
import { makeWorld, withAgent } from '../sim/testing';
import { ALL_TOOLS } from '../sim/tools';
import { executeCall } from '../sim/tools/registry';
import { makeRig, stepUntilIdle } from '../sim/tools/testkit';
import { feedOf } from './rounds';
import { restoreWorld, takeSnapshot } from './snapshot';

describe('smash in a run', () => {
  it('the structure cells come from the seed: a restored island has the same, and a smashed block stays smashed', () => {
    const rig = makeRig(makeWorld('full'));
    const { world, agent: red } = rig.ctx;
    withAgent(world, 'Blue');
    red.pos = { x: 10.625, y: -0.6, h: world.grid.standH(10.625, -0.6) };     // outside the house's north wall
    const h = red.pos.h + 0.6;
    const wall = world.grid.index(...world.grid.cellOf(10.625, 0.125, h));
    expect(executeCall(rig.ctx, { tool: 'smash', args: { target: `10.625,0.125,${h}` } }, ALL_TOOLS).ok).toBe(true);
    const snap = takeSnapshot({ world, notebooks: new Map(), minds: new Map(), life: 1, rng: new Rng(1), nextDecisionT: 0 });
    const back = restoreWorld(defaultRunConfig(fullWorld(1)), JSON.parse(JSON.stringify(snap)));
    expect(back.structures.size).toBe(world.structures.size);
    expect(back.grid.data[wall]).toBe(B.Air);
    expect(ownerOfCell(back, wall)).toBe('public');
  });

  it("a torn-down notice is one line in the feed: the crime line for another agent's, the notice line for one's own", () => {
    const rig = makeRig(makeWorld('flat'));
    const { world, agent: red } = rig.ctx;
    withAgent(world, 'Blue');
    world.addObject('notice_board', 'notice board', { x: red.pos.x + 1, y: red.pos.y, h: red.pos.h }, 1);
    const names: Record<string, string> = { 'agent-1': 'Red', 'agent-2': 'Blue' };
    const feedFor = (target: string) => {
      rig.events.length = 0;
      const q = new ActionQueue();
      q.accept(rig.ctx, [{ tool: 'smash', args: { target } }], ALL_TOOLS);
      stepUntilIdle(q, rig.ctx, ALL_TOOLS, 5);
      return rig.events.map((e) => feedOf(e, (id: AgentId) => names[id])).filter((f) => f !== null).map((f) => [f.kind, f.text]);
    };
    const blues = rig.ctx.sys.board!.post('agent-2', 'Swim at noon', 0);
    expect(feedFor(blues.id)).toEqual([['crime', `committed a crime: vandalism against Blue (${blues.id}).`]]);
    const mine = rig.ctx.sys.board!.post('agent-1', 'Old news', 0);
    expect(feedFor(mine.id)).toEqual([['notice', `took down ${mine.id}.`]]);
  });
});
