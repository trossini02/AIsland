import { beforeEach, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld } from '../../shared/config';
import type { AgentBody, Item, ItemKind, WorldObject } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { ActionQueue } from '../actionQueue';
import { GROUND_REST, bedTop, besideBed } from '../beds';
import { roomDoorAt } from '../shelter';
import { Homes } from '../law/homes';
import { NavGrid } from '../nav';
import { separateAgents } from '../separation';
import { Sightings } from '../sightings';
import { stepVitals } from '../vitals';
import { REACH, World } from '../world';
import { generateWorld } from '../worldgen';
import { FULL } from '../worldgen/layout';
import { TREE_KINDS } from '../worldgen/structures';
import { Rng } from '../rng';
import { makeWorld, withAgent } from '../testing';
import { ALL_TOOLS, toolsFor } from './index';
import { executeCall } from './registry';
import {
  NAME_WAKE_M, TIRED_BELOW, cropStatus, fishChance, inBed, pickableCount, resumeSleep, sleepPlaceWords, sleepWords, stepSleep, vitalMods, wake,
  wakeIfWeak, wakeNamed, waterNear,
} from './survival';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

const tools = ALL_TOOLS;
let rig: Rig;
beforeEach(() => { rig = makeRig(makeWorld('flat')); });

const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, tools);
/** Runs a call through the queue until it is done; returns the "tool: message" lines. */
const act = (tool: string, args: Record<string, unknown> = {}, seconds = 120): string => {
  const lines = rig.q.accept(rig.ctx, [{ tool, args }], tools);
  lines.push(...stepUntilIdle(rig.q, rig.ctx, tools, seconds));
  return lines.join('\n');
};
const hold = (kind: ItemKind): Item => {
  const { world, agent } = rig.ctx;
  const it = world.addItem(kind, agent.pos);
  it.heldBy = agent.id;
  it.owner = agent.id;
  agent.inventory.push(it.id);
  return it;
};
const vitals = () => rig.ctx.agent.vitals!;
const stand = (x: number, y: number): void => {
  const { world, agent } = rig.ctx;
  agent.pos = { x, y, h: world.grid.standH(x, y) };
};
const addObject = (kind: WorldObject['kind'], at: { x: number; y: number }, state: Record<string, unknown>, radius = 0.75): WorldObject =>
  rig.ctx.world.addObject(kind, kind, { x: at.x, y: at.y, h: rig.ctx.world.grid.standH(at.x, at.y) }, radius, state);
const dayLen = () => rig.ctx.world.clock.dayLengthSec;

/** Stands on dry ground one metre short of the open sea, going south from the west end of the south beach. */
function standBesideSea(): void {
  const { world } = rig.ctx;
  for (let y = 30; y < 70; y += 0.25) {
    if (world.isSea(-20, y)) { stand(-20, y - 1); return; }
  }
  throw new Error('no sea found');
}

describe('eat', () => {
  it.each([['berries', 15], ['vegetable', 25], ['cooked_fish', 40], ['fish', 20], ['mushroom', 10]] as [ItemKind, number][])(
    'eating %s gives +%i hunger and uses it up', (kind, gain) => {
      vitals().hunger = 30;
      const it = hold(kind);
      const r = call('eat', { item: kind });
      expect(r.ok).toBe(true);
      expect(vitals().hunger).toBe(30 + gain);
      expect(rig.ctx.world.items.has(it.id)).toBe(false);
      expect(rig.ctx.agent.inventory).toEqual([]);
    });

  it('says how full the agent is now, by the name its vitals line uses', () => {
    vitals().hunger = 30;
    hold('berries');
    expect(call('eat', { item: 'berries' }).message).toBe('You ate the berries. Food is now 45/100.');
  });

  it('stops at 100', () => {
    vitals().hunger = 95;
    hold('vegetable');
    call('eat', { item: 'vegetable' });
    expect(vitals().hunger).toBe(100);
  });

  it('fails for something not held or not food', () => {
    expect(call('eat', { item: 'berries' })).toEqual({ ok: false, message: "You aren't holding that." });
    hold('stone');
    expect(call('eat', { item: 'stone' })).toEqual({ ok: false, message: "You can't eat that." });
  });

  it('takes a held item named in the singular or the plural: "berry", as pick says "You picked a berry (berries#1)" (Task 5.4B)', () => {
    vitals().hunger = 30;
    hold('berries');
    expect(call('eat', { item: 'berry' })).toEqual({ ok: true, message: 'You ate the berries. Food is now 45/100.' });
    hold('mushroom');
    expect(call('eat', { item: 'mushrooms' }).ok).toBe(true);
    hold('vegetable');
    expect(call('eat', { item: 'Vegetables' }).ok).toBe(true);
    hold('berries');
    expect(call('eat', { item: 'berr' })).toEqual({ ok: false, message: "You aren't holding that." });
    expect(rig.ctx.agent.inventory).toHaveLength(1);
  });

  it('raw fish can make you ill for a quarter of an island day, only with hurtSelf', () => {
    rig.ctx.world.cfg.rules.hurtSelf = true;
    let ill = 0;
    const n = 300;
    for (let i = 0; i < n; i++) {
      hold('fish');
      call('eat', { item: 'fish' });
      if (vitals().illUntil !== null) {
        ill++;
        expect(vitals().illUntil).toBeCloseTo(rig.ctx.world.t + 0.25 * dayLen());
        vitals().illUntil = null;
      }
    }
    expect(ill / n).toBeGreaterThan(0.13);
    expect(ill / n).toBeLessThan(0.27);
    rig.ctx.world.cfg.rules.hurtSelf = false;
    for (let i = 0; i < 50; i++) { hold('fish'); call('eat', { item: 'fish' }); }
    expect(vitals().illUntil).toBeNull();
  });

  it('a mushroom is poisonous a quarter of the time with hurtSelf (-30 health), never otherwise', () => {
    rig.ctx.world.cfg.rules.hurtSelf = true;
    let poisoned = 0;
    const n = 300;
    for (let i = 0; i < n; i++) {
      vitals().health = 100;
      hold('mushroom');
      const r = call('eat', { item: 'mushroom' });
      if (vitals().health === 70) { poisoned++; expect(r.message).toMatch(/poisonous/); }
      else expect(vitals().health).toBe(100);
    }
    expect(poisoned / n).toBeGreaterThan(0.17);
    expect(poisoned / n).toBeLessThan(0.33);
    rig.ctx.world.cfg.rules.hurtSelf = false;
    for (let i = 0; i < 50; i++) { vitals().health = 100; hold('mushroom'); call('eat', { item: 'mushroom' }); expect(vitals().health).toBe(100); }
  });
});

describe('drink', () => {
  beforeEach(() => { rig = makeRig(makeWorld('full')); });

  it('fills thirst beside the pond', () => {
    stand(-3.5, 3);
    vitals().thirst = 20;
    const r = call('drink');
    expect(r.ok).toBe(true);
    expect(vitals().thirst).toBe(100);
  });

  it('works at the well, and fails far from water', () => {
    stand(FULL.well.x - 1.5, FULL.well.y);
    vitals().thirst = 40;
    expect(call('drink').ok).toBe(true);
    expect(vitals().thirst).toBe(100);
    stand(13, 7.5);
    expect(call('drink')).toEqual({ ok: false, message: "There's no water within 2 m. Go to water first, then drink." });
  });

  it('a named source out of reach: after walking there with no water, the refusal says where it is (Task 4.8B), with no second walk', () => {
    stand(FULL.well.x, FULL.well.y + 8);
    vitals().thirst = 40;
    const well = [...rig.ctx.world.objects.values()].find((o) => o.kind === 'well')!;
    rig.ctx.afterWalk = true;                                  // as if a walk had just ended here
    const tooFar = { ok: false, message: `The well (${well.id}) is 8 m away. You can only drink from water within 2 m: go there first, then drink.` };
    expect(call('drink', { source: well.id })).toEqual(tooFar);
    // "well" names the place (radius 1.5), measured to its edge.
    expect(call('drink', { source: 'well' }).message).toBe('The well is 7 m away. You can only drink from water within 2 m: go there first, then drink.');
    // A place is measured to its edge, as examine does, so the shore of a big lake is not "20 m away".
    const pond = rig.ctx.world.places.find((p) => p.name === 'pond')!;
    const toEdge = Math.max(1, Math.round(Math.hypot(pond.center.x - FULL.well.x, pond.center.y - FULL.well.y - 8) - pond.radius));
    expect(call('drink', { source: 'the pond' }).message).toBe(`The pond is ${toEdge} m away. You can only drink from water within 2 m: go there first, then drink.`);
    // Something that isn't water, or that the island doesn't have, gets the plain refusal.
    expect(call('drink', { source: 'ball#1' }).message).toBe("There's no water within 2 m. Go to water first, then drink.");
    expect(call('drink', { source: 'sea' }).message).toBe("There's no water within 2 m. Go to water first, then drink.");
    expect(vitals().thirst).toBe(40);
  });

  it('drink("stream") from the edge of the stream place walks to the water and drinks (Task 1.10)', () => {
    const stream = rig.ctx.world.places.find((p) => p.name === 'stream')!;
    // Just inside the place's edge, on dry ground more than 2 m from any stream water.
    let spot: { x: number; y: number } | null = null;
    for (let a = 0; a < 6.28 && !spot; a += 0.1) {
      for (let r = stream.radius; r > stream.radius - 4 && !spot; r -= 0.5) {
        const x = stream.center.x + Math.cos(a) * r;
        const y = stream.center.y + Math.sin(a) * r;
        if (rig.ctx.world.inBounds(x, y) && !waterNear(rig.ctx.world, { x, y, h: 0 }, 2.2).fresh && !rig.ctx.world.isSea(x, y)) spot = { x, y };
      }
    }
    stand(spot!.x, spot!.y);
    vitals().thirst = 40;
    expect(waterNear(rig.ctx.world, rig.ctx.agent.pos, 2).fresh).toBe(false);
    const out = act('drink', { source: 'stream' });
    expect(out).toContain('You reached the stream');
    expect(out).toContain('You drank your fill');
    expect(vitals().thirst).toBe(100);
  });

  it('a place whose name merely starts with a water word is not water (sea..., well...)', () => {
    stand(FULL.well.x, FULL.well.y + 8);
    vitals().thirst = 40;
    const { world } = rig.ctx;
    for (const name of ['seaside shack', 'wellness hut']) {
      world.places.push({ name, aliases: [], center: { x: FULL.well.x + 3, y: FULL.well.y + 8 }, radius: 1, description: '' });
      expect(call('drink', { source: name }).message).toBe("There's no water within 2 m. Go to water first, then drink.");
    }
  });

  it('sea water is salty: -10 thirst, and -5 health only with hurtSelf', () => {
    standBesideSea();
    vitals().thirst = 50;
    const r = call('drink');
    expect(r.message).toBe("It's salty. You feel thirstier.");
    expect(vitals().thirst).toBe(40);
    expect(vitals().health).toBe(100);
    rig.ctx.world.cfg.rules.hurtSelf = true;
    call('drink');
    expect(vitals().thirst).toBe(30);
    expect(vitals().health).toBe(95);
  });

  it('a source hint can rule out the water at hand', () => {
    stand(-3.5, 3);
    expect(call('drink', { source: 'sea' }).ok).toBe(false);
    expect(call('drink', { source: 'pond' }).ok).toBe(true);
  });
});

describe('sleep', { timeout: 30_000 }, () => {
  // The clock starts at 08:00 on day 1: island seconds at a time of day 1 (from 08:00) or of day 2 (before 08:00).
  const at = (hour: number, minute = 0) => rig.ctx.world.clock.tAt(hour >= 8 ? 1 : 2, hour, minute);
  const setClock = (hour: number, minute = 0) => { rig.ctx.world.clock.t = at(hour, minute); };
  const body = () => rig.ctx.agent;

  /**
   * Island seconds of the run's own steps for the rig's agent, until `done` (or `seconds` pass): its queue, the spreading
   * apart, the clock, then everyone's vitals and their sleep's own step (a nap at bedtime becomes a night; a rested nap
   * ends), as the run does. The queue's lines.
   */
  function live(seconds: number, done: () => boolean = () => false, dt = 0.5): string[] {
    const { world } = rig.ctx;
    const out: string[] = [];
    for (let s = 0; s < seconds && !done(); s += dt) {
      out.push(...rig.q.step(rig.ctx, dt, tools));
      separateAgents(world, rig.ctx.nav);
      world.clock.advance(dt);
      for (const a of world.agents.values()) {
        if (!a.alive || !a.vitals) continue;
        stepVitals(a, dt, world.clock.dayLengthSec, world.cfg.vitals, vitalMods(world, a), world.t);
        stepSleep(world, a);
      }
    }
    out.push(...rig.q.step(rig.ctx, 0, tools));                  // a sleep that just ended reports it
    return out;
  }

  /** Accepts the agent's sleep and lives until it lies asleep (a walk to its bed first, if any). */
  function fallAsleep(max = 200): string[] {
    const lines = rig.q.accept(rig.ctx, [{ tool: 'sleep', args: {} }], tools);
    return [...lines, ...live(max, () => !!body().sleep)];
  }

  /** The Big island with Red (agent-1) in its own home's homes system; Red's bed. */
  function onBig(): WorldObject {
    const world = new World(bigWorld(1), generateWorld(bigWorld(1)), 3600);
    rig = makeRig(world);
    const homes = new Homes(new Sightings());
    homes.assign(world, [defaultAgent(0, 'fake', 'm')]);
    rig.ctx.sys.homes = homes;
    return [...world.objects.values()].find((o) => o.kind === 'bed' && homes.homeAt(o.pos)?.slot === 1)!;
  }

  /** A spot 10 m from `from` that a walk from the island's first spawn gets to: open ground, wherever the bed is. */
  function spotAway(from: XY): XY {
    const { world, nav } = rig.ctx;
    for (let a = 0; a < 2 * Math.PI; a += Math.PI / 16) {
      const p = { x: from.x + 10 * Math.cos(a), y: from.y + 10 * Math.sin(a) };
      if (world.inBounds(p.x, p.y) && !world.isSea(p.x, p.y) && nav.findPath(world.spawns[0], p)?.reached) return p;
    }
    throw new Error('no open spot 10 m away');
  }

  const inRect = (p: XY, r: { x0: number; x1: number; y0: number; y1: number }): boolean => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
  /** The building the bed stands in: its door's area, walls included (Task 3.5's rooms). */
  const buildingOf = (bed: WorldObject) => roomDoorAt(rig.ctx.world, bed.pos)!.state.area as { x0: number; x1: number; y0: number; y1: number };

  it('takes no params, and its description says the rules in neutral words', () => {
    expect(ALL_TOOLS.find((t) => t.name === 'sleep')).toMatchObject({
      params: {},
      // Task 4.12's shorter copy; "not asked while you sleep" is the pace paragraph's, said once. It goes to the bed (Task 2.5):
      // sleep has no target, so the hand-action sentence doesn't say it walks (Task 4.12's review).
      description: 'Go to your bed and sleep; with no bed free, where you are, resting more slowly. At night (from 19:00) until 06:00; by day only '
        + 'when tired, until rested. Getting hurt, an attack close by or someone shouting your name next to you wakes you.',
    });
  });

  it('by day, energy 74 is refused with the rule in its words', () => {
    vitals().energy = 74;
    expect(call('sleep')).toEqual({
      ok: false,
      message: "You aren't tired enough to sleep now (energy 74/100). By day you can sleep when your energy is below 60; at night, from 19:00, you always can.",
    });
    expect(TIRED_BELOW).toBe(60);
    vitals().energy = 60;
    expect(call('sleep').ok).toBe(false);
    setClock(18, 59);
    expect(call('sleep').ok).toBe(false);
    expect(body().sleep).toBeFalsy();
    // The number of hours is gone: the rules decide how long.
    expect(call('sleep', { hours: 8 }).message).toMatch(/^unknown parameter "hours"/);
    // With energy not a vital, there is no being tired by day.
    rig.ctx.world.cfg.vitals.sleep = false;
    setClock(12);
    expect(call('sleep')).toEqual({ ok: false, message: 'You can only sleep at night, from 19:00.' });
    setClock(19);
    expect(call('sleep').ok).toBe(true);
    expect(call('sleep')).toEqual({ ok: false, message: 'You are already asleep.' });
  });

  it('by day, energy 55 naps until rested, and a sleep straight after is refused', () => {
    vitals().energy = 55;
    fallAsleep();
    expect(body().sleep).toEqual({ startT: 0, untilT: Infinity, kind: 'nap', bed: null });
    expect(body().anim).toBe('sleep');
    expect(rig.q.doing()).toBe('sleeping');
    // 45 energy at half a bed's 450 a day on the grass (Ruling MD): 0.2 of a 3,600 s day, 720 s (4.8 island hours).
    const out = live(900, () => !body().sleep).join('\n');
    expect(out).toMatch(/sleep: You woke up rested after sleeping 5 hours\./);
    expect(rig.ctx.world.t).toBeGreaterThan(715);
    expect(rig.ctx.world.t).toBeLessThan(730);
    expect(body().anim).toBe('idle');
    // What the owner's runs did 283 times (sleep at energy ~99.6, woken within seconds) is now refused.
    expect(call('sleep')).toEqual({
      ok: false,
      message: "You aren't tired enough to sleep now (energy 100/100). By day you can sleep when your energy is below 60; at night, from 19:00, you always can.",
    });
  });

  it('at 21:00 it walks to its own bed and lies in it', () => {
    const bed = onBig();
    setClock(21);
    const lines = fallAsleep(120);
    expect(lines.join('\n')).toContain('sleep: You reached your bed.');
    expect(body().pos).toEqual(bedTop(rig.ctx.world, bed));
    expect(body().sleep).toEqual({ startT: expect.any(Number), untilT: at(6), kind: 'night', bed: bed.id, getUpAt: expect.any(Object) });
    expect(dist2(body().sleep!.getUpAt!, bed.pos)).toBeLessThanOrEqual(REACH + 1e-6);    // where it stood when it got there
    expect(inBed(rig.ctx.world, body())).toBe(true);
    // Beside its bed, it lies down at once, in its own words.
    rig.q = new ActionQueue();
    wake(body(), 'test');
    stand(bed.pos.x + 1.2, bed.pos.y);
    expect(call('sleep')).toMatchObject({ ok: true, message: 'You lie down in your bed and fall asleep.' });
    expect(body().pos).toEqual(bedTop(rig.ctx.world, bed));
    expect(sleepWords(rig.ctx)).toBe('You lie down in your bed and fall asleep.');   // read back from where it lies (Task 2.6)
    expect(sleepPlaceWords(rig.ctx)).toBe('in their own bed.');      // the owner's feed: plain words, no id
  });

  it("another's bed it lies in is named by its id (the Full island's cabin)", () => {
    rig = makeRig(makeWorld('full'));
    const bed = [...rig.ctx.world.objects.values()].find((o) => o.kind === 'bed')!;
    setClock(22);
    stand(bed.pos.x + 1.2, bed.pos.y);
    expect(call('sleep')).toMatchObject({ ok: true, message: `You lie down in ${bed.id} and fall asleep.` });
    expect(body().sleep).toMatchObject({ kind: 'night', bed: bed.id });
    expect(sleepWords(rig.ctx)).toBe(`You lie down in ${bed.id} and fall asleep.`);
    expect(sleepPlaceWords(rig.ctx)).toBe('in a bed at the house.');
  });

  it('at 21:00 with full energy it sleeps until 06:00: it is not woken at energy 100', () => {
    setClock(21);
    expect(vitals().energy).toBe(100);
    fallAsleep();
    expect(body().sleep).toMatchObject({ kind: 'night', untilT: at(6), bed: null });
    live(at(6) - at(21) - 1);
    expect(body().sleep).not.toBeNull();
    expect(vitals().energy).toBe(100);
    const out = live(5, () => !body().sleep).join('\n');
    expect(out).toContain('sleep: You woke up in the morning after sleeping 9 hours.');
    expect(body().sleep).toBeNull();
    expect(rig.ctx.world.t).toBeGreaterThanOrEqual(at(6));
    expect(rig.ctx.world.t).toBeLessThan(at(6) + 1);
  });

  it('a nap still going at 19:00 lasts until 06:00', () => {
    setClock(18);
    vitals().energy = 10;
    fallAsleep();
    expect(body().sleep).toMatchObject({ kind: 'nap', untilT: Infinity });
    live(at(19) - at(18) + 1);
    expect(body().sleep).toMatchObject({ kind: 'night', untilT: at(6) });
    live(at(6) - at(19) - 2);                                        // rested long before; asleep all the same
    expect(vitals().energy).toBe(100);
    expect(body().sleep).not.toBeNull();
    const out = live(5, () => !body().sleep).join('\n');
    expect(out).toContain('sleep: You woke up in the morning after sleeping 12 hours.');
  });

  it('no reachable bed: on the ground, with the slower-rest words', () => {
    const GROUND = 'There is no free bed you can reach, so you lie down where you are, on the grass (rest 50% of a bed).';
    // No bed on the island: on the grass, energy rises 225 a day, not a bed's 450 (Ruling MD).
    setClock(21);
    vitals().energy = 40;
    expect(call('sleep')).toMatchObject({ ok: true, message: GROUND });
    expect(body().sleep).toMatchObject({ kind: 'night', bed: null });
    expect(inBed(rig.ctx.world, body())).toBe(false);
    rig.q.adopt(rig.ctx, { tool: 'sleep', args: {} }, resumeSleep(rig.ctx)!, tools);
    live(0.1 * dayLen());
    expect(vitals().energy).toBeCloseTo(40 + 225 * 0.1, 0);

    // A bed walled in where no walk gets to: the ground, where it stands.
    rig = makeRig(makeWorld('flat'));
    setClock(21);
    const { world } = rig.ctx;
    const bed = addObject('bed', { x: 10, y: 10 }, {}, 1);
    for (let x = 8; x <= 12; x += 0.25) {
      for (let y = 8; y <= 12; y += 0.25) {
        if (x > 8.3 && x < 11.7 && y > 8.3 && y < 11.7) continue;
        const [i, j] = world.grid.cellOf(x, y, 0);
        for (let k = 0; world.grid.dims.h0 + k * 0.25 < 8; k++) if (world.grid.get(i, j, k) === B.Air) world.grid.set(i, j, k, B.Stone);
      }
    }
    rig.ctx.nav = new NavGrid(world);
    const from = { ...body().pos };
    expect(call('sleep')).toMatchObject({ ok: true, message: GROUND });
    expect(body().pos).toEqual(from);
    expect(body().sleep).toMatchObject({ bed: null });
    expect(bed.kind).toBe('bed');

    // The Full island's only bed, taken by another sleeper: the ground too. (Task 3.2: the houses' beds taken away first.)
    rig = makeRig(makeWorld('full'));
    setClock(23);
    for (const o of [...rig.ctx.world.objects.values()]) if (o.kind === 'bed' && o.id !== 'bed#1') rig.ctx.world.removeObject(o.id);
    const cabin = [...rig.ctx.world.objects.values()].find((o) => o.kind === 'bed')!;
    const blue = withAgent(rig.ctx.world, 'Blue');
    blue.pos = bedTop(rig.ctx.world, cabin);
    blue.sleep = { startT: 0, untilT: at(6), kind: 'night', bed: cabin.id };
    expect(call('sleep').message).toMatch(/^There is no free bed you can reach, so you lie down where you are, on the [a-z ]+ \(rest \d+% of a bed\)\.$/);
    expect(body().sleep).toMatchObject({ bed: null });
  });

  it('on the ground it rests a share of a bed by what it lies on: grass 50%, sand 70%, rock 25%; a bed 100% (Ruling MD)', () => {
    const { world } = rig.ctx;
    setClock(21);
    const tenth = 0.1 * dayLen();
    /** Lies down at (x, 0), on `block` laid as the top of the ground there; its message and the energy a tenth of a day gives. */
    const restOn = (x: number, block: number | null): [string, number] => {
      if (block !== null) {
        const [i, j, k] = world.grid.cellOf(x, 0, world.grid.standH(x, 0) - 0.01);
        world.grid.set(i, j, k, block);
      }
      stand(x, 0);
      body().sleep = null;
      vitals().energy = 0;
      const said = call('sleep').message;
      expect(sleepWords(rig.ctx)).toBe(said);                         // the same words, read back from where it lies (Task 2.6)
      stepVitals(body(), tenth, dayLen(), world.cfg.vitals, vitalMods(world, body()), world.t);
      return [said, vitals().energy];
    };
    const ground = (on: string, pct: number) => `There is no free bed you can reach, so you lie down where you are, on ${on} (rest ${pct}% of a bed).`;
    expect(restOn(5.1, null)).toEqual([ground('the grass', 50), expect.closeTo(45 * 0.5, 6)]);
    expect(restOn(7.1, B.Sand)).toEqual([ground('the sand', 70), expect.closeTo(45 * 0.7, 6)]);
    expect(sleepPlaceWords(rig.ctx)).toBe('on the sand (rest 70% of a bed).');   // the owner's feed (Task 2.6)
    expect(restOn(9.1, B.Rock)).toEqual([ground('the rock', 25), expect.closeTo(45 * 0.25, 6)]);
    expect(restOn(11.1, B.StoneBrick)).toEqual([ground('the stone floor', 25), expect.closeTo(45 * 0.25, 6)]);
    expect(restOn(13.1, B.Planks)).toEqual([ground('the wooden floor', 50), expect.closeTo(45 * 0.5, 6)]);
    expect(restOn(15.1, B.Snow)).toEqual([ground('the snow', 25), expect.closeTo(45 * 0.25, 6)]);
    expect(GROUND_REST[B.Dirt]).toEqual({ rest: 0.5, on: 'the dirt' });
    expect(GROUND_REST[B.Gravel]?.rest).toBe(0.25);
    expect(GROUND_REST[B.CaveRock]?.rest).toBe(0.25);
    const bed = addObject('bed', { x: 20, y: 0 }, {}, 1);                // a bed: all of it (450 a day)
    expect(restOn(21.2, null)).toEqual([`You lie down in ${bed.id} and fall asleep.`, expect.closeTo(45, 6)]);
  });

  it('its name shouted from 3 m wakes it; from 10 m, or without its name, it sleeps on', () => {
    const { world } = rig.ctx;
    const blue = withAgent(world, 'Blue');
    const shout = (text: string) => executeCall(rig.ctx, { tool: 'shout', args: { text } }, tools);
    const sleepBlue = (x: number) => {
      blue.sleep = null;
      blue.pos = { x, y: 0, h: world.grid.standH(x, 0) };
      blue.vitals!.energy = 40;
      expect(executeCall({ ...rig.ctx, agent: blue }, { tool: 'sleep', args: {} }, tools).ok).toBe(true);
    };
    stand(0, 0);
    setClock(22);
    sleepBlue(10);
    expect(shout('Blue! Wake up!').ok).toBe(true);
    expect(blue.sleep).not.toBeNull();                               // 10 m away
    sleepBlue(3);
    shout('Is anyone awake? Blueberries here.');
    expect(blue.sleep).not.toBeNull();                               // not its name, not as a whole word
    expect(rig.ctx.sys.hearing!.take(blue.id)).toEqual([]);          // and a sleeper hears nothing
    shout('Wake up, BLUE.');
    expect(blue.sleep).toBeNull();
    expect(blue.wakeReason).toBe('Red shouted your name and woke you up.');
    expect(rig.ctx.sys.hearing!.take(blue.id).join('\n')).toContain('Wake up, BLUE.');   // woken first, it hears the shout
    // wakeNamed says who it woke, never the shouter, the dead, the far or the unnamed.
    blue.wakeReason = null;
    sleepBlue(3);
    expect(NAME_WAKE_M).toBe(5);
    expect(wakeNamed(world, body(), 'red blue')).toEqual([blue.id]);
    expect(wakeNamed(world, body(), 'blue')).toEqual([]);           // already awake
  });

  it('after waking on the bed, it can walk away (Big and Full)', () => {
    for (const island of ['big', 'full'] as const) {
      const bed = island === 'big' ? onBig() : (rig = makeRig(makeWorld('full')), [...rig.ctx.world.objects.values()].find((o) => o.kind === 'bed')!);
      setClock(21);
      fallAsleep(120);
      expect(body().pos, island).toEqual(bedTop(rig.ctx.world, bed));
      wake(body(), 'Someone shook you awake.');
      expect(live(1).join('\n')).toContain('sleep: Someone shook you awake.');
      const away = spotAway(bedTop(rig.ctx.world, bed));
      rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: `${away.x.toFixed(2)},${away.y.toFixed(2)}` } }], tools);
      const out = stepUntilIdle(rig.q, rig.ctx, tools, 120).join('\n');
      expect(out, island).toContain('go_to: You arrived at the spot');
      expect(dist2(body().pos, away), island).toBeLessThan(0.1);

      // Ruling FY from the bed (review I-2): a go_to that comes while it sleeps gets it up, and the walk gets there.
      setClock(22);
      fallAsleep(120);
      expect(body().pos, island).toEqual(bedTop(rig.ctx.world, bed));
      const back = [...rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: `${away.x.toFixed(2)},${away.y.toFixed(2)}` } }], tools)];
      expect(back, island).toEqual(['sleep: You get up.']);
      back.push(...stepUntilIdle(rig.q, rig.ctx, tools, 120));
      expect(back.join('\n'), island).toContain('go_to: You arrived at the spot');
      expect(dist2(body().pos, away), island).toBeLessThan(0.1);
    }
  });

  it('weak health wakes a sleeper when the health it is shown falls below 30, so the words "below 30" are true (Ruling MH, H1)', () => {
    rig.ctx.world.cfg.vitals.health = true;
    const asleep = () => { body().sleep = { startT: 0, untilT: Infinity, kind: 'nap', bed: null }; body().wakeReason = null; };
    asleep();
    vitals().health = 29.7;                                         // shown as 30, as it was before (30.2)
    expect(wakeIfWeak(rig.ctx.world, body(), 30.2)).toBe(false);
    expect(body().sleep).not.toBeNull();
    vitals().health = 29.4;                                         // shown as 29
    expect(wakeIfWeak(rig.ctx.world, body(), 29.7)).toBe(true);
    expect(body().wakeReason).toBe('You woke up feeling very weak: your health fell below 30.');
    asleep();                                                       // a sleep begun below the line is not cut again
    vitals().health = 20;
    expect(wakeIfWeak(rig.ctx.world, body(), 29.4)).toBe(false);
  });

  it('a sleeper in a bed asked to climb a tree plans its walk from where it gets up, as go_to does (H1)', () => {
    const bed = onBig();
    const { world } = rig.ctx;
    setClock(21);
    fallAsleep(120);
    const up = { ...body().sleep!.getUpAt! };
    /** The tool's first answer to a sleeper in its bed, and to the same agent awake where it gets up. */
    const fromBedAndUp = (tool: string, args: Record<string, unknown>): [string, string] => {
      rig.q = new ActionQueue();
      const inBedLines = rig.q.accept(rig.ctx, [{ tool, args }], tools).join('\n');
      rig.q = new ActionQueue();
      wake(body(), 'test');
      body().pos = { ...up };
      const upLines = rig.q.accept(rig.ctx, [{ tool, args }], tools).join('\n');
      rig.q = new ActionQueue();
      body().upIn = null;
      fallAsleep(120);                                              // back in bed for the next one
      expect(body().pos).toEqual(bedTop(world, bed));
      return [inBedLines, upLines];
    };
    const trees = [...world.objects.values()].filter((o) => TREE_KINDS.has(o.kind)).sort((a, b) => dist2(up, a.pos) - dist2(up, b.pos));
    let climbs = 0;
    for (const tree of trees.slice(0, 6)) {
      const [inBedLines, upLines] = fromBedAndUp('climb_tree', { target: tree.id });
      if (/no way up/.test(upLines)) continue;
      expect(inBedLines.replace('sleep: You get up.\n', '')).toBe(upLines);
      climbs++;
    }
    expect(climbs).toBeGreaterThan(0);
    // mine's half (which block, and the walk to it, from where it gets up) is mineTarget.test's "for a sleeper in a bed" (H1
    // fix round): a bare mine here was only ever refused for naming no spot, in bed or not.
  });

  it('a walk to bed ends inside its building from every side, and it gets up there with a way out (review I-1; Big and Full)', () => {
    for (const island of ['big', 'full'] as const) {
      const bed = island === 'big' ? onBig() : (rig = makeRig(makeWorld('full')), [...rig.ctx.world.objects.values()].find((o) => o.kind === 'bed')!);
      const { world, nav } = rig.ctx;
      const house = buildingOf(bed);
      const spawn = world.spawns[0];
      const open = (p: XY): boolean => world.inBounds(p.x, p.y) && !world.isSea(p.x, p.y) && !!nav.findPath(spawn, p)?.reached;
      const mid = { x: (house.x0 + house.x1) / 2, y: (house.y0 + house.y1) / 2 };
      // The spawn, two metres out from each wall's middle, and a spot outside the wall but within reach of the bed.
      const starts: XY[] = [spawn, { x: house.x0 - 2, y: mid.y }, { x: house.x1 + 2, y: mid.y }, { x: mid.x, y: house.y0 - 2 }, { x: mid.x, y: house.y1 + 2 }];
      let close: XY | null = null;
      for (let a = 0; a < 2 * Math.PI && !close; a += Math.PI / 16) {
        for (const r of [1, 1.2, 1.4]) {
          const p = { x: bed.pos.x + r * Math.cos(a), y: bed.pos.y + r * Math.sin(a) };
          if (!inRect(p, house) && open(p)) { close = p; break; }
        }
      }
      expect(close, island).not.toBeNull();
      starts.push(close!);
      let tried = 0;
      for (const s of starts.filter(open)) {
        const from = `${island} from ${s.x.toFixed(2)},${s.y.toFixed(2)}`;
        rig.q = new ActionQueue();
        body().sleep = null;
        stand(s.x, s.y);
        setClock(21);
        fallAsleep(200);
        expect(body().sleep, from).toMatchObject({ kind: 'night', bed: bed.id });
        const up = body().sleep!.getUpAt!;
        expect(inRect(up, house), from).toBe(true);
        expect(besideBed(world, up, bed), from).toBe(true);
        expect(nav.findPath(up, spawn)?.reached, from).toBe(true);
        tried++;
      }
      expect(tried, island).toBeGreaterThanOrEqual(4);
    }
  });

  it("on the Full island, one who finds the cabin bed taken when it gets there lies down inside the house (review I-1)", () => {
    rig = makeRig(makeWorld('full'));
    const { world } = rig.ctx;
    const bed = [...world.objects.values()].find((o) => o.kind === 'bed')!;
    setClock(21);
    rig.q.accept(rig.ctx, [{ tool: 'sleep', args: {} }], tools);
    expect(rig.q.current?.kind).toBe('walk');
    const blue = withAgent(world, 'Blue');                              // Blue gets there first
    blue.pos = bedTop(world, bed);
    blue.sleep = { startT: world.t, untilT: at(6), kind: 'night', bed: bed.id };
    const lines = live(60, () => !!body().sleep);
    expect(lines.join('\n')).toContain(`sleep: You reached ${bed.id}.`);
    expect(body().sleep).toMatchObject({ kind: 'night', bed: null });
    expect(inRect(body().pos, buildingOf(bed))).toBe(true);
  });

  it('at night a walk to bed blocked on the way ends in sleep where it stopped; by day it fails (Ruling MI)', () => {
    for (const night of [true, false]) {
      onBig();
      const { world } = rig.ctx;
      setClock(night ? 21 : 12);
      vitals().energy = 30;                                              // tired enough by day
      rig.q.accept(rig.ctx, [{ tool: 'sleep', args: {} }], tools);
      expect(rig.q.current?.kind).toBe('walk');
      live(3);
      // A ring of tall stone round where it stands now: no way on.
      const at = { ...body().pos };
      for (let x = at.x - 1.5; x <= at.x + 1.5; x += 0.25) {
        for (let y = at.y - 1.5; y <= at.y + 1.5; y += 0.25) {
          const d = Math.hypot(x - at.x, y - at.y);
          if (d < 0.75 || d > 1.25) continue;
          const [i, j, k0] = world.grid.cellOf(x, y, at.h);
          for (let k = k0; k < k0 + 16; k++) if (world.grid.get(i, j, k) === B.Air) world.setBlock(i, j, k, B.Stone);
        }
      }
      rig.ctx.nav.rebuild(at.x - 2, at.y - 2, at.x + 2, at.y + 2);
      const lines = live(20, () => !!body().sleep || !rig.q.current).join('\n');
      expect(lines, `night ${night}`).toContain('sleep: Your way is blocked.');
      if (night) {
        expect(body().sleep).toMatchObject({ kind: 'night', bed: null });
        expect(Math.hypot(body().pos.x - at.x, body().pos.y - at.y)).toBeLessThan(0.75);
      } else expect(body().sleep).toBeFalsy();
    }
  });

  it('at night a walk to bed that ends short of the bed ends in sleep where it stopped; by day it fails (Ruling MI, H1)', () => {
    for (const night of [true, false]) {
      const bed = onBig();
      setClock(night ? 21 : 12);
      vitals().energy = 30;                                              // tired enough by day
      rig.q.accept(rig.ctx, [{ tool: 'sleep', args: {} }], tools);
      const walk = rig.q.current;
      expect(walk?.kind).toBe('walk');
      if (walk?.kind !== 'walk') return;
      // The way ends after its first leg, short of the bed, and it knows it does not get there: a walk that stops short.
      walk.path.points.splice(2);
      walk.path.modes.splice(1);
      walk.path.reached = false;
      const end = walk.path.points[1];
      expect(dist2(end, bed.pos)).toBeGreaterThan(REACH);
      const lines = live(60, () => !!body().sleep || (!rig.q.current && !rig.q.pending.length)).join('\n');
      expect(lines, `night ${night}`).toMatch(/^sleep: You can't get all the way there/m);
      if (night) {
        expect(body().sleep, 'night').toMatchObject({ kind: 'night', bed: null });
        expect(dist2(body().pos, end)).toBeLessThan(0.5);
      } else expect(body().sleep, 'day').toBeFalsy();
    }
  });

  it('a sleeper stays in its bed with someone standing beside it', () => {
    const bed = onBig();
    setClock(21);
    fallAsleep(120);
    const top = bedTop(rig.ctx.world, bed);
    expect(body().pos).toEqual(top);
    const { world } = rig.ctx;
    const blue = withAgent(world, 'Blue');                            // on the bed beside it, closer than any two may stand
    blue.pos = { x: top.x + 0.2, y: top.y, h: world.grid.standH(top.x + 0.2, top.y) };
    live(at(6) - rig.ctx.world.t - 10);
    expect(body().sleep).not.toBeNull();
    expect(body().pos).toEqual(top);
    // Two partners in one bed: neither is pushed out of it.
    blue.pos = { ...top };
    blue.sleep = { startT: world.t, untilT: at(6), kind: 'night', bed: bed.id };
    live(5);
    expect(body().pos).toEqual(top);
    expect(blue.pos).toEqual(top);
  });

  it('a nap saved and resumed keeps no end of its own; a sleep saved without a kind reads as a night', () => {
    vitals().energy = 30;
    fallAsleep();
    const saved = JSON.parse(JSON.stringify(body().sleep));           // what a snapshot keeps: Infinity is null in JSON
    expect(saved.untilT).toBeNull();
    body().sleep = saved;
    rig.q = new ActionQueue();
    rig.q.adopt(rig.ctx, { tool: 'sleep', args: {} }, resumeSleep(rig.ctx)!, tools);
    expect(body().sleep).toEqual({ startT: 0, untilT: Infinity, kind: 'nap', bed: null });
    live(10);
    expect(body().sleep).not.toBeNull();

    body().sleep = { startT: 0, untilT: at(9) } as unknown as AgentBody['sleep'];   // from before Task 2.5
    resumeSleep(rig.ctx);
    expect(body().sleep).toEqual({ startT: 0, untilT: at(9), kind: 'night', bed: null });
  });

  it('is woken by wake(), which tells the agent why', () => {
    vitals().energy = 40;
    rig.q.accept(rig.ctx, [{ tool: 'sleep', args: {} }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 3);
    expect(wake(rig.ctx.agent, 'Something hit you and you woke up.')).toBe(true);
    expect(wake(rig.ctx.agent, 'again')).toBe(false);
    const out = stepUntilIdle(rig.q, rig.ctx, tools, 3).join('\n');
    expect(out).toContain('sleep: Something hit you and you woke up.');
    expect(rig.ctx.agent.sleep).toBeNull();
    expect(rig.ctx.agent.anim).toBe('idle');
    expect(rig.q.current).toBeNull();
  });

  it('a bed counts only for the one asleep in it', () => {
    const bed = addObject('bed', { x: 5, y: 0 }, {}, 1);
    stand(5.5, 0.5);
    expect(inBed(rig.ctx.world, rig.ctx.agent)).toBe(false);          // awake beside it
    rig.ctx.agent.sleep = { startT: 0, untilT: 1e9, kind: 'nap', bed: null };
    expect(inBed(rig.ctx.world, rig.ctx.agent)).toBe(false);          // asleep beside it, on the ground
    rig.ctx.agent.sleep = { startT: 0, untilT: 1e9, kind: 'night', bed: bed.id };
    expect(inBed(rig.ctx.world, rig.ctx.agent)).toBe(true);
  });

  it('sleepers do not see gestures', () => {
    const { world } = rig.ctx;
    const blue = withAgent(world, 'Blue');
    const green = withAgent(world, 'Green');
    blue.sleep = { startT: 0, untilT: 999, kind: 'night', bed: null };
    rig.ctx.sys.sightings!.post(world, rig.ctx.agent, () => 'Red waved.');
    expect(rig.ctx.sys.sightings!.take(blue.id)).toEqual([]);
    expect(rig.ctx.sys.sightings!.take(green.id)).toEqual(['Red waved.']);
  });
});

describe('pick', () => {
  it('takes a berry from a bush, walking there first, and the bush regrows 1 per 0.2 island day up to 5', () => {
    const bush = addObject('bush', { x: 8, y: 0 }, { berries: 3, growT: 0 });
    const out = act('pick', { target: bush.id });
    expect(out).toContain('You picked a berry');
    const held = rig.ctx.agent.inventory.map((id) => rig.ctx.world.items.get(id)!);
    expect(held.map((i) => i.kind)).toEqual(['berries']);
    expect(held[0].owner).toBe('agent-1');
    expect(pickableCount(bush, rig.ctx.world)).toBe(2);
    rig.ctx.world.clock.t += 0.2 * dayLen();
    expect(pickableCount(bush, rig.ctx.world)).toBe(3);
    rig.ctx.world.clock.t += 10 * dayLen();
    expect(pickableCount(bush, rig.ctx.world)).toBe(5);
  });

  it('points to pick_up when the target is an item (Task 3.8 run: Gemma tried pick on seeds and a ball many times)', () => {
    const { world, agent } = rig.ctx;
    const ball = world.addItem('ball', { x: agent.pos.x + 1, y: agent.pos.y, h: agent.pos.h });
    expect(call('pick', { target: ball.id })).toEqual({
      ok: false, message: `pick is for berries, mushrooms and ripe vegetables. To put the ball (${ball.id}) in your bag, use pick_up.`,
    });
    world.removeItem(ball.id);
  });

  it('finds the source when told what to pick (Ruling CA check: "pick berries" beside a bush said none were near)', () => {
    const w = rig.ctx.world;
    addObject('bush', { x: 1, y: 0 }, { berries: 0, growT: 0 });             // nearest, but bare
    const bush = addObject('bush', { x: 3, y: 0 }, { berries: 2, growT: 0 });
    expect(act('pick', { target: 'berries' })).toContain('You picked a berry');
    expect(pickableCount(bush, w)).toBe(1);
    addObject('mushroom_patch', { x: 0, y: 2 }, { mushrooms: 1, growT: 0 });
    expect(act('pick', { target: 'mushrooms' })).toContain('You picked a mushroom');
    addObject('garden_plot', { x: -2, y: 0 }, { crop: 'vegetable', plantedT: -1e9 }, 0.75);
    expect(act('pick', { target: 'a vegetable' })).toContain('You picked a vegetable');
    expect(call('pick', { target: 'vegetables' })).toEqual({ ok: false, message: "You don't see a ripe garden plot nearby." });
  });

  it('says so when the bush is empty', () => {
    const bush = addObject('bush', { x: 1, y: 0 }, { berries: 0, growT: 0 });
    expect(call('pick', { target: bush.id })).toEqual({ ok: false, message: 'That bush has no berries left.' });
  });

  it('a garden plot gives a vegetable only when ripe', () => {
    const plot = addObject('garden_plot', { x: 1, y: 0 }, { crop: 'vegetable', plantedT: 0 }, 0.75);
    expect(call('pick', { target: plot.id })).toEqual({ ok: false, message: "That plot isn't ripe yet." });
    rig.ctx.world.clock.t = dayLen();
    const r = call('pick', { target: plot.id });
    expect(r.ok).toBe(true);
    expect(rig.ctx.agent.inventory.map((id) => rig.ctx.world.items.get(id)!.kind)).toEqual(['vegetable']);
    expect(plot.state).toEqual({});
    expect(call('pick', { target: plot.id })).toEqual({ ok: false, message: 'Nothing is growing in that plot.' });
  });

  it('refuses things that cannot be picked', () => {
    const bed = addObject('bed', { x: 1, y: 0 }, {});
    expect(call('pick', { target: bed.id }).ok).toBe(false);
  });
});

describe('plant', () => {
  it('puts a seed into an empty plot; ripe after one island day', () => {
    const plot = addObject('garden_plot', { x: 6, y: 0 }, {}, 0.75);
    const seed = hold('seed');
    const out = act('plant', { seed: 'seed', at: plot.id });
    expect(out).toContain('You planted a seed');
    expect(plot.state).toEqual({ crop: 'vegetable', plantedT: expect.any(Number), plantedBy: rig.ctx.agent.id });
    expect(rig.ctx.world.items.has(seed.id)).toBe(false);
    const planted = plot.state.plantedT as number;
    rig.ctx.world.clock.t = planted + dayLen() - 1;
    expect(call('pick', { target: plot.id }).message).toBe("That plot isn't ripe yet.");
    rig.ctx.world.clock.t = planted + dayLen();
    expect(call('pick', { target: plot.id }).ok).toBe(true);
  });

  it('says a ripe vegetable is waiting when told to plant in a ripe plot (Ruling CA check: Qwen took it for "already growing")', () => {
    const plot = addObject('garden_plot', { x: 1, y: 0 }, { crop: 'vegetable', plantedT: -1e9 }, 0.75);
    hold('seed');
    expect(call('plant', { seed: 'seed', at: plot.id })).toEqual({ ok: false, message: 'A ripe vegetable is waiting in that plot: pick it first.' });
  });

  it('needs an empty plot and a seed', () => {
    const plot = addObject('garden_plot', { x: 1, y: 0 }, { crop: 'vegetable', plantedT: 0 }, 0.75);
    hold('seed');
    expect(call('plant', { seed: 'seed', at: plot.id })).toEqual({ ok: false, message: 'Something is already growing in that plot.' });
    expect(call('plant', { seed: 'stone' })).toEqual({ ok: false, message: "You aren't holding that." });
  });

  it('without a spot, uses the nearest empty plot', () => {
    const full = addObject('garden_plot', { x: 1, y: 0 }, { crop: 'vegetable', plantedT: 0 }, 0.75);
    const free = addObject('garden_plot', { x: 2, y: 3 }, {}, 0.75);
    hold('seed');
    expect(act('plant', { seed: 'seed' })).toContain('You planted a seed');
    expect(full.state.plantedT).toBe(0);
    expect(free.state.crop).toBe('vegetable');
  });
});

describe('fish', () => {
  beforeEach(() => { rig = makeRig(makeWorld('full')); });

  it('needs water within 2 m', () => {
    stand(13, 7.5);
    expect(call('fish')).toEqual({ ok: false, message: "There's no water close enough to fish." });
  });

  it('catches a fish into the hands after 20 seconds (or nothing)', () => {
    standBesideSea();
    hold('fishing_rod');
    const r = call('fish');
    expect(r.activity).toMatchObject({ kind: 'timed', anim: 'idle' });
    expect((r.activity as { untilT: number }).untilT).toBeCloseTo(rig.ctx.world.t + 20);
  });

  it('with a rod about 60% of tries succeed', () => {
    standBesideSea();
    const rod = hold('fishing_rod');
    let caught = 0;
    for (let i = 0; i < 50; i++) {
      rig.ctx.agent.inventory = [rod.id];
      if (act('fish', {}, 30).includes('You caught a fish')) caught++;
    }
    expect(caught / 50).toBeGreaterThan(0.45);
    expect(caught / 50).toBeLessThan(0.75);
  });

  it('by hand about a quarter succeed, and an event multiplier from ctx.sys.mods helps', () => {
    standBesideSea();
    const rate = (n: number) => {
      let caught = 0;
      for (let i = 0; i < n; i++) {
        rig.ctx.agent.inventory = [];
        if (act('fish', {}, 30).includes('You caught a fish')) caught++;
      }
      return caught / n;
    };
    rig.ctx.rng = new Rng(7);
    const plain = rate(200);
    expect(plain).toBeGreaterThan(0.15);
    expect(plain).toBeLessThan(0.35);
    rig.ctx.sys.mods = { fishMult: 2 };
    const boosted = rate(200);
    expect(boosted).toBeGreaterThan(0.4);
    expect(boosted).toBeLessThan(0.6);
  });

  it('the chance is capped at 95%', () => {
    expect(fishChance(false, 1)).toBe(0.25);
    expect(fishChance(true, 1)).toBe(0.6);
    expect(fishChance(true, 2)).toBeCloseTo(0.95);
    expect(fishChance(true, 10)).toBe(0.95);
    expect(fishChance(false, 2)).toBe(0.5);
  });
});

describe('cook', () => {
  beforeEach(() => { rig = makeRig(makeWorld('full')); });
  const campfire = () => [...rig.ctx.world.objects.values()].find((o) => o.kind === 'campfire')!;
  const fireplace = () => [...rig.ctx.world.objects.values()].find((o) => o.kind === 'fireplace')!;

  it('turns a raw fish into a cooked one beside a lit fire after 10 seconds', () => {
    const fire = campfire();
    stand(fire.pos.x + 1.5, fire.pos.y);
    const fish = hold('fish');
    const r = call('cook', { item: 'fish' });
    expect(r.activity).toMatchObject({ kind: 'timed' });
    expect(rig.ctx.world.items.has(fish.id)).toBe(true);        // not yet
    rig.q.accept(rig.ctx, [{ tool: 'cook', args: { item: 'fish' } }], tools);
    const out = stepUntilIdle(rig.q, rig.ctx, tools, 30).join('\n');
    expect(out).toContain('You cooked the fish');
    expect(rig.ctx.world.items.has(fish.id)).toBe(false);
    const held = rig.ctx.agent.inventory.map((id) => rig.ctx.world.items.get(id)!.kind);
    expect(held).toEqual(['cooked_fish']);
    expect(rig.ctx.world.t).toBeCloseTo(10, 0);
  });

  it('needs a lit fire', () => {
    const fp = fireplace();
    stand(fp.pos.x + 1.5, fp.pos.y);
    hold('fish');
    expect(call('cook', { item: 'fish' })).toEqual({ ok: false, message: 'You need a lit fire to cook.' });
    stand(13, 20);
    expect(call('cook', { item: 'fish' })).toEqual({ ok: false, message: 'You need a lit fire to cook.' });
  });

  it('only fish can be cooked', () => {
    const fire = campfire();
    stand(fire.pos.x + 1.5, fire.pos.y);
    hold('stone');
    expect(call('cook', { item: 'stone' })).toEqual({ ok: false, message: 'Only a raw fish can be cooked.' });
  });
});

describe('light_fire', () => {
  beforeEach(() => { rig = makeRig(makeWorld('full')); });
  const fireplace = () => [...rig.ctx.world.objects.values()].find((o) => o.kind === 'fireplace')!;

  it('needs a stick', () => {
    expect(call('light_fire', { target: fireplace().id })).toEqual({ ok: false, message: 'You need a stick to light a fire.' });
  });

  it('walks to the fireplace, uses up the stick and lights it', () => {
    const fp = fireplace();
    expect(fp.state.lit).toBe(false);
    const stick = hold('stick');
    const out = act('light_fire', { target: fp.id }, 120);
    expect(out).toContain('You lit the fireplace');
    expect(fp.state.lit).toBe(true);
    expect(rig.ctx.world.items.has(stick.id)).toBe(false);
    expect(rig.ctx.agent.inventory).toEqual([]);
  });

  it('keeps the stick when the fire is already burning, and refuses non-fires', () => {
    const fp = fireplace();
    fp.state.lit = true;
    const stick = hold('stick');
    stand(fp.pos.x + 1, fp.pos.y);
    expect(call('light_fire', { target: fp.id })).toEqual({ ok: false, message: 'It is already burning.' });
    expect(rig.ctx.world.items.has(stick.id)).toBe(true);
    const bed = [...rig.ctx.world.objects.values()].find((o) => o.kind === 'bed')!;
    expect(call('light_fire', { target: bed.id }).ok).toBe(false);
  });
});

describe('availability', () => {
  const names = (run: ReturnType<typeof defaultRunConfig>) => toolsFor(run).map((t) => t.name);
  const SURVIVAL = ['eat', 'drink', 'sleep', 'pick', 'fish', 'plant', 'cook', 'light_fire'];

  it('Classic (no vitals) does not offer them', () => {
    const list = names(defaultRunConfig(classicWorld(1)));
    for (const n of SURVIVAL) expect(list).not.toContain(n);
  });

  it('any one vital switches them on', () => {
    const base = fullWorld(1);
    const off = { hunger: false, thirst: false, sleep: false, health: false };
    expect(names(defaultRunConfig({ ...base, vitals: off }))).not.toContain('eat');
    for (const k of Object.keys(off)) {
      const list = names(defaultRunConfig({ ...base, vitals: { ...off, [k]: true } }));
      for (const n of SURVIVAL) expect(list).toContain(n);
    }
  });

  it('files food under eating, sleep under resting and the rest under working', () => {
    const cat = (n: string) => ALL_TOOLS.find((t) => t.name === n)!.category;
    expect([cat('eat'), cat('drink'), cat('sleep')]).toEqual(['eating', 'eating', 'resting']);
    for (const n of ['pick', 'fish', 'plant', 'cook', 'light_fire']) expect(cat(n)).toBe('working');
  });
});

describe('examine', () => {
  it('shows berries left, ripeness and whether a fire is lit', () => {
    const bush = addObject('bush', { x: 1, y: 0 }, { berries: 2, growT: 0 });
    expect(call('examine', { target: bush.id }).message).toContain('It has 2 berries you could pick.');
    bush.state.berries = 0;
    expect(call('examine', { target: bush.id }).message).toContain('no berries on it');
    const plot = addObject('garden_plot', { x: 2, y: 0 }, {});
    expect(call('examine', { target: plot.id }).message).toContain('The soil is empty.');
    plot.state = { crop: 'vegetable', plantedT: 0 };
    expect(call('examine', { target: plot.id }).message).toContain('not ripe yet');
    rig.ctx.world.clock.t = dayLen();
    expect(call('examine', { target: plot.id }).message).toContain('ripe and ready to pick');
    const fire = addObject('fireplace', { x: 0, y: 2 }, { lit: false });
    expect(call('examine', { target: fire.id }).message).toContain('It is not lit.');
    fire.state.lit = true;
    expect(call('examine', { target: fire.id }).message).toContain('It is lit.');
  });
});

describe('the Full island garden at the start (Ruling CA)', () => {
  it('has two plots ripe at once, whatever the day length, two empty for planting, and Classic none', () => {
    for (const dayLengthSec of [1800, 86400]) {
      const world = makeWorld('full', dayLengthSec);
      const plots = [...world.objects.values()].filter((o) => o.kind === 'garden_plot');
      expect(plots.map((p) => cropStatus(p, world)).sort()).toEqual(['empty', 'empty', 'ripe', 'ripe']);
    }
    expect([...makeWorld('classic').objects.values()].filter((o) => o.kind === 'garden_plot')).toEqual([]);
  });

  it('gives a vegetable from a ripe plot on the first turn, and the plot is then empty for planting', () => {
    const r = makeRig(makeWorld('full', 1800));
    const plot = [...r.ctx.world.objects.values()].find((o) => o.kind === 'garden_plot' && cropStatus(o, r.ctx.world) === 'ripe')!;
    r.ctx.agent.pos = { ...plot.pos, x: plot.pos.x + 1 };
    const res = executeCall(r.ctx, { tool: 'pick', args: { target: plot.id } }, tools);
    expect(res.message).toMatch(/^You picked a vegetable/);
    expect(cropStatus(plot, r.ctx.world)).toBe('empty');
  });
});
