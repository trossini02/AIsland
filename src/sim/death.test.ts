import { describe, expect, it } from 'vitest';
import { defaultAgent, type AgentId } from '../shared/config';
import type { RunEventBody } from '../shared/events';
import { ActionQueue } from './actionQueue';
import { killAgent, RESPAWN_DELAY, stepDeaths } from './death';
import { Hearing } from './hearing';
import { Homes, homeOwnerAt } from './law/homes';
import { sheltered, zombieBarred } from './shelter';
import { Sightings } from './sightings';
import { makeWorld, withAgent } from './testing';
import { wake } from './tools/survival';

function setup() {
  const world = makeWorld('flat');
  const red = withAgent(world, 'Red');
  const blue = withAgent(world, 'Blue');
  const events: RunEventBody[] = [];
  return { world, red, blue, events, emit: (e: RunEventBody) => events.push(e) };
}

describe('killAgent', () => {
  // Task 3.8 (P7): what a death lets go of outside the agent's home is nobody's (ownership.test.ts has the rest).
  it("marks the agent dead, drops what it held where it stands (nobody's outside its home) and says so once", () => {
    const { world, red, events, emit } = setup();
    const ball = world.addItem('ball', red.pos);
    ball.heldBy = red.id;
    ball.owner = red.id;
    red.inventory.push(ball.id);
    red.sleep = { startT: 0, untilT: 100, kind: 'night', bed: null };
    killAgent(world, red, 'thirst', new ActionQueue(), emit);
    expect(red).toMatchObject({ alive: false, anim: 'dead', sleep: null, inventory: [] });
    expect(ball.heldBy).toBeNull();
    expect(ball.owner).toBeNull();
    expect(Math.hypot(ball.pos.x - red.pos.x, ball.pos.y - red.pos.y)).toBeLessThan(2);
    expect(events).toEqual([{ type: 'death', agentId: red.id, cause: 'thirst' }]);
  });

  it('does nothing for an agent that is already dead', () => {
    const { world, red, events, emit } = setup();
    killAgent(world, red, 'thirst', new ActionQueue(), emit);
    killAgent(world, red, 'hunger', new ActionQueue(), emit);
    expect(events).toHaveLength(1);
  });
});

describe('stepDeaths', () => {
  it('respawns after RESPAWN_DELAY with vitals at 70, and not before', () => {
    const { world, red, events, emit } = setup();
    killAgent(world, red, 'thirst', new ActionQueue(), emit);
    const since = new Map<AgentId, number>([[red.id, 0]]);
    world.clock.t = RESPAWN_DELAY - 1;
    expect(stepDeaths(world, world.cfg, since, emit)).toEqual([]);
    world.clock.t = RESPAWN_DELAY;
    expect(stepDeaths(world, world.cfg, since, emit)).toEqual([red.id]);
    expect(red.alive).toBe(true);
    expect(red.anim).toBe('idle');
    expect(red.vitals).toMatchObject({ hunger: 70, thirst: 70, energy: 70, health: 70 });
    expect(since.size).toBe(0);
    expect(events.at(-1)).toEqual({ type: 'respawn', agentId: red.id });
  });

  it('sets only the vitals that are switched on to 70', () => {
    const { world, red, emit } = setup();
    world.cfg.vitals = { hunger: true, thirst: false, sleep: false, health: true };
    killAgent(world, red, 'hunger', new ActionQueue(), emit);
    world.clock.t = RESPAWN_DELAY;
    stepDeaths(world, world.cfg, new Map<AgentId, number>([[red.id, 0]]), emit);
    expect(red.vitals).toMatchObject({ hunger: 70, thirst: 100, energy: 100, health: 70 });
  });

  it('brings the agent back inside its own house, out of the zombies reach (Task 3.8 run: killed again 19 s after; Task 3.4)', () => {
    const world = makeWorld('full');
    const red = withAgent(world, 'Red');
    new Homes(new Sightings()).assign(world, [defaultAgent(0, 'fake', 'm')]);
    const emit = () => {};
    killAgent(world, red, 'killed by a zombie', new ActionQueue(), emit);
    world.clock.t = RESPAWN_DELAY;
    stepDeaths(world, world.cfg, new Map<AgentId, number>([[red.id, 0]]), emit);
    expect(homeOwnerAt(world, red.pos)).toBe(red.id);
    expect(red.pos.h).toBe(world.grid.standH(red.pos.x, red.pos.y));
    // Task 3.5: its house is a closed room with its door shut (1.5 m in, it doesn't hold the door open): safe, and barred.
    expect(sheltered(world, red.pos) && zombieBarred(world, red.pos)).toBe(true);
  });

  it('brings the agent back at its spawn on an island without a house', () => {
    const { world, red, emit } = setup();
    red.pos = { x: 20, y: 20, h: world.grid.standH(20, 20) };
    killAgent(world, red, 'thirst', new ActionQueue(), emit);
    world.clock.t = RESPAWN_DELAY;
    stepDeaths(world, world.cfg, new Map<AgentId, number>([[red.id, 0]]), emit);
    expect(red.pos).toEqual(world.spawns[0]);
  });

  it('never respawns anyone with out_until_reset', () => {
    const { world, red, emit } = setup();
    const cfg = { ...world.cfg, death: 'out_until_reset' as const };
    killAgent(world, red, 'thirst', new ActionQueue(), emit);
    const since = new Map<AgentId, number>([[red.id, 0]]);
    world.clock.t = 100000;
    expect(stepDeaths(world, cfg, since, emit)).toEqual([]);
    expect(red.alive).toBe(false);
    expect(since.size).toBe(1);
  });
});

describe('hearing', () => {
  it('queues nothing for a dead or sleeping agent, and for an awake one it does', () => {
    const { world, red, blue, emit } = setup();
    const hearing = new Hearing();
    blue.sleep = { startT: 0, untilT: 100, kind: 'night', bed: null };
    expect(hearing.post(world, red, 'hello', 'say')).toEqual([]);
    wake(blue, 'x');
    expect(hearing.post(world, red, 'hello', 'say')).toEqual([blue.id]);
    hearing.take(blue.id);
    killAgent(world, blue, 'thirst', new ActionQueue(), emit);
    expect(hearing.post(world, red, 'hello', 'shout')).toEqual([]);
    expect(hearing.take(blue.id)).toEqual([]);
  });
});
