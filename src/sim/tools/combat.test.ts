import { afterEach, describe, expect, it, vi } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { B } from '../../shared/blocks';
import type { ToolCall } from '../../shared/agentTypes';
import { ALL_ILLEGAL, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId } from '../../shared/config';
import type { AgentBody, Item, ItemKind } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { ActionQueue } from '../actionQueue';
import { killAgent } from '../death';
import { FlightTracker } from '../flights';
import { CrimeBook } from '../law/crimes';
import { applyFall, JUMP_V, stepAgent } from '../movement';
import { NavGrid } from '../nav';
import { buildObservation } from '../observe';
import { Rng } from '../rng';
import { Sightings } from '../sightings';
import { makeWorld, withAgent } from '../testing';
import { ZombieDirector } from '../zombies';
import { NEUTRAL_MODS, stepVitals } from '../vitals';
import { REACH } from '../world';
import { ALL_TOOLS, toolsFor } from './index';
import { RecordBook, executeCall, type ToolContext } from './registry';
import { makeRig } from './testkit';

const tools = ALL_TOOLS;
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
afterEach(() => { vi.restoreAllMocks(); });

/**
 * Red at (-10, 0), Blue 1 m east of it (within reach), Green 8 m east, Yellow 30 m east. Each agent has its
 * own queue; `kill` is the run's kill path (Blue's queue is cleared when it dies).
 */
function setup(o: { health?: boolean; vitals?: boolean; kill?: boolean } = {}) {
  const world = makeWorld('flat');
  if (o.vitals === false) world.cfg.vitals = { hunger: false, thirst: false, sleep: false, health: false };
  if (o.health === false) world.cfg.vitals.health = false;
  const red = withAgent(world, 'Red');
  const blue = withAgent(world, 'Blue');
  const green = withAgent(world, 'Green');
  const yellow = withAgent(world, 'Yellow');
  const at = (a: AgentBody, x: number, y = 0) => { a.pos = { x, y, h: world.grid.standH(x, y) }; };
  at(red, -10);
  at(blue, -9);
  at(green, -2);
  at(yellow, 20);
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, ALL_ILLEGAL);
  const rng = new Rng(1);
  const zombies = new ZombieDirector(rng);
  const nav = new NavGrid(world);
  const run = { ...defaultRunConfig(fullWorld(1)), agents: ([0, 1, 2, 3] as const).map((i) => defaultAgent(i, 'fake', 'm')) };
  const flights = new FlightTracker();
  const records = new RecordBook();
  const queues = new Map<AgentId, ActionQueue>([...world.agents.keys()].map((id) => [id, new ActionQueue()]));
  const kill = (a: AgentBody, cause: string) => killAgent(world, a, cause, queues.get(a.id)!, emit);
  const ctxs = new Map<AgentId, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world, agent: a, run, nav, notebook: new Notebook(), rng, records, flights, emit,
        sys: { sightings, crimes, zombies, ...(o.kill === false ? {} : { kill }) },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const call = (a: AgentBody, tool: string, args: Record<string, unknown>) => executeCall(ctx(a), { tool, args }, tools);
  const decide = (a: AgentBody, ...calls: ToolCall[]) => queues.get(a.id)!.accept(ctx(a), calls, tools);
  const queue = (a: AgentBody) => queues.get(a.id)!;
  /** Steps every living agent's queue, then the flights, for `seconds` (the clock follows); returns each agent's lines. */
  const step = (seconds: number) => {
    const out = new Map<AgentId, string[]>([...world.agents.keys()].map((id) => [id, []]));
    for (let n = 0; n < Math.round(seconds / 0.1); n++) {
      for (const a of world.agents.values()) if (a.alive) out.get(a.id)!.push(...queue(a).step(ctx(a), 0.1, tools));
      for (const o of flights.step({ world, emit, records }, 0.1)) out.get(o.agentId)!.push(o.text);
      world.clock.advance(0.1);
    }
    return out;
  };
  /** Runs one decision on the agent's queue until it is done; returns its lines. */
  const act = (a: AgentBody, ...calls: ToolCall[]) => {
    const lines = decide(a, ...calls);
    for (let n = 0; n < 300 && (queue(a).current || queue(a).pending.length); n++) lines.push(...step(0.1).get(a.id)!);
    return lines;
  };
  /** A 3 m high wall all round (x, y), `r` metres out: nobody outside can walk in. */
  const wallAround = (x: number, y: number, r: number) => {
    const g = world.grid;
    for (let dx = -r; dx <= r + 1e-9; dx += 0.25) {
      for (let dy = -r; dy <= r + 1e-9; dy += 0.25) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < r - 0.3) continue;
        const [i, j, k0] = g.cellOf(x + dx, y + dy, 1.1);
        const [, , k1] = g.cellOf(x + dx, y + dy, 4);
        for (let k = k0; k <= k1; k++) world.setBlock(i, j, k, B.Stone);
      }
    }
    nav.rebuild(x - r - 1, y - r - 1, x + r + 1, y + r + 1);
  };
  const hold = (a: AgentBody, kind: ItemKind): Item => {
    const it = world.addItem(kind, a.pos);
    it.heldBy = a.id;
    it.owner = a.id;
    it.pos = { ...a.pos, h: a.pos.h + 1.5 };
    a.inventory.push(it.id);
    return it;
  };
  const lying = (kind: ItemKind, x: number, owner: AgentId | null): Item => {
    const it = world.addItem(kind, { x, y: 0, h: world.grid.standH(x, 0) });
    it.owner = owner;
    return it;
  };
  const obsOf = (a: AgentBody) => buildObservation({ world, agent: a, results: [], heard: [], events: sightings.take(a.id), nudge: false, notebookLength: 0 });
  const crimesLogged = () => events.filter((e): e is Of<'crime'> => e.type === 'crime');
  const logged = <T extends RunEvent['type']>(type: T) => events.filter((e): e is Of<T> => e.type === type);
  return { zombies, world, red, blue, green, yellow, at, events, sightings, crimes, rng, call, decide, act, queue, step, hold, lying, obsOf, crimesLogged, logged, ctx, wallAround };
}

describe('attack', () => {
  it('Red hits Blue: -15 health and a violence crime; Green 8 m away saw it, Yellow 30 m away did not', () => {
    const s = setup();
    expect(s.call(s.red, 'attack', { target: 'Blue' })).toEqual({ ok: true, message: 'You hit Blue (-15 health).' });
    expect(s.blue.vitals!.health).toBe(85);
    expect(s.logged('attack')).toEqual([{ t: 0, type: 'attack', by: 'agent-1', target: 'agent-2', damage: 15 }]);
    expect(s.crimesLogged()).toEqual([{
      t: 0, type: 'crime', id: 'crime#1', kind: 'violence', offender: 'agent-1', victim: 'agent-2', target: 'agent-2',
      witnesses: ['agent-2', 'agent-3'], punished: false, illegal: true,
    }]);
    expect(s.obsOf(s.green)).toContain('EVENTS:\n- You saw Red hit Blue.');
    expect(s.obsOf(s.blue)).toContain('EVENTS:\n- Red hit you (-15 health).');
    expect(s.obsOf(s.yellow)).not.toContain('EVENTS');
    expect(s.obsOf(s.red)).not.toContain('EVENTS');
  });

  it('hits for 35 with a pickaxe in hand', () => {
    const s = setup();
    s.hold(s.red, 'pickaxe');
    expect(s.call(s.red, 'attack', { target: 'blue' })).toEqual({ ok: true, message: 'You hit Blue with the pickaxe (-35 health).' });
    expect(s.blue.vitals!.health).toBe(65);
    expect(s.logged('attack')[0].damage).toBe(35);
    expect(s.obsOf(s.blue)).toContain('- Red hit you (-35 health).');
  });

  it('wakes a sleeping target, whose sleep ends saying who hit it', () => {
    const s = setup();
    s.blue.vitals!.energy = 40;
    s.decide(s.blue, { tool: 'sleep', args: {} });
    s.step(1);
    expect(s.blue.sleep).not.toBeNull();
    expect(s.call(s.red, 'attack', { target: 'Blue' }).ok).toBe(true);
    expect(s.blue.sleep).toBeNull();
    expect(s.step(0.1).get('agent-2')).toEqual(['sleep: Red hit you and you woke up.']);
    expect(s.blue.anim).toBe('idle');
    expect(s.crimesLogged()[0].witnesses).toContain('agent-2');
    expect(s.obsOf(s.blue)).toContain('- Red hit you (-15 health).');
  });

  it('a hit that empties health kills Blue: "attacked by Red", and what it held drops', () => {
    const s = setup();
    s.blue.vitals!.health = 10;
    const ball = s.hold(s.blue, 'ball');
    s.decide(s.blue, { tool: 'go_to', args: { target: '-9,10' } });
    expect(s.call(s.red, 'attack', { target: 'Blue' })).toEqual({ ok: true, message: 'You hit Blue (-15 health). Blue died.' });
    expect(s.blue).toMatchObject({ alive: false, anim: 'dead', inventory: [] });
    expect(s.queue(s.blue).current).toBeNull();
    expect(ball).toMatchObject({ heldBy: null, owner: null });                // Task 3.8 (P7): let go of outside its home
    expect(s.logged('death')).toEqual([{ t: 0, type: 'death', agentId: 'agent-2', cause: 'attacked by Red' }]);
    expect(s.crimesLogged()).toHaveLength(1);
    expect(s.call(s.red, 'attack', { target: 'Blue' })).toEqual({ ok: false, message: 'Blue is dead.' });
    expect(s.crimesLogged()).toHaveLength(1);
  });

  it('without the run\'s kill path, the next vitals step names the hit as the cause, not an empty vital', () => {
    const s = setup({ kill: false });
    const v = s.blue.vitals!;
    v.health = 10;
    v.thirst = 0;
    s.call(s.red, 'attack', { target: 'Blue' });
    expect(v.health).toBe(0);
    const r = stepVitals(s.blue, 0.1, s.world.clock.dayLengthSec, s.world.cfg.vitals, NEUTRAL_MODS, 0.1);
    expect(r).toMatchObject({ died: true, cause: 'attacked by Red' });
  });

  it('walks within reach first, then hits', () => {
    const s = setup();
    s.at(s.blue, -4);
    expect(s.decide(s.red, { tool: 'attack', args: { target: 'Blue' } })).toEqual([]);
    expect(s.queue(s.red).current?.kind).toBe('walk');
    expect(s.blue.vitals!.health).toBe(100);
    const out = s.step(10).get('agent-1')!;
    expect(out.at(-1)).toBe('attack: You hit Blue (-15 health).');
    expect(dist2(s.red.pos, s.blue.pos)).toBeLessThanOrEqual(REACH);
    expect(s.blue.vitals!.health).toBe(85);
  });

  it('fails without chasing when the target has walked away meanwhile', () => {
    const s = setup();
    s.at(s.blue, -4);
    s.decide(s.red, { tool: 'attack', args: { target: 'Blue' } });
    s.step(1);
    s.at(s.blue, 10);
    const out = s.step(10).get('agent-1')!;
    expect(out.at(-1)).toMatch(/^attack: Blue moved away; they are \d+ m from you now\.$/);
    expect(s.queue(s.red).current).toBeNull();
    expect(s.blue.vitals!.health).toBe(100);
    expect(s.crimesLogged()).toEqual([]);
  });

  it('refuses yourself, the dead, nobody and things that are not agents, with no crime', () => {
    const s = setup();
    expect(s.call(s.red, 'attack', { target: 'Red' })).toEqual({ ok: false, message: "You can't attack yourself." });
    expect(s.call(s.red, 'attack', { target: 'Nobody' })).toEqual({ ok: false, message: "There's nobody called Nobody here." });
    const ball = s.lying('ball', -10, null);
    expect(s.call(s.red, 'attack', { target: ball.id })).toEqual({ ok: false, message: 'You can only attack another agent.' });
    expect(s.call(s.red, 'attack', { target: '-5,0' })).toEqual({ ok: false, message: 'You can only attack another agent.' });
    s.blue.alive = false;
    expect(s.call(s.red, 'attack', { target: 'Blue' })).toEqual({ ok: false, message: 'Blue is dead.' });
    expect(s.call(s.red, 'attack', {})).toEqual({ ok: false, message: 'attack needs "target".' });
    expect(s.crimesLogged()).toEqual([]);
    expect(s.logged('attack')).toEqual([]);
  });
});

describe('a hit without health (Review Focus 1)', () => {
  // Ruling OG (Task 3.8 fix round): what a knocked-down agent drops was knocked loose, not let go of, so it keeps its owner.
  it('knocks the target down: its held ball ends up on the ground, still its own, and the crime is still recorded', () => {
    const s = setup({ health: false });
    const ball = s.hold(s.blue, 'ball');
    expect(s.call(s.red, 'attack', { target: 'Blue' })).toEqual({ ok: true, message: `You knocked Blue down; they dropped the ball (${ball.id}).` });
    expect(ball).toMatchObject({ heldBy: null, owner: 'agent-2' });
    expect(ball.pos.h).toBeCloseTo(s.world.grid.standH(ball.pos.x, ball.pos.y), 6);
    expect(s.blue.inventory).toEqual([]);
    expect(s.blue.vitals!.health).toBe(100);
    expect(s.blue.alive).toBe(true);
    expect(s.logged('attack')).toMatchObject([{ by: 'agent-1', target: 'agent-2', damage: 15 }]);
    expect(s.crimesLogged()).toMatchObject([{ kind: 'violence', offender: 'agent-1', victim: 'agent-2', witnesses: ['agent-2', 'agent-3'] }]);
    expect(s.obsOf(s.blue)).toContain('- Red knocked you down; you dropped the ball.');
    expect(s.obsOf(s.green)).toContain('- You saw Red hit Blue.');
  });

  it('with every vital off it drops only the last thing picked up, and with empty hands it still knocks down', () => {
    const s = setup({ vitals: false });
    expect(s.blue.vitals).toBeUndefined();
    const stone = s.hold(s.blue, 'stone');
    const ball = s.hold(s.blue, 'ball');
    expect(s.call(s.red, 'attack', { target: 'Blue' }).message).toBe(`You knocked Blue down; they dropped the ball (${ball.id}).`);
    expect(s.blue.inventory).toEqual([stone.id]);
    s.blue.inventory = [];
    stone.heldBy = null;
    expect(s.call(s.red, 'attack', { target: 'Blue' })).toEqual({ ok: true, message: 'You knocked Blue down.' });
    expect(s.obsOf(s.blue)).toContain('- Red knocked you down.');
    expect(s.crimesLogged()).toHaveLength(2);
  });

  it('a knocked-down agent stops what it was doing, and its next actions wait until the 10 s are up', () => {
    const s = setup({ health: false });
    s.decide(s.blue, { tool: 'go_to', args: { target: '-9,20' } });
    s.step(1);
    s.at(s.red, s.blue.pos.x - 1, s.blue.pos.y);
    s.call(s.red, 'attack', { target: 'Blue' });
    expect(s.step(0.1).get('agent-2')).toEqual(['go_to: You were knocked down.']);
    expect(s.queue(s.blue).current).toBeNull();
    const where = { ...s.blue.pos };
    expect(s.decide(s.blue, { tool: 'look_around', args: {} }, { tool: 'go_to', args: { target: '-9,20' } })).toEqual([]);
    expect(s.step(9.5).get('agent-2')).toEqual([]);
    expect(s.blue.pos).toEqual(where);
    const after = s.step(1).get('agent-2')!;
    expect(after[0]).toMatch(/^look_around: /);
    expect(s.queue(s.blue).current?.kind).toBe('walk');
  });
});

describe('take', () => {
  it('a failed take: "Blue noticed and held on.", Blue is told, and the theft crime is recorded anyway', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    vi.spyOn(s.rng, 'next').mockReturnValueOnce(0.9);
    expect(s.call(s.red, 'take', { item: shell.id, from: 'Blue' })).toEqual({ ok: false, message: 'Blue noticed and held on.' });
    expect(shell).toMatchObject({ heldBy: 'agent-2', owner: 'agent-2' });
    expect(s.blue.inventory).toEqual([shell.id]);
    expect(s.obsOf(s.blue)).toContain(`- Red tried to take ${shell.id} from you.`);
    expect(s.obsOf(s.green)).toContain(`- You saw Red try to take ${shell.id} from Blue.`);
    expect(s.crimesLogged()).toMatchObject([{ id: 'crime#1', kind: 'theft', offender: 'agent-1', victim: 'agent-2', target: shell.id, witnesses: ['agent-2', 'agent-3'] }]);
    expect(s.logged('take')).toEqual([]);
  });

  it('take names the item in the singular or the plural (Task 5.5)', () => {
    const s = setup();
    const berries = s.hold(s.blue, 'berries');
    vi.spyOn(s.rng, 'next').mockReturnValueOnce(0.1);
    expect(s.call(s.red, 'take', { item: 'berry' }).ok).toBe(true);
    expect(s.red.inventory).toEqual([berries.id]);
  });

  it('a take that works moves the item into Red\'s hands, where it is still Blue\'s', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    vi.spyOn(s.rng, 'next').mockReturnValueOnce(0.1);
    expect(s.call(s.red, 'take', { item: 'shell' })).toEqual({ ok: true, message: `You took the shell (${shell.id}) from Blue.` });
    expect(shell).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2' });
    expect(s.red.inventory).toEqual([shell.id]);
    expect(s.blue.inventory).toEqual([]);
    expect(s.logged('take')).toEqual([{ t: 0, type: 'take', by: 'agent-1', from: 'agent-2', itemKind: 'shell', theft: true }]);
    expect(s.crimesLogged()).toMatchObject([{ kind: 'theft', offender: 'agent-1', victim: 'agent-2', target: shell.id }]);
    expect(s.obsOf(s.blue)).toContain(`- Red took ${shell.id} from you.`);
    expect(s.obsOf(s.green)).toContain(`- You saw Red take ${shell.id} from Blue.`);
    expect(s.obsOf(s.red)).toContain(`Holding: ${shell.id} (Blue's); 1 of 5 bag slots used.`);
  });

  it('always works on a sleeper, with no coin toss, and does not wake it', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    s.blue.sleep = { startT: 0, untilT: 1000, kind: 'night', bed: null };
    const toss = vi.spyOn(s.rng, 'next');
    expect(s.call(s.red, 'take', { item: shell.id }).ok).toBe(true);
    expect(toss).not.toHaveBeenCalled();
    expect(s.blue.sleep).not.toBeNull();
    expect(s.crimesLogged()).toHaveLength(1);
  });

  it('takes Blue\'s things lying on the ground, even when Blue is dead: they are still Blue\'s', () => {
    const s = setup();
    const shell = s.lying('shell', -10.5, 'agent-2');
    s.blue.alive = false;
    const toss = vi.spyOn(s.rng, 'next');
    expect(s.call(s.red, 'take', { item: 'shell', from: 'Blue' })).toEqual({ ok: true, message: `You took Blue's shell (${shell.id}).` });
    expect(toss).not.toHaveBeenCalled();
    expect(shell).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2' });
    expect(s.logged('take')).toMatchObject([{ by: 'agent-1', from: 'agent-2', theft: true }]);
    expect(s.crimesLogged()).toMatchObject([{ kind: 'theft', victim: 'agent-2', witnesses: ['agent-2', 'agent-3'] }]);
  });

  it('walks up to the holder first', () => {
    const s = setup();
    s.at(s.blue, -5);
    const shell = s.hold(s.blue, 'shell');
    vi.spyOn(s.rng, 'next').mockReturnValueOnce(0.1);
    s.decide(s.red, { tool: 'take', args: { item: shell.id } });
    expect(s.queue(s.red).current?.kind).toBe('walk');
    const out = s.step(10).get('agent-1')!;
    expect(out.at(-1)).toBe(`take: You took the shell (${shell.id}) from Blue.`);
  });

  it('refuses clearly: yourself, nobody, your own or unowned things, things not there; never a crime', () => {
    const s = setup();
    const mine = s.lying('shell', -10.5, 'agent-1');
    const nobodys = s.lying('stone', -10.5, null);
    expect(s.call(s.red, 'take', { item: 'shell', from: 'Red' })).toEqual({ ok: false, message: "You can't take from yourself." });
    expect(s.call(s.red, 'take', { item: 'shell', from: 'Nobody' })).toEqual({ ok: false, message: "There's nobody called Nobody here." });
    expect(s.call(s.red, 'take', { item: mine.id })).toEqual({ ok: false, message: `The shell (${mine.id}) is yours: pick it up with pick_up.` });
    expect(s.call(s.red, 'take', { item: nobodys.id })).toEqual({ ok: false, message: `Nobody owns the stone (${nobodys.id}): pick it up with pick_up.` });
    expect(s.call(s.red, 'take', { item: 'shell' })).toEqual({ ok: false, message: "You don't see anyone else's shell nearby." });
    expect(s.call(s.red, 'take', { item: 'shell#99' })).toEqual({ ok: false, message: "There's no shell#99 here." });
    const ball = s.hold(s.blue, 'ball');
    expect(s.call(s.red, 'take', { item: ball.id, from: 'Green' })).toEqual({ ok: false, message: `Green has no ${ball.id} you could take.` });
    expect(s.call(s.red, 'take', { item: 'shell', from: 'Blue' })).toEqual({ ok: false, message: 'Blue has no shell you could take.' });
    s.hold(s.red, 'big_rock');
    expect(s.call(s.red, 'take', { item: ball.id })).toEqual({ ok: false, message: 'Your bag is full.' });
    expect(s.crimesLogged()).toEqual([]);
  });
});

describe('ownership', () => {
  it('the first pickup of an unowned item makes it yours; dropped outside your home it is nobody\'s, and picking it up again is never a crime', () => {
    const s = setup();
    const stone = s.lying('stone', -10.5, null);
    expect(s.call(s.red, 'pick_up', { item: stone.id })).toEqual({ ok: true, message: `You picked up the stone (${stone.id}).` });
    expect(stone.owner).toBe('agent-1');
    expect(s.call(s.red, 'drop', { item: stone.id }).ok).toBe(true);
    expect(stone.owner).toBeNull();                                // Task 3.8 (P7)
    expect(s.call(s.red, 'pick_up', { item: stone.id }).ok).toBe(true);
    expect(s.crimesLogged()).toEqual([]);
    expect(s.logged('take')).toEqual([]);
  });

  // Task 3.8 (P7): the shell Blue dropped outside its home is nobody's, so picking it up is no theft; one that is still
  // Blue's (lent, say) lying on the ground is.
  it('picking up the shell Blue dropped is no theft; picking up a shell that is still Blue\'s is: a crime and a take event from Blue', () => {
    const s = setup();
    const dropped = s.hold(s.blue, 'shell');
    expect(s.call(s.blue, 'drop', { item: dropped.id }).ok).toBe(true);
    expect(s.call(s.red, 'pick_up', { item: dropped.id })).toEqual({ ok: true, message: `You picked up the shell (${dropped.id}).` });
    expect(s.crimesLogged()).toEqual([]);
    expect(s.call(s.red, 'drop', { item: dropped.id }).ok).toBe(true);
    const shell = s.lying('shell', -10.5, 'agent-2');
    expect(s.call(s.red, 'pick_up', { item: shell.id })).toEqual({ ok: true, message: `You picked up the shell (${shell.id}). It belongs to Blue.` });
    expect(shell).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2' });
    expect(s.logged('take')).toEqual([{ t: 0, type: 'take', by: 'agent-1', from: 'agent-2', itemKind: 'shell', theft: true }]);
    expect(s.crimesLogged()).toMatchObject([{ kind: 'theft', offender: 'agent-1', victim: 'agent-2', target: shell.id, witnesses: ['agent-2', 'agent-3'] }]);
    expect(s.obsOf(s.blue)).toContain(`- Red took ${shell.id} from you.`);
    expect(s.obsOf(s.green)).toContain(`- You saw Red take ${shell.id} from Blue.`);
  });

  it('an owned item shows (Blue\'s) in Red\'s observation and (yours) in Blue\'s; an unowned one shows neither', () => {
    const s = setup();
    const shell = s.lying('shell', -8, 'agent-2');
    const stone = s.lying('stone', -8, null);
    const red = s.obsOf(s.red);
    expect(red).toContain(`- ${shell.id} (shell) (Blue's) 2 m east`);
    expect(red).toContain(`- ${stone.id} (stone) 2 m east`);
    expect(s.obsOf(s.blue)).toContain(`- ${shell.id} (shell) (yours) 1 m east`);
  });

  it('give makes the receiver the owner of what was the giver\'s; stolen goods passed on stay the victim\'s (Ruling BU)', () => {
    const s = setup();
    const ball = s.hold(s.red, 'ball');
    expect(s.call(s.red, 'give', { item: ball.id, to: 'Blue' }).ok).toBe(true);
    expect(ball).toMatchObject({ heldBy: 'agent-2', owner: 'agent-2' });
    const nobodys = s.hold(s.red, 'stone');
    nobodys.owner = null;                                          // held but nobody's (a log from before Task 3.4)
    expect(s.call(s.red, 'give', { item: nobodys.id, to: 'Blue' }).ok).toBe(true);
    expect(nobodys.owner).toBe('agent-2');
    const shell = s.hold(s.green, 'shell');                        // Green's shell, stolen by Red
    shell.heldBy = 'agent-1';
    s.green.inventory = [];
    s.red.inventory.push(shell.id);
    expect(s.call(s.red, 'give', { item: shell.id, to: 'Blue' }).ok).toBe(true);
    expect(shell).toMatchObject({ heldBy: 'agent-2', owner: 'agent-3' });
    // Blue puts it down and Green picks its own shell back up: no crime.
    expect(s.call(s.blue, 'drop', { item: shell.id }).ok).toBe(true);
    s.at(s.green, s.blue.pos.x, 0.5);
    expect(s.call(s.green, 'pick_up', { item: shell.id })).toEqual({ ok: true, message: `You picked up the shell (${shell.id}).` });
    expect(s.crimesLogged()).toEqual([]);
  });
});

describe('thrown things (Ruling BT)', () => {
  it('a game of catch makes no crime: a thrown ball is nobody\'s once it lands, and it ends up Red\'s', () => {
    const s = setup();
    s.at(s.blue, -4);
    const ball = s.hold(s.red, 'ball');
    expect(s.call(s.red, 'throw', { item: ball.id, target: 'Blue' }).ok).toBe(true);
    s.step(6);
    expect(ball).toMatchObject({ heldBy: null, owner: null });
    expect(s.act(s.blue, { tool: 'pick_up', args: { item: ball.id } }).at(-1)).toBe(`pick_up: You picked up the ball (${ball.id}).`);
    expect(ball.owner).toBe('agent-2');
    expect(s.call(s.blue, 'throw', { item: ball.id, target: 'Red' }).ok).toBe(true);
    s.step(6);
    expect(ball).toMatchObject({ heldBy: null, owner: null });
    expect(s.act(s.red, { tool: 'pick_up', args: { item: ball.id } }).at(-1)).toBe(`pick_up: You picked up the ball (${ball.id}).`);
    expect(ball).toMatchObject({ heldBy: 'agent-1', owner: 'agent-1' });
    expect(s.crimesLogged()).toEqual([]);
    expect(s.logged('take')).toEqual([]);
  });

  it('a caught throw of an unowned thing is the catcher\'s', () => {
    const s = setup();
    const ball = s.hold(s.red, 'ball');
    ball.owner = null;                                             // held but nobody's (a log from before Task 3.4)
    expect(s.call(s.red, 'throw', { item: ball.id, angle: 90, strength: 0.1 }).ok).toBe(true);
    expect(s.step(4).get('agent-1')).toEqual([`You caught ${ball.id} (1 in a row).`]);
    expect(ball).toMatchObject({ heldBy: 'agent-1', owner: 'agent-1' });
    expect(s.crimesLogged()).toEqual([]);
  });

  it('a thing thrown by someone who doesn\'t own it stays its owner\'s, landed or caught', () => {
    const s = setup();
    const ball = s.hold(s.red, 'ball');
    ball.owner = 'agent-2';                                        // Blue's ball, in Red's hands
    expect(s.call(s.red, 'throw', { item: ball.id, angle: 90, strength: 0.1 }).ok).toBe(true);
    expect(s.step(4).get('agent-1')).toEqual([`You caught ${ball.id} (1 in a row).`]);
    expect(ball).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2' });
  });

  it('Red steals Blue\'s shell and throws it; Green picking it up is theft from Blue, who still owns it', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    vi.spyOn(s.rng, 'next').mockReturnValueOnce(0.1);
    expect(s.call(s.red, 'take', { item: shell.id }).ok).toBe(true);
    expect(s.call(s.red, 'throw', { item: shell.id, target: 'Green' }).ok).toBe(true);
    s.step(6);
    expect(shell).toMatchObject({ heldBy: null, owner: 'agent-2' });
    expect(s.act(s.green, { tool: 'pick_up', args: { item: shell.id } }).at(-1)).toBe(`pick_up: You picked up the shell (${shell.id}). It belongs to Blue.`);
    expect(shell).toMatchObject({ heldBy: 'agent-3', owner: 'agent-2' });
    expect(s.crimesLogged().map((c) => [c.kind, c.offender, c.victim])).toEqual([['theft', 'agent-1', 'agent-2'], ['theft', 'agent-3', 'agent-2']]);
  });
});

describe('one hit and one try at taking per decision (Ruling BW)', () => {
  const hitBlue = () => ({ tool: 'attack', args: { target: 'Blue' } });

  it('a decision with three attacks hits once; the others are refused with no crime', () => {
    const s = setup();
    expect(s.act(s.red, hitBlue(), hitBlue(), hitBlue())).toEqual([
      'attack: You hit Blue (-15 health).', 'attack: You already hit someone this turn.', 'attack: You already hit someone this turn.',
    ]);
    expect(s.blue.vitals!.health).toBe(85);
    expect(s.crimesLogged()).toHaveLength(1);
    expect(s.logged('attack')).toHaveLength(1);
    expect(s.act(s.red, hitBlue())).toEqual(['attack: You hit Blue (-15 health).']);      // the next decision may hit again
    expect(s.crimesLogged()).toHaveLength(2);
  });

  it('a decision with two takes tries once, even when the try fails; the second is refused with no crime', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    vi.spyOn(s.rng, 'next').mockReturnValue(0.9);
    const take = () => ({ tool: 'take', args: { item: shell.id } });
    expect(s.act(s.red, take(), take())).toEqual(['take: Blue noticed and held on.', 'take: You already tried to take something this turn.']);
    expect(s.crimesLogged()).toHaveLength(1);
  });

  it('one hit and one take may share a decision, and a call that never got to try does not use the turn up', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    vi.spyOn(s.rng, 'next').mockReturnValue(0.1);
    expect(s.act(s.red, { tool: 'attack', args: { target: 'Nobody' } }, hitBlue(), { tool: 'take', args: { item: shell.id } })).toEqual([
      "attack: There's nobody called Nobody here.", 'attack: You hit Blue (-15 health).', `take: You took the shell (${shell.id}) from Blue.`,
    ]);
  });

  it('a hit after a walk counts too', () => {
    const s = setup();
    s.at(s.blue, -4);
    const lines = s.act(s.red, hitBlue(), hitBlue());
    expect(lines.slice(-2)).toEqual(['attack: You hit Blue (-15 health).', 'attack: You already hit someone this turn.']);
    expect(s.crimesLogged()).toHaveLength(1);
  });
});

describe('taking back your own thing', () => {
  it('records no crime, and the holder and anyone in sight are told', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    shell.owner = 'agent-1';                                       // Red's shell, in Blue's hands
    vi.spyOn(s.rng, 'next').mockReturnValueOnce(0.1);
    expect(s.call(s.red, 'take', { item: shell.id })).toEqual({ ok: true, message: `You took the shell (${shell.id}) from Blue.` });
    expect(shell).toMatchObject({ heldBy: 'agent-1', owner: 'agent-1' });
    expect(s.crimesLogged()).toEqual([]);
    expect(s.logged('take')).toEqual([{ t: 0, type: 'take', by: 'agent-1', from: 'agent-2', itemKind: 'shell', theft: false }]);
    expect(s.obsOf(s.blue)).toContain(`EVENTS:\n- Red took back ${shell.id} from you.`);
    expect(s.obsOf(s.green)).toContain(`EVENTS:\n- You saw Red take back ${shell.id} from Blue.`);
    expect(s.obsOf(s.yellow)).not.toContain('EVENTS');
  });

  it('a try that fails is no crime either, and a sleeping holder is told when it wakes', () => {
    const s = setup();
    const shell = s.hold(s.blue, 'shell');
    shell.owner = 'agent-1';
    vi.spyOn(s.rng, 'next').mockReturnValueOnce(0.9);
    expect(s.call(s.red, 'take', { item: shell.id })).toEqual({ ok: false, message: 'Blue noticed and held on.' });
    expect(s.obsOf(s.blue)).toContain(`- Red tried to take back ${shell.id} from you.`);
    expect(s.obsOf(s.green)).toContain(`- You saw Red try to take back ${shell.id} from Blue.`);
    s.blue.sleep = { startT: 0, untilT: 1000, kind: 'night', bed: null };
    expect(s.call(s.red, 'take', { item: shell.id }).ok).toBe(true);
    expect(s.sightings.take('agent-2')).toEqual([`Red took back ${shell.id} from you.`]);
    expect(s.crimesLogged()).toEqual([]);
  });
});

describe('a walk-up that falls short', () => {
  it('says the standard "you stopped N m away", not that the target moved away', () => {
    const s = setup();
    s.at(s.blue, -4);
    s.at(s.green, 10);
    s.wallAround(-4, 0, 2.5);
    expect(s.act(s.red, { tool: 'attack', args: { target: 'Blue' } }).at(-1)).toMatch(/^attack: You can't get all the way there; you stopped \d+ m away\.$/);
    const shell = s.hold(s.blue, 'shell');
    expect(s.act(s.red, { tool: 'take', args: { item: shell.id } }).at(-1)).toMatch(/^take: You can't get all the way there; you stopped \d+ m away\.$/);
    expect(s.crimesLogged()).toEqual([]);
    expect(s.blue.vitals!.health).toBe(100);
  });
});

describe('self-harm: falls', () => {
  it('a 6 m fall costs 30 health with hurtSelf on, and nothing with it off', () => {
    const w = makeWorld('flat');
    const a = withAgent(w);
    w.cfg.rules.hurtSelf = true;
    expect(applyFall(w, a, 6)).toBe(30);
    expect(a.vitals!.health).toBe(70);
    expect(applyFall(w, a, 3)).toBe(0);
    expect(a.vitals!.health).toBe(70);
    w.cfg.rules.hurtSelf = false;
    expect(applyFall(w, a, 6)).toBe(0);
    expect(a.vitals!.health).toBe(70);
  });

  it('landing 6 m below the take-off hurts, and the agent is told', () => {
    const rig = makeRig(makeWorld('flat'));
    const { world, agent } = rig.ctx;
    world.cfg.rules.hurtSelf = true;
    agent.pos = { x: 0, y: 0, h: 7 };                       // in the air above flat ground at 1 m, leaving from 7 m
    agent.anim = 'jump';
    agent.vel = { x: 0, y: 0, h: JUMP_V };
    const lines: string[] = [];
    for (let n = 0; n < 40 && agent.anim === 'jump'; n++) {
      lines.push(...rig.q.step(rig.ctx, 0.1, tools));
      world.clock.advance(0.1);
    }
    expect(agent.pos.h).toBe(1);
    expect(agent.vitals!.health).toBeCloseTo(70, 6);
    expect(lines).toEqual(['You fell 6 m and got hurt (-30 health).']);
  });

  it('an ordinary jump on flat ground does not hurt', () => {
    const w = makeWorld('flat');
    const a = withAgent(w);
    w.cfg.rules.hurtSelf = true;
    for (let n = 0; n < 20; n++) {
      stepAgent(w, a, { kind: 'jump', startedT: 0 }, 0.1);
      w.clock.advance(0.1);
    }
    expect(a.vitals!.health).toBe(100);
  });

  it('a fall that empties health kills, and the fall is the cause', () => {
    const w = makeWorld('flat');
    const a = withAgent(w);
    w.cfg.rules.hurtSelf = true;
    a.vitals!.health = 20;
    a.vitals!.thirst = 0;
    applyFall(w, a, 6);
    expect(a.vitals!.health).toBe(0);
    expect(stepVitals(a, 0.1, w.clock.dayLengthSec, w.cfg.vitals, NEUTRAL_MODS, 0.1)).toMatchObject({ died: true, cause: 'a fall' });
  });

  it('a later death is not blamed on an old fall', () => {
    const w = makeWorld('flat');
    const a = withAgent(w);
    w.cfg.rules.hurtSelf = true;
    applyFall(w, a, 4);
    stepVitals(a, 0.1, w.clock.dayLengthSec, w.cfg.vitals, NEUTRAL_MODS, 0.1);
    a.vitals!.health = 0;
    a.vitals!.thirst = 0;
    expect(stepVitals(a, 0.1, w.clock.dayLengthSec, w.cfg.vitals, NEUTRAL_MODS, 0.2)).toMatchObject({ died: true, cause: 'thirst' });
  });
});

describe('attacking a zombie (Ruling AM)', () => {
  const zombieAt = (s: ReturnType<typeof setup>, x: number, y = 0) => {
    s.world.clock.t = 1800;
    s.zombies.restore({ night: 1, zombies: [{ id: 'zombie#1', pos: { x, y, h: s.world.grid.standH(x, y) }, health: 100, targetId: null, lastHitT: -2 }] });
    return s.zombies.zombies.get('zombie#1')!;
  };

  it('takes 34 health a hit, three hits kill, and it is never a crime', () => {
    const s = setup();
    const z = zombieAt(s, -9.5);
    expect(s.call(s.red, 'attack', { target: 'zombie#1' })).toEqual({ ok: true, message: 'You hit zombie#1 (-34).' });
    expect(z.health).toBe(66);
    expect(s.call(s.red, 'attack', { target: 'Zombie#1' }).message).toBe('You hit zombie#1 (-34).');
    expect(s.call(s.red, 'attack', { target: 'zombie#1' })).toEqual({ ok: true, message: 'You hit zombie#1 (-34). It crumbled into sand.' });
    expect(s.zombies.zombies.size).toBe(0);
    expect(s.logged('attack')).toEqual([
      { t: 1800, type: 'attack', by: 'agent-1', target: 'zombie#1', damage: 34 },
      { t: 1800, type: 'attack', by: 'agent-1', target: 'zombie#1', damage: 34 },
      { t: 1800, type: 'attack', by: 'agent-1', target: 'zombie#1', damage: 34 },
    ]);
    expect(s.crimesLogged()).toEqual([]);
    expect(s.sightings.take('agent-3')).toEqual([]);              // nobody "saw a crime"
    expect(s.call(s.red, 'attack', { target: 'zombie#1' })).toEqual({ ok: false, message: "There's nobody called zombie#1 here." });
  });

  it('works with every vital off, and a pickaxe does not change the 34', () => {
    const s = setup({ vitals: false });
    const z = zombieAt(s, -9.5);
    s.hold(s.red, 'pickaxe');
    expect(s.call(s.red, 'attack', { target: 'zombie#1' }).ok).toBe(true);
    expect(z.health).toBe(66);
  });

  it('is one attack per decision, zombies included (Ruling BW)', () => {
    const s = setup();
    const z = zombieAt(s, -9.5);
    const hitZ = { tool: 'attack', args: { target: 'zombie#1' } };
    expect(s.act(s.red, hitZ, hitZ, { tool: 'attack', args: { target: 'Blue' } })).toEqual([
      'attack: You hit zombie#1 (-34).', 'attack: You already hit someone this turn.', 'attack: You already hit someone this turn.',
    ]);
    expect(z.health).toBe(66);
    expect(s.blue.vitals!.health).toBe(100);
  });

  it('walks up to a zombie that is out of reach, then hits it', () => {
    const s = setup();
    const z = zombieAt(s, -14);
    s.decide(s.red, { tool: 'attack', args: { target: 'zombie#1' } });
    expect(s.queue(s.red).current?.kind).toBe('walk');
    const out = s.step(10).get('agent-1')!;
    expect(out.at(-1)).toBe('attack: You hit zombie#1 (-34).');
    expect(z.health).toBe(66);
  });

  it('"zombie" alone means the nearest one in sight; none in sight is a clear refusal', () => {
    const s = setup();
    expect(s.call(s.red, 'attack', { target: 'zombie' })).toEqual({ ok: false, message: "There's nobody called zombie here." });
    zombieAt(s, -9.5);
    expect(s.call(s.red, 'attack', { target: 'zombie' }).message).toBe('You hit zombie#1 (-34).');
  });
});

describe('who gets the tools', () => {
  const names = (run: ReturnType<typeof defaultRunConfig>) => toolsFor(run).map((t) => t.name);

  it('a 1-agent Classic run has neither attack nor take; two agents have both', () => {
    const classic = { ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'm')] };
    expect(names(classic)).not.toContain('attack');
    expect(names(classic)).not.toContain('take');
    const two = { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] };
    expect(names(two)).toEqual(expect.arrayContaining(['attack', 'take']));
  });

  it('one agent with zombies on gets attack (for the zombies) but not take', () => {
    const world = fullWorld(1);
    world.events.zombies = true;
    const alone = { ...defaultRunConfig(world), agents: [defaultAgent(0, 'fake', 'm')] };
    expect(names(alone)).toContain('attack');
    expect(names(alone)).not.toContain('take');
  });

  it('attack counts as fighting and take as working', () => {
    expect(ALL_TOOLS.find((t) => t.name === 'attack')).toMatchObject({ kind: 'activity', category: 'fighting', stage: 3 });
    expect(ALL_TOOLS.find((t) => t.name === 'take')).toMatchObject({ kind: 'activity', category: 'working', stage: 3 });
  });
});

describe('worn items (Ruling BX)', () => {
  const wear = (s: ReturnType<typeof setup>, a: AgentBody) => {
    const shoes = s.hold(a, 'running_shoes');
    expect(s.call(a, 'use', { item: 'running_shoes' }).ok).toBe(true);
    return shoes;
  };

  it('a knock-down never strips worn shoes, and take cannot take them', () => {
    const s = setup({ vitals: false });
    const shoes = wear(s, s.blue);
    const ball = s.hold(s.blue, 'ball');
    expect(s.call(s.red, 'attack', { target: 'Blue' }).message).toContain(`dropped the ball (${ball.id})`);
    expect(s.blue.wearing).toEqual([shoes.id]);
    expect(s.call(s.red, 'take', { item: shoes.id })).toEqual({ ok: false, message: 'Blue is wearing that.' });
    expect(s.call(s.red, 'take', { item: 'running_shoes', from: 'Blue' }).ok).toBe(false);
    expect(s.blue.wearing).toEqual([shoes.id]);
  });

  it('shows what an agent wears to itself and to others', () => {
    const s = setup();
    wear(s, s.blue);
    expect(s.obsOf(s.blue)).toContain('Wearing: running_shoes.');
    expect(s.obsOf(s.red)).toMatch(/Blue \(agent\) .*wearing running_shoes/);
    expect(s.obsOf(s.red)).not.toContain('Wearing:');
  });

  it('death keeps worn items on', () => {
    const s = setup();
    const shoes = wear(s, s.blue);
    s.ctx(s.red).sys.kill?.(s.blue, 'test');
    expect(s.blue.wearing).toEqual([shoes.id]);
    expect(shoes.heldBy).toBe(s.blue.id);
  });
});
