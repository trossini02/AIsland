import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_TOOLS } from './index';
import { executeCall } from './registry';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

let rig: Rig;
beforeEach(() => { rig = makeRig(); });
const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, ALL_TOOLS);
/** The signs agents wrote: the market's own sign (Task 5.1) has no author. */
const signs = () => [...rig.ctx.world.objects.values()].filter((o) => o.kind === 'sign' && o.state.author !== undefined);

describe('write_sign', () => {
  it('takes 5 s, then a sign stands at the agent feet', () => {
    expect(call('write_sign', { text: 'Fresh water: east' }).activity).toMatchObject({ kind: 'timed', untilT: 5 });
    expect(signs()).toHaveLength(0);
    rig.q.accept(rig.ctx, [{ tool: 'write_sign', args: { text: 'Fresh water: east' } }], ALL_TOOLS);
    const lines = stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30);
    expect(lines.join('\n')).toMatch(/write_sign: /);
    expect(signs()).toHaveLength(1);
    expect(signs()[0].state).toMatchObject({ text: 'Fresh water: east', author: 'agent-1' });
    expect(signs()[0].pos.x).toBeCloseTo(rig.ctx.agent.pos.x, 6);
  });
  it('rejects empty and over-long text', () => {
    expect(call('write_sign', { text: '   ' }).ok).toBe(false);
    expect(call('write_sign', { text: 'x'.repeat(201) }).ok).toBe(false);
    expect(call('write_sign', { text: 'x'.repeat(200) }).ok).toBe(true);
  });
  it('allows at most 50 signs in the world', () => {
    for (let n = 0; n < 50; n++) rig.ctx.world.addObject('sign', 'sign', { x: n, y: 0, h: 1 }, 0.3, { text: 'x', author: 'agent-2', t: 0 });
    expect(call('write_sign', { text: 'one more' })).toEqual({ ok: false, message: 'There are already 50 signs on the island.' });
  });
});

describe('write_in_sand', () => {
  it('fails on grass', () => {
    const { agent, world } = rig.ctx;
    agent.pos = { x: 14, y: 6.5, h: world.grid.standH(14, 6.5) };
    expect(call('write_in_sand', { text: 'hi' })).toEqual({ ok: false, message: 'You can only write in sand on a beach.' });
  });
  it('works on the south beach, and fades after a day', () => {
    const { agent, world } = rig.ctx;
    const beach = world.places.find((p) => p.name === 'south beach')!;
    agent.pos = { x: beach.center.x, y: beach.center.y, h: world.grid.standH(beach.center.x, beach.center.y) };
    world.clock.t = 100;
    expect(call('write_in_sand', { text: 'SOS' }).ok).toBe(true);
    const w = [...world.objects.values()].find((o) => o.kind === 'sand_writing')!;
    expect(w.state).toMatchObject({ text: 'SOS', author: 'agent-1', t: 100, expiresT: 100 + 3600 });
    world.expireObjects();
    expect(world.objects.has(w.id)).toBe(true);
    world.clock.t = 3700;
    world.expireObjects();
    expect(world.objects.has(w.id)).toBe(false);
  });
  it('rejects text over 60 characters', () => {
    expect(call('write_in_sand', { text: 'x'.repeat(61) }).ok).toBe(false);
  });
});
