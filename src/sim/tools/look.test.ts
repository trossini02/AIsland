import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withAgent } from '../testing';
import { ALL_TOOLS, toolsFor } from './index';
import { executeCall, RecordBook, setToolErrorLogger } from './registry';
import { makeRig, type Rig } from './testkit';

const tools = ALL_TOOLS;
let rig: Rig;
beforeAll(() => { rig = makeRig(); });
beforeEach(() => rig.reset());
const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, tools);

describe('registry', () => {
  it('rejects unknown tools and bad args with the exact messages', () => {
    expect(call('fly')).toEqual({ ok: false, message: 'There is no tool called "fly".' });
    expect(call('go_to').message).toBe('go_to needs "target".');
    expect(call('wait', { seconds: 500 }).message).toBe('seconds must be between 1 and 120.');
  });
  it('catches a tool that throws', () => {
    const boom = { ...ALL_TOOLS[0], name: 'boom', params: {}, run: () => { throw new Error('x'); } };
    const logged: [string, unknown][] = [];
    const old = setToolErrorLogger((tool, error) => logged.push([tool, error]));
    try {
      expect(executeCall(rig.ctx, { tool: 'boom', args: {} }, [boom])).toEqual({ ok: false, message: "That didn't work." });
    } finally {
      setToolErrorLogger(old);
    }
    expect(logged).toHaveLength(1);
    expect(logged[0][0]).toBe('boom');
    expect(logged[0][1]).toEqual(new Error('x'));
  });
  it('toolsFor lists the available tools sorted by name', () => {
    const names = toolsFor(rig.ctx.run).map((t) => t.name);
    expect(names).toEqual([...names].sort());
    expect(names).toEqual(expect.arrayContaining(['look_around', 'examine', 'check_map', 'go_to', 'jump', 'wait']));
  });
  it('RecordBook emits only when an existing best is beaten', () => {
    const book = new RecordBook();
    const seen: unknown[] = [];
    const emit = (e: unknown) => seen.push(e);
    book.check('agent-1', 'throw', 10, 'm', emit);
    book.check('agent-1', 'throw', 8, 'm', emit);
    expect(seen).toEqual([]);
    book.check('agent-1', 'throw', 12, 'm', emit);
    expect(seen).toEqual([{ type: 'record', agentId: 'agent-1', what: 'throw', value: 12, unit: 'm' }]);
  });
});

describe('look_around', () => {
  it('lists the ball 3 m away and the ground underfoot', () => {
    const m = call('look_around').message;
    expect(m).toMatch(/ball#1/);
    expect(m).toMatch(/standing on/i);
  });
  it('lists at most 30 entries', () => {
    const { world, agent } = rig.ctx;
    const added = Array.from({ length: 40 }, (_, i) => world.addItem('stone', { x: agent.pos.x + 1 + i * 0.1, y: agent.pos.y, h: agent.pos.h }));
    const lines = call('look_around').message.split('\n').filter((l) => l.startsWith('- '));
    expect(lines).toHaveLength(30);
    for (const it of added) world.removeItem(it.id);
  });
  it('does not list the agent itself', () => {
    expect(call('look_around').message).not.toMatch(/- Red/);
  });
  it("marks whose an item is, as the observation does, so nobody takes another's by accident (spec §11.3, Task 6.4B)", () => {
    const { world, agent } = rig.ctx;
    const blue = withAgent(world, 'Blue');
    const at = (dx: number) => ({ ...agent.pos, x: agent.pos.x + dx });
    const mine = world.addItem('stick', at(1));
    mine.owner = agent.id;
    const theirs = world.addItem('stick', at(1.5));
    theirs.owner = blue.id;
    const free = world.addItem('stick', at(2));
    const m = call('look_around').message;
    expect(m).toContain(`- stick (${mine.id}) (yours), `);
    expect(m).toContain(`- stick (${theirs.id}) (Blue's), `);
    expect(m).toContain(`- stick (${free.id}), `);
    for (const it of [mine, theirs, free]) world.removeItem(it.id);
    world.agents.delete(blue.id);
  });
});

describe('examine', () => {
  it('describes an item', () => {
    expect(call('examine', { target: 'ball#1' }).message).toMatch(/bouncy ball/);
  });
  it('describes every object on the Full island, not only its name', () => {
    const { world, agent } = rig.ctx;
    for (const o of world.objects.values()) {
      agent.pos = { ...o.pos, x: o.pos.x + 1 };
      const m = call('examine', { target: o.id }).message;
      expect(m, o.id).toMatch(new RegExp(`^${o.name} \\(${o.id}\\): [A-Z].{10,}\\.`));
    }
    const fireplace = [...world.objects.values()].find((o) => o.kind === 'fireplace')!;
    agent.pos = { ...fireplace.pos, x: fireplace.pos.x + 1 };
    expect(call('examine', { target: fireplace.id }).message).toMatch(/: A .+\. It is not lit\.$/);
  });
  it('reads a sign', () => {
    const { world, agent } = rig.ctx;
    const s = world.addObject('sign', 'wooden sign', { ...agent.pos, x: agent.pos.x + 2 }, 0.3, { text: 'Gone fishing' });
    expect(call('examine', { target: s.id }).message).toMatch(/Gone fishing/);
    world.removeObject(s.id);
  });
  it('shows what another agent holds and does', () => {
    const { world, agent } = rig.ctx;
    const blue = withAgent(world, 'Blue');
    blue.pos = { ...agent.pos, x: agent.pos.x + 2 };
    blue.inventory = ['ball#1'];
    blue.anim = 'walk';
    const m = call('examine', { target: 'Blue' }).message;
    expect(m).toMatch(/Blue/);
    expect(m).toMatch(/holding/);
    expect(m).toMatch(/walking/);
    world.agents.delete(blue.id);
  });
  it('says plainly when another agent is dead or knocked down', () => {
    const { world, agent } = rig.ctx;
    const blue = withAgent(world, 'Blue');
    blue.pos = { ...agent.pos, x: agent.pos.x + 2 };
    [blue.alive, blue.anim] = [false, 'dead'];
    expect(call('examine', { target: 'Blue' }).message).toBe('Blue is dead, holding nothing.');
    expect(call('look_around', {}).message).toContain('Blue (dead)');
    [blue.alive, blue.anim, blue.stunnedUntil] = [true, 'idle', world.t + 10];
    expect(call('examine', { target: 'Blue' }).message).toBe('Blue is knocked down, holding nothing.');
    expect(call('look_around', {}).message).toContain('Blue (knocked down)');
    world.agents.delete(blue.id);
  });
  it('shows what another agent carries as piles, as its Holding line does (Ruling NM)', () => {
    const { world, agent } = rig.ctx;
    const blue = withAgent(world, 'Blue');
    blue.pos = { ...agent.pos, x: agent.pos.x + 2 };
    const carry = (kind: 'stick' | 'pickaxe' | 'juice'): string => {
      const it = world.addItem(kind, { ...blue.pos });
      it.heldBy = blue.id;
      it.owner = blue.id;
      blue.inventory.push(it.id);
      return it.id;
    };
    for (let n = 0; n < 7; n++) carry('stick');
    const pickaxe = carry('pickaxe');
    carry('stick');
    carry('juice');
    carry('juice');
    expect(call('examine', { target: 'Blue' }).message).toBe(`Blue is standing, holding 8 sticks, pickaxe (${pickaxe}), 2 cups of juice.`);
    for (const id of blue.inventory) world.removeItem(id);
    world.agents.delete(blue.id);
  });
  it('is too far to see past the sight range', () => {
    rig.ctx.agent.pos = { x: 0, y: 40, h: rig.ctx.agent.pos.h };
    expect(call('examine', { target: 'lookout' }).message).toBe("That's too far away to see clearly.");
  });
  it('fails clearly on a typo', () => {
    expect(call('examine', { target: 'atlantis' })).toMatchObject({ ok: false });
  });
});

describe('check_map', () => {
  it('gives the time, where you are and every place', () => {
    const m = call('check_map').message;
    expect(m).toMatch(/Day 1, 08:00[\s\S]*house/);
    expect(m).toMatch(/pond[\s\S]*lookout/);
    expect(m).toMatch(/You are at/);
  });
});
