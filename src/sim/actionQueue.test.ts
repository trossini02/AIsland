import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '../shared/agentTypes';
import { B } from '../shared/blocks';
import type { ItemKind, WorldObject } from '../shared/entities';
import { cutShort } from './actionQueue';
import { JUMP_FOLLOW_UP } from './movement';
import { makeWorld, withAgent } from './testing';
import { REACH } from './world';
import { ALL_TOOLS } from './tools/index';
import { validateArgs, type ToolDef } from './tools/registry';
import { makeRig, stepUntilIdle, type Rig } from './tools/testkit';

const tools = ALL_TOOLS;
let rig: Rig;
beforeAll(() => { rig = makeRig(); });
beforeEach(() => rig.reset());
const step = (dt: number) => {
  const out = rig.q.step(rig.ctx, dt, tools);
  rig.ctx.world.clock.advance(dt);
  return out;
};

describe('ActionQueue', () => {
  it('an instant-only decision keeps the walk going', () => {
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools);
    step(2);
    const lines = rig.q.accept(rig.ctx, [{ tool: 'look_around', args: {} }], tools);
    expect(lines[0]).toMatch(/^look_around: /);
    expect(rig.q.current?.kind).toBe('walk');
  });
  it('a decision with a new lasting action replaces the walk', () => {
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools);
    step(2);
    rig.q.accept(rig.ctx, [{ tool: 'jump', args: {} }], tools);
    expect(rig.q.current?.kind).toBe('jump');
    expect(rig.q.pending).toEqual([]);
  });
  it('drops calls beyond the 5th', () => {
    const calls = Array.from({ length: 7 }, () => ({ tool: 'check_map', args: {} }));
    const lines = rig.q.accept(rig.ctx, calls, tools);
    expect(lines).toContain('Only the first 5 actions were used.');
    expect(lines.filter((l) => l.startsWith('check_map: '))).toHaveLength(5);
  });
  it('runs activity calls in order, each waiting for the one before', () => {
    rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 2 } }, { tool: 'look_around', args: {} }, { tool: 'wait', args: { seconds: 3 } }], tools);
    expect(rig.q.current?.kind).toBe('wait');
    expect(rig.q.pending).toHaveLength(2);
    const out = stepUntilIdle(rig.q, rig.ctx, tools, 30);
    expect(out.map((l) => l.split(':')[0])).toEqual(['wait', 'look_around', 'wait']);
    expect(rig.ctx.world.t).toBeGreaterThan(4.99);
    expect(rig.ctx.world.t).toBeLessThan(5.5);
  });
  it('a failing call does not stop the ones after it', () => {
    const lines = rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'atlantis' } }, { tool: 'wait', args: { seconds: 3 } }], tools);
    expect(lines[0]).toMatch(/^go_to: .*Known places/);
    expect(rig.q.current?.kind).toBe('wait');
  });
  it('an unknown tool does not cancel the current walk', () => {
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools);
    const lines = rig.q.accept(rig.ctx, [{ tool: 'fly', args: {} }], tools);
    expect(lines).toEqual(['fly: There is no tool called "fly".']);
    expect(rig.q.current?.kind).toBe('walk');
  });
  it('an unknown parameter is reported, that call does not run, and the rest of the decision does (Ruling LN)', () => {
    const lines = rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock', speed: 'fast' } }, { tool: 'look_around', args: {} }], tools);
    expect(lines[0]).toBe('go_to: unknown parameter "speed" (it takes: target, run?, enter?).');
    expect(lines[1]).toMatch(/^look_around: /);
    expect(rig.q.current).toBeNull();
    expect(rig.events.find((e) => e.type === 'action' && e.tool === 'go_to'))
      .toMatchObject({ ok: false, message: 'unknown parameter "speed" (it takes: target, run?, enter?).', args: { target: 'big rock', speed: 'fast' } });
  });
  it('names every unknown parameter before anything else, and says when a tool takes none', () => {
    const lines = rig.q.accept(rig.ctx, [{ tool: 'throw', args: { dir: 'north', power: 3 } }, { tool: 'look_around', args: { radius: 10 } }], tools);
    expect(lines).toEqual([
      'throw: unknown parameters "dir", "power" (it takes: item, direction?, target?, strength?, angle?).',
      'look_around: unknown parameter "radius" (it takes no parameters).',
    ]);
  });
  it('args that were not a JSON object are reported, and that call does not run (Ruling LN)', () => {
    const lines = rig.q.accept(rig.ctx, [{ tool: 'go_to', args: {}, argsText: 'big rock' }, { tool: 'jump', args: {}, argsText: '[1]' }, { tool: 'look_around', args: {} }], tools);
    expect(lines).toEqual([
      'go_to: its args must be a JSON object, like {"target": "..."} (it takes: target, run?, enter?).',
      'jump: its args must be a JSON object, like {} (it takes no parameters).',
      expect.stringMatching(/^look_around: /),
    ]);
    expect(rig.q.current).toBeNull();
  });
  it('a wait while busy has its args checked the same way: a wrong one is reported and the walk goes on', () => {
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools);
    const lines = rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 3, minutes: 1 } }, { tool: 'wait', args: {}, argsText: 'three' }], tools);
    const outside = rig.q.accept(rig.ctx, [{ tool: 'wait', args: {}, outsideArgs: ['seconds'] }], tools);
    expect(lines).toEqual(['wait: unknown parameter "minutes" (it takes: seconds).', 'wait: its args must be a JSON object, like {"seconds": <number>} (it takes: seconds).']);
    expect(outside).toEqual(['wait: put its parameters inside "args", like {"tool": "wait", "args": "{\\"seconds\\": <number>}"} (found: seconds).']);
    expect(rig.q.current?.kind).toBe('walk');
  });
  it('validateArgs refuses args that are not an object at all', () => {
    const goTo = tools.find((t) => t.name === 'go_to')!;
    for (const bad of ['big rock', [1], 5, null]) {
      expect(validateArgs(goTo, bad), String(bad)).toEqual({ ok: false, message: 'its args must be a JSON object, like {"target": "..."} (it takes: target, run?, enter?).' });
    }
    expect(validateArgs(goTo, { target: 'big rock', run: null })).toEqual({ ok: true, args: { target: 'big rock' } });   // a null is a param left out
  });
  it('the call after a jump starts JUMP_FOLLOW_UP seconds into it', () => {
    rig.q.accept(rig.ctx, [{ tool: 'jump', args: {} }, { tool: 'wait', args: { seconds: 5 } }], tools);
    expect(rig.q.current?.kind).toBe('jump');
    const t0 = rig.ctx.world.t;
    step(0.05);
    expect(rig.q.current?.kind).toBe('jump');
    step(0.05);
    step(0.01);
    expect(rig.q.current?.kind).toBe('wait');
    expect(rig.ctx.world.t - t0).toBeGreaterThanOrEqual(JUMP_FOLLOW_UP);
    stepUntilIdle(rig.q, rig.ctx, tools, 30);
    expect(rig.ctx.agent.anim).toBe('idle');
  });
  it("runs a walk activity's then call on arrival", () => {
    const spot: ToolDef = {
      name: 'walk_then', stage: 1, kind: 'activity', category: 'exploring', description: 'test', params: {}, available: () => true,
      run: (ctx) => ({
        ok: true, message: 'walking',
        activity: {
          kind: 'walk', idx: 1, run: false, goal: 'the spot', then: { tool: 'check_map', args: {} },
          path: { points: [{ ...ctx.agent.pos }, { ...ctx.agent.pos, x: ctx.agent.pos.x + 2 }], modes: ['walk'], reached: true, lengthM: 2 },
        },
      }),
    };
    const all = [...tools, spot];
    rig.q.accept(rig.ctx, [{ tool: 'walk_then', args: {} }], all);
    const out = stepUntilIdle(rig.q, rig.ctx, all, 30);
    expect(out.map((l) => l.split(':')[0])).toEqual(['walk_then', 'check_map']);
  });
  it('emits an action event per finished call', () => {
    rig.q.accept(rig.ctx, [{ tool: 'check_map', args: {} }, { tool: 'wait', args: { seconds: 1 } }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 10);
    const actions = rig.events.filter((e) => e.type === 'action');
    expect(actions.map((e) => e.type === 'action' && e.tool)).toEqual(['check_map', 'wait']);
  });
  it('logs a hand action that walks first as one action event, though the agent hears both steps', () => {
    const ball = rig.ctx.world.items.get('ball#1')!;
    expect(Math.hypot(ball.pos.x - rig.ctx.agent.pos.x, ball.pos.y - rig.ctx.agent.pos.y)).toBeGreaterThan(REACH);
    rig.q.accept(rig.ctx, [{ tool: 'pick_up', args: { item: 'ball#1' } }], tools);
    const out = stepUntilIdle(rig.q, rig.ctx, tools, 30);
    expect(out).toEqual(['pick_up: You reached the ball (ball#1).', 'pick_up: You picked up the ball (ball#1).']);
    const actions = rig.events.filter((e) => e.type === 'action');
    expect(actions.map((e) => e.type === 'action' && e.message)).toEqual(['You picked up the ball (ball#1).']);
  });
  it('says when each action began: an instant one when it ran, an activity when it started (Ruling BQ)', () => {
    const t0 = rig.ctx.world.t;
    rig.q.accept(rig.ctx, [{ tool: 'check_map', args: {} }, { tool: 'wait', args: { seconds: 2 } }, { tool: 'wait', args: { seconds: 3 } }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 20);
    const actions = rig.events.flatMap((e) => (e.type === 'action' ? [e] : []));
    expect(actions.slice(0, 2).map((e) => e.startT)).toEqual([t0, t0]);
    expect(actions[0].t).toBe(t0);
    const gap = actions[2].startT! - actions[1].t;                         // the next call starts at the top of the next step
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(actions[2].t - actions[2].startT!).toBeCloseTo(3, 0);
  });
  it('dates a hand action that walks first from the start of its walk, even when a new instant-only decision comes in between (Ruling BQ)', () => {
    const t0 = rig.ctx.world.t;
    const me = rig.ctx.agent.pos;
    const away = (it: { pos: { x: number; y: number } }) => Math.hypot(it.pos.x - me.x, it.pos.y - me.y);
    const item = [...rig.ctx.world.items.values()].filter((it) => !it.heldBy && away(it) > REACH + 1).sort((a, b) => away(a) - away(b))[0];
    expect(rig.q.accept(rig.ctx, [{ tool: 'pick_up', args: { item: item.id } }], tools)).toEqual([]);
    const seen: string[] = [];
    for (let n = 0; n < 300 && !seen.some((l) => l.includes('You reached')); n++) seen.push(...step(0.1));
    expect(seen).toEqual([expect.stringMatching(/^pick_up: You reached /)]);
    rig.q.accept(rig.ctx, [{ tool: 'check_map', args: {} }], tools);          // lands between the walk and the pick-up
    stepUntilIdle(rig.q, rig.ctx, tools, 5);
    const actions = rig.events.flatMap((e) => (e.type === 'action' ? [e] : []));
    const pick = actions.find((e) => e.tool === 'pick_up')!;
    expect(pick.startT).toBe(t0);
    expect(pick.t).toBeGreaterThan(t0 + 1);
    expect(actions.find((e) => e.tool === 'check_map')!.startT).toBeGreaterThan(t0);
  });
  it('logs on each action the time of the decision that made it, a walk-first one too when a later decision came in between (Ruling IE)', () => {
    const t0 = rig.ctx.world.t;
    const me = rig.ctx.agent.pos;
    const away = (it: { pos: { x: number; y: number } }) => Math.hypot(it.pos.x - me.x, it.pos.y - me.y);
    const item = [...rig.ctx.world.items.values()].filter((it) => !it.heldBy && away(it) > REACH + 1).sort((a, b) => away(a) - away(b))[0];
    rig.q.accept(rig.ctx, [{ tool: 'pick_up', args: { item: item.id } }], tools, t0);
    const seen: string[] = [];
    for (let n = 0; n < 300 && !seen.some((l) => l.includes('You reached')); n++) seen.push(...step(0.1));
    const later = rig.ctx.world.t - 1;                                        // the next round's own time, before it was applied
    rig.q.accept(rig.ctx, [{ tool: 'check_map', args: {} }], tools, later);
    stepUntilIdle(rig.q, rig.ctx, tools, 5);
    const actions = rig.events.flatMap((e) => (e.type === 'action' ? [e] : []));
    // The pick-up goes on first, at the top of the new decision (it had arrived), so it is logged after that round began.
    expect(actions.map((e) => [e.tool, e.decisionT])).toEqual([['pick_up', t0], ['check_map', later]]);
    expect(actions.find((e) => e.tool === 'pick_up')!.t).toBeGreaterThan(later);
  });
  it('logs no decision time on calls no decision gave it (Ruling IE)', () => {
    rig.q.accept(rig.ctx, [{ tool: 'check_map', args: {} }], tools);
    const action = rig.events.find((e) => e.type === 'action')!;
    expect('decisionT' in action).toBe(false);
  });
  it('a `use` that starts an activity is an activity decision: the old plan is dropped, the rest of the new one waits its turn', () => {
    const r = makeRig(makeWorld('flat'));
    const { world, agent } = r.ctx;
    const [i, j] = world.grid.cellOf(agent.pos.x + 1, agent.pos.y, 0);
    world.grid.set(i, j, 15, B.Stone);
    const pick = world.addItem('pickaxe', { ...agent.pos });
    pick.heldBy = agent.id;
    agent.inventory.push(pick.id);
    r.q.accept(r.ctx, [{ tool: 'wait', args: { seconds: 30 } }, { tool: 'wait', args: { seconds: 5 } }], tools);
    expect(r.q.pending).toHaveLength(1);
    const look = { tool: 'look_around', args: {} };
    const lines = r.q.accept(r.ctx, [{ tool: 'use', args: { item: 'pickaxe', target: `${agent.pos.x + 1},${agent.pos.y}` } }, look], tools);
    expect(lines).toEqual([]);
    expect(r.q.doing()).toBe('mining');
    expect(r.q.pending).toEqual([look]);
    const after = stepUntilIdle(r.q, r.ctx, tools, 60);
    expect(after.map((l) => l.split(':')[0])).toEqual(['use', 'look_around']);
  });

  it('so is a `use seed` that walks to a garden plot', () => {
    const r = makeRig(makeWorld('full'));
    const seed = r.ctx.world.addItem('seed', { ...r.ctx.agent.pos });
    seed.heldBy = r.ctx.agent.id;
    r.ctx.agent.inventory.push(seed.id);
    r.q.accept(r.ctx, [{ tool: 'wait', args: { seconds: 30 } }, { tool: 'wait', args: { seconds: 5 } }], tools);
    r.q.accept(r.ctx, [{ tool: 'use', args: { item: 'seed' } }], tools);
    expect(r.q.current?.kind).toBe('walk');
    expect(r.q.pending).toEqual([]);
  });

  it('a decision that replaces a timed activity reports it as stopped, to the agent and in the log; a replaced walk is not (Task 6.4B)', () => {
    const chore: ToolDef = {
      name: 'chore', stage: 1, kind: 'activity', category: 'working', description: 'test', params: {}, available: () => true,
      run: (ctx) => ({
        ok: true, message: 'You start doing a chore.',
        activity: { kind: 'timed', untilT: ctx.world.t + 60, label: 'doing a chore', anim: 'idle', finish: () => 'You did a chore.' },
      }),
    };
    const all = [...tools, chore];
    const t0 = rig.ctx.world.t;
    expect(rig.q.accept(rig.ctx, [{ tool: 'chore', args: {} }], all)).toEqual([]);
    step(30);
    const lines = rig.q.accept(rig.ctx, [{ tool: 'say', args: { text: 'hi' } }, { tool: 'go_to', args: { target: 'big rock' } }], all);
    expect(lines).toEqual([                                    // the chore stops when the walk really starts, after the word (Ruling FT)
      expect.stringMatching(/^say: /),
      'chore: You stopped doing a chore before it was done, because your new actions replaced it.',
    ]);
    const actions = rig.events.flatMap((e) => (e.type === 'action' ? [e] : []));
    expect(actions.find((e) => e.tool === 'chore')).toMatchObject({ ok: false, startT: t0, category: 'working' });
    expect(rig.q.doing()).toBe('walking to the big rock');
    // A walk is busy too (Ruling FW): a wait keeps it walking.
    expect(rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 4 } }], all))
      .toEqual([expect.stringMatching(/^wait: You keep walking to the big rock \(about \d+ m left\)\.$/)]);
    expect(rig.q.doing()).toBe('walking to the big rock');
    // An instant tool that starts an activity (`use pickaxe` mining) replaces a timed one the same way.
    const r = makeRig(makeWorld('flat'));
    const [i, j] = r.ctx.world.grid.cellOf(r.ctx.agent.pos.x + 1, r.ctx.agent.pos.y, 0);
    r.ctx.world.grid.set(i, j, 15, B.Stone);
    const pick = r.ctx.world.addItem('pickaxe', { ...r.ctx.agent.pos });
    pick.heldBy = r.ctx.agent.id;
    r.ctx.agent.inventory.push(pick.id);
    r.q.accept(r.ctx, [{ tool: 'chore', args: {} }], all);
    const mined = r.q.accept(r.ctx, [{ tool: 'use', args: { item: 'pickaxe', target: `${r.ctx.agent.pos.x + 1},${r.ctx.agent.pos.y}` } }], all);
    expect(mined).toEqual(['chore: You stopped doing a chore before it was done, because your new actions replaced it.']);
    expect(r.q.doing()).toBe('mining');
  });

  it('doing() describes the current activity', () => {
    expect(rig.q.doing()).toBe('standing still');
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'pond' } }], tools);
    expect(rig.q.doing()).toBe('walking to the pond');
    rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 4 } }], tools);
    expect(rig.q.doing()).toBe('walking to the pond');                 // a wait keeps a walk going (Ruling FW)
    rig.q.clear();
    rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 4 } }], tools);
    expect(rig.q.doing()).toBe('waiting');
  });
});

// Ruling FT (Task 6.5): a timed activity keeps going through a decision that has only quick actions and wait in it.
describe('a timed activity keeps going (Ruling FT)', () => {
  const standAt = (x: number, y: number) => { rig.ctx.agent.pos = { x, y, h: rig.ctx.world.grid.standH(x, y) }; };
  const give = (kind: ItemKind) => {
    const it = rig.ctx.world.addItem(kind, { ...rig.ctx.agent.pos });
    it.heldBy = rig.ctx.agent.id;
    it.owner = rig.ctx.agent.id;
    rig.ctx.agent.inventory.push(it.id);
  };
  /** A forest tree still standing, with dry ground and no other object within 2 m of the spot `dx` metres east of it. */
  const tree = (dx = 1): WorldObject => {
    const all = [...rig.ctx.world.objects.values()];
    return all.find((o) => o.kind === 'tree' && !rig.ctx.world.isWater(o.pos.x + dx, o.pos.y)
      && !all.some((p) => p !== o && Math.hypot(p.pos.x - o.pos.x - dx, p.pos.y - o.pos.y) < 2))!;
  };
  const say: ToolCall = { tool: 'say', args: { text: 'Still at it.' } };
  const wait30: ToolCall = { tool: 'wait', args: { seconds: 30 } };
  const actions = () => rig.events.flatMap((e) => (e.type === 'action' ? [e] : []));

  /** Each kind the brief names, set up where it can be done: the call, its label, its seconds and how it ends. */
  const SETUPS: Record<'chop' | 'craft' | 'fish', () => { call: ToolCall; label: string; seconds: number; done: RegExp }> = {
    chop: () => {
      const t = tree();
      standAt(t.pos.x + 1, t.pos.y);
      return { call: { tool: 'chop', args: { target: t.id } }, label: 'chopping down a tree', seconds: 60, done: /^chop: You chopped down the / };
    },
    craft: () => {
      give('log');
      return { call: { tool: 'craft', args: { recipe: 'plank' } }, label: 'crafting a plank', seconds: 10, done: /^craft: You made 4 planks\./ };
    },
    fish: () => {
      let y = 30;
      while (!rig.ctx.world.isSea(-20, y)) y += 0.25;
      standAt(-20, y - 1);                                        // dry ground one metre short of the open sea
      return { call: { tool: 'fish', args: {} }, label: 'fishing', seconds: 20, done: /^fish: (You caught a fish|You waited, but nothing bit\.)/ };
    },
  };

  it.each(['chop', 'craft', 'fish'] as const)('%s goes on through a decision of only say, then one of wait, which says so; it finishes and is logged once', (kind) => {
    const s = SETUPS[kind]();
    expect(rig.q.accept(rig.ctx, [s.call], tools)).toEqual([]);
    step(2);
    expect(rig.q.accept(rig.ctx, [say], tools)).toEqual([expect.stringMatching(/^say: /)]);
    step(2);
    expect(rig.q.accept(rig.ctx, [wait30], tools)).toEqual([`wait: You keep ${s.label} (about ${s.seconds - 4} s left).`]);
    expect(rig.q.doing()).toBe(s.label);
    expect(stepUntilIdle(rig.q, rig.ctx, tools, s.seconds)).toEqual([expect.stringMatching(s.done)]);
    expect(rig.ctx.world.t).toBeCloseTo(s.seconds, 0);           // neither restarted nor cut
    const done = actions().filter((e) => e.tool === kind);
    expect(done.map((e) => [e.ok, e.startT])).toEqual([[true, 0]]);
  });

  it.each(['chop', 'craft', 'fish'] as const)('%s, after say and wait, is cut short by a decision with a go_to, and the cut is logged (Fix A)', (kind) => {
    const s = SETUPS[kind]();
    rig.q.accept(rig.ctx, [s.call], tools);
    step(2);
    rig.q.accept(rig.ctx, [say], tools);
    rig.q.accept(rig.ctx, [wait30], tools);
    step(2);
    expect(rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools)).toEqual([`${kind}: ${cutShort(s.label)}`]);
    expect(rig.q.doing()).toBe('walking to the big rock');
    expect(actions().filter((e) => e.tool === kind)).toEqual([expect.objectContaining({ ok: false, message: cutShort(s.label), startT: 0 })]);
  });

  it('a lasting call refused at once does not cut it: the refusal is told and the chop goes on; the old plan is dropped, as at sea', () => {
    const s = SETUPS.chop();
    rig.q.accept(rig.ctx, [s.call, { tool: 'look_around', args: {} }], tools);
    step(2);
    const here = rig.ctx.agent.pos;
    const lines = rig.q.accept(rig.ctx, [
      { tool: 'go_to', args: { target: 'atlantis' } },
      { tool: 'build', args: { material: 'plank', at: `${here.x.toFixed(1)},${(here.y + 1).toFixed(1)}` } },
    ], tools);
    expect(lines).toEqual([expect.stringMatching(/^go_to: .*Known places/), expect.stringMatching(/^build: /)]);
    expect(rig.q.doing()).toBe('chopping down a tree');
    expect(rig.q.pending).toEqual([]);
    expect(stepUntilIdle(rig.q, rig.ctx, tools, 60)).toEqual([expect.stringMatching(s.done)]);
    expect(actions().filter((e) => e.tool === 'chop').map((e) => e.ok)).toEqual([true]);
  });

  it('the walk a chop makes to its tree is part of the chop: wait lets it walk on and chop', () => {
    const t = tree(5);
    standAt(t.pos.x + 5, t.pos.y);
    expect(rig.q.accept(rig.ctx, [{ tool: 'chop', args: { target: t.id } }], tools)).toEqual([]);
    for (let n = 0; n < 5; n++) step(0.1);
    const lines = rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 10 } }], tools);
    expect(lines).toEqual([expect.stringMatching(/^wait: You keep walking to the .+ \(tree#\d+\) \(about \d+ m left\)\.$/)]);
    expect(rig.q.current?.kind).toBe('walk');
    expect(stepUntilIdle(rig.q, rig.ctx, tools, 90)).toEqual([expect.stringMatching(/^chop: You reached /), expect.stringMatching(/^chop: You chopped down /)]);
  });

  it('a chop that has just reached its tree is under way for the next decision: wait lets it chop', () => {
    const t = tree(5);
    standAt(t.pos.x + 5, t.pos.y);
    rig.q.accept(rig.ctx, [{ tool: 'chop', args: { target: t.id } }], tools);
    const seen: string[] = [];
    for (let n = 0; n < 300 && !seen.length; n++) seen.push(...step(0.1));
    expect(seen).toEqual([expect.stringMatching(/^chop: You reached /)]);
    expect(rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 10 } }], tools)).toEqual(['wait: You keep chopping down a tree (about 60 s left).']);
    expect(rig.q.doing()).toBe('chopping down a tree');
  });

  it('wait with nothing under way waits, as before', () => {
    expect(rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 5 } }], tools)).toEqual([]);
    expect(rig.q.doing()).toBe('waiting');
    expect(stepUntilIdle(rig.q, rig.ctx, tools, 10)).toEqual(['wait: You finished waiting.']);
    expect(rig.ctx.world.t).toBeCloseTo(5, 5);
  });

  it('busy() says what a timed activity is with the seconds left, and a walk with the metres left, rounded up; null for a wait or nothing', () => {
    expect(rig.q.busy(rig.ctx)).toBeNull();
    rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 5 } }], tools);
    expect(rig.q.busy(rig.ctx)).toBeNull();
    rig.q.accept(rig.ctx, [SETUPS.craft().call], tools);
    step(2.5);
    expect(rig.q.busy(rig.ctx)).toEqual({ what: 'crafting a plank', left: 8, unit: 's' });
    const t = tree(5);
    standAt(t.pos.x + 5, t.pos.y);
    rig.q.accept(rig.ctx, [{ tool: 'chop', args: { target: t.id } }], tools);
    expect(rig.q.busy(rig.ctx)).toEqual({ what: `walking to the ${t.name} (${t.id})`, left: expect.any(Number), unit: 'm' });
    expect(rig.q.busy(rig.ctx)!.left).toBeGreaterThanOrEqual(2);
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools);
    expect(rig.q.busy(rig.ctx)).toEqual({ what: 'walking to the big rock', left: expect.any(Number), unit: 'm' });
  });

  it('underWay tells a job, a wait and an open-ended activity apart (Task 2.4)', () => {
    const under = () => rig.q.underWay(rig.ctx);
    expect(under()).toBeNull();                                    // standing
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools);
    expect(under()).toBe('job');                                   // a walk
    step(1);
    expect(under()).toBe('job');

    rig.reset();
    rig.q.accept(rig.ctx, [SETUPS.chop().call], tools);
    step(2);
    expect(under()).toBe('job');                                   // a timed chop

    rig.reset();
    rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 60 } }, { tool: 'look_around', args: {} }], tools);
    expect(under()).toBe('wait');                                  // its own end, whatever waits behind it
    step(30);
    expect(under()).toBe('wait');
    step(30);
    expect(rig.q.current).toBeNull();
    expect(under()).toBe('job');                                   // between its calls: the look waits for the next step
    step(0.1);
    expect(under()).toBeNull();                                    // the wait is over and the look done

    rig.reset();                                                   // a wait is never capped, so its 120 s maximum holds it
    expect(rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 100000 } }], tools)).toEqual(['wait: seconds must be between 1 and 120.']);
    expect(under()).toBeNull();

    rig.reset();
    rig.q.accept(rig.ctx, [SETUPS.craft().call, { tool: 'look_around', args: {} }], tools);
    step(10);
    expect(rig.q.current).toBeNull();
    expect(under()).toBe('job');                                   // a 2-call decision between its calls

    rig.reset();
    rig.q.accept(rig.ctx, [{ tool: 'sit', args: {} }, { tool: 'look_around', args: {} }], tools);
    expect(rig.q.doing()).toBe('sitting');
    expect(under()).toBeNull();                                    // sitting has no end: what waits behind it never runs by itself

    rig.reset();
    rig.q.accept(rig.ctx, [{ tool: 'jump', args: {} }], tools);
    expect(under()).toBeNull();                                    // a jump

    rig.reset();
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }], tools);
    rig.ctx.agent.stunnedUntil = rig.ctx.world.t + 10;
    expect(under()).toBeNull();                                    // knocked down
    rig.ctx.agent.stunnedUntil = null;

    // A follow has an end of its own (its seconds), so it is a job like a walk: asked when it ends, on news, or at the cap.
    const r = makeRig(makeWorld('flat'));
    const blue = withAgent(r.ctx.world, 'Blue');
    blue.pos = { x: r.ctx.agent.pos.x + 4, y: r.ctx.agent.pos.y, h: r.ctx.agent.pos.h };
    expect(r.q.accept(r.ctx, [{ tool: 'follow', args: { agent: 'Blue', seconds: 30 } }], tools)).toEqual([]);
    expect(r.q.doing()).toBe('following Blue');
    expect(r.q.underWay(r.ctx)).toBe('job');
  });

  it('a wait during a 30 m walk at pace 10 keeps it walking, and it arrives (Ruling FW)', () => {
    const r = makeRig(makeWorld('flat'));
    r.ctx.agent.pos = { x: -15, y: 0, h: r.ctx.world.grid.standH(-15, 0) };
    expect(r.q.accept(r.ctx, [{ tool: 'go_to', args: { target: '15,0' } }], tools)).toEqual([]);
    const told: string[] = [];
    for (let n = 1; n <= 400 && r.q.current; n++) {
      told.push(...r.q.step(r.ctx, 0.1, tools));
      r.ctx.world.clock.advance(0.1);
      if (n % 100 === 0) told.push(...r.q.accept(r.ctx, [{ tool: 'wait', args: { seconds: 10 } }], tools));   // a decision every 10 s
    }
    expect(told).toEqual([
      'wait: You keep walking to the spot (about 16 m left).',
      'wait: You keep walking to the spot (about 2 m left).',
      'go_to: You arrived at the spot.',
    ]);
    expect(r.ctx.agent.pos.x).toBeCloseTo(15, 5);
    expect(r.events.flatMap((e) => (e.type === 'action' ? [e.tool] : []))).toEqual(['go_to']);
  });

  // Review fixes (Task 6.5).
  const cutChop = 'chop: You stopped chopping down a tree before it was done, because your new actions replaced it.';

  it('a wait before a lasting call that starts is not told it kept the activity going: it was stopped', () => {
    rig.q.accept(rig.ctx, [SETUPS.chop().call], tools);
    step(10);
    expect(rig.q.accept(rig.ctx, [wait30, { tool: 'go_to', args: { target: 'big rock' } }], tools))
      .toEqual(["wait: You didn't keep chopping down a tree: a later action stopped it.", cutChop]);
    expect(rig.q.doing()).toBe('walking to the big rock');
  });

  it('a busy wait with a bad argument gets its usual error, and the activity goes on', () => {
    rig.q.accept(rig.ctx, [SETUPS.chop().call], tools);
    step(10);
    expect(rig.q.accept(rig.ctx, [{ tool: 'wait', args: { seconds: 500 } }], tools)).toEqual(['wait: seconds must be between 1 and 120.']);
    expect(rig.q.accept(rig.ctx, [{ tool: 'wait', args: {} }], tools)).toEqual(['wait: wait needs "seconds".']);
    expect(rig.q.doing()).toBe('chopping down a tree');
    expect(actions().map((e) => [e.tool, e.ok])).toEqual([['wait', false], ['wait', false]]);
  });

  it('stop (Ruling FX) ends a walk, says so, and drops what was left of the old plan; with nothing under way it says so', () => {
    expect(rig.q.accept(rig.ctx, [{ tool: 'stop', args: {} }], tools)).toEqual(["stop: You're already standing still."]);
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'big rock' } }, { tool: 'look_around', args: {} }], tools);
    step(1);
    expect(rig.q.accept(rig.ctx, [{ tool: 'stop', args: {} }], tools)).toEqual(['stop: You stand still.']);
    expect(rig.q.current).toBeNull();
    expect(rig.q.pending).toEqual([]);
    const at = { ...rig.ctx.agent.pos };
    expect(stepUntilIdle(rig.q, rig.ctx, tools, 5)).toEqual([]);
    expect(rig.ctx.agent.pos).toEqual(at);
  });

  it('stop cuts a timed activity as a new decision does (Fix A); the rest of its own decision still runs, and a wait before it is told the truth', () => {
    const s = SETUPS.chop();
    rig.q.accept(rig.ctx, [s.call, { tool: 'look_around', args: {} }], tools);
    step(10);
    const lines = rig.q.accept(rig.ctx, [wait30, { tool: 'stop', args: {} }, { tool: 'say', args: { text: 'Enough.' } }], tools);
    expect(lines).toEqual([
      "wait: You didn't keep chopping down a tree: a later action stopped it.", cutChop, 'stop: You stand still.', expect.stringMatching(/^say: /),
    ]);
    expect(rig.q.current).toBeNull();
    expect(rig.q.pending).toEqual([]);                          // the old plan's look_around is gone
    expect(actions().find((e) => e.tool === 'chop')).toMatchObject({ ok: false, startT: 0 });
    // A stop that comes after a walk in the same decision ends nothing, and what comes after it in that decision runs.
    const r = makeRig(makeWorld('flat'));
    expect(r.q.accept(r.ctx, [{ tool: 'go_to', args: { target: '3,0' } }, { tool: 'stop', args: {} }, { tool: 'check_map', args: {} }], tools)).toEqual([]);
    const out = stepUntilIdle(r.q, r.ctx, tools, 30);
    expect(out.map((l) => l.split(':')[0])).toEqual(['go_to', 'stop', 'check_map']);
    expect(out[1]).toBe("stop: You're already standing still.");
  });

  it('a sleep cut short wakes the sleeper, which gets up (Ruling FY)', () => {
    for (const cut of [{ tool: 'go_to', args: { target: 'big rock' } }, { tool: 'stop', args: {} }]) {
      rig.reset();
      const a = rig.ctx.agent;
      if (a.vitals) a.vitals.energy = 50;                       // tired enough to nap by day (below 60, Task 2.5)
      expect(rig.q.accept(rig.ctx, [{ tool: 'sleep', args: {} }], tools)).toEqual([]);
      for (let s = 0; s < 200 && !a.sleep; s++) step(0.1);     // the cabin bed is a few metres off: it walks there and lies in it
      expect(a.sleep).not.toBeNull();
      const lines = rig.q.accept(rig.ctx, [cut], tools);
      expect(lines[0]).toBe('sleep: You get up.');
      expect(a.sleep).toBeNull();
      expect(a.anim).not.toBe('sleep');
      expect(actions().filter((e) => e.tool === 'sleep').map((e) => [e.ok, e.message])).toEqual([[true, 'You get up.']]);
    }
  });
});
