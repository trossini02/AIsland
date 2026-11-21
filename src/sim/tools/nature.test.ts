import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { fullWorld, type WorldConfig } from '../../shared/config';
import type { GeneratedWorld, WorldObject } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { FlowerRegrowth } from '../flowers';
import { Rng } from '../rng';
import { flatGenerated, makeWorld } from '../testing';
import { CELL } from '../voxels';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { ZombieDirector } from '../zombies';
import { DIVE, FORAGE, LISTEN_RANGE, TREE_VIEW_BONUS } from './nature';
import { makeParty, type Party, type PartyName } from './party';

// Task 7.3, batch B (spec §12.3): forage, pick_flowers, dive, climb_tree and listen (plant_tree is in growth.test.ts).

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);
const youLine = (obs: string) => obs.split('\n').find((l) => l.startsWith('YOU:'))!;
const youSee = (obs: string) => {
  const lines = obs.split('\n');
  const from = lines.findIndex((l) => l.startsWith('YOU SEE'));
  const to = lines.findIndex((l, i) => i > from && !l.startsWith('- '));
  return lines.slice(from, to < 0 ? undefined : to).join('\n');
};

/** One decision of one call, run to its end: its lines. */
function act(p: Party, name: PartyName, tool: string, seconds: number, args: Record<string, unknown> = {}): string[] {
  return [...p.decide(name, [call(tool, args)]), ...p.tick(seconds)[name]];
}

const FLOWERS = new Set<number>([B.FlowerRed, B.FlowerYellow, B.FlowerWhite]);
/** The flower cells whose columns lie within `r` m of (x, y). */
function flowersNear(w: World, x: number, y: number, r: number): number[] {
  const out: number[] = [];
  const n = Math.ceil(r / CELL);
  const [ci, cj] = w.grid.cellOf(x, y, 0);
  for (let j = cj - n; j <= cj + n; j++) {
    for (let i = ci - n; i <= ci + n; i++) {
      if (dist2({ x, y }, w.grid.centerOf(i, j, 0)) > r) continue;
      for (let k = 0; k < w.grid.dims.nh; k++) if (FLOWERS.has(w.grid.get(i, j, k))) out.push(w.grid.index(i, j, k));
    }
  }
  return out;
}

describe('forage', () => {
  it('on beach sand finds what the seeded draw gives (a shell 0.5, a stone 0.2), owned by the forager; the 4th find in an island hour is refused', () => {
    expect(FORAGE).toEqual({ seconds: 30, findsPerIslandHour: 3 });
    const seed = 11;
    const p = makeParty(1, makeWorld('full', 86_400), seed);      // a day of 24 hours: an island hour is an hour of the run
    p.place('Red', 0, 45);                                         // the south beach
    const draws = new Rng(seed);
    const expected = (): string => {
      const r = draws.next();
      return r < 0.5 ? 'a shell' : r < 0.7 ? 'a stone' : 'nothing';
    };
    let finds = 0;
    while (finds < 3) {
      const want = expected();
      const lines = act(p, 'Red', 'forage', 30.2);
      expect(lines).toEqual([want === 'nothing' ? 'forage: You searched the ground and found nothing.' : `forage: You found ${want}.`]);
      if (want !== 'nothing') finds++;
    }
    const spawned = ofType(p, 'item_spawned');
    expect(spawned).toHaveLength(3);
    for (const e of spawned) {
      expect(e.by).toBe('agent-1');
      expect(p.world.items.get(e.itemId)).toMatchObject({ owner: 'agent-1', heldBy: 'agent-1' });
    }
    expect(p.call('Red', 'forage')).toEqual({ ok: false, message: "You've found enough for now. Try again in an hour." });
  });

  it('finds a mushroom or a stick in the forest, a seed or berries on other grass, and nothing on snow', () => {
    const p = makeParty(1, makeWorld('full', 86_400), 3);
    const forest = p.world.places.find((pl) => pl.name === 'forest')!;
    const kinds = new Set<string>();
    const lookout = p.world.places.find((pl) => pl.name === 'lookout')!;
    p.place('Red', lookout.center.x + 1, lookout.center.y);        // snow
    expect(act(p, 'Red', 'forage', 30.2)).toEqual(['forage: You searched the ground and found nothing.']);
    p.place('Red', forest.center.x, forest.center.y);
    for (let n = 0; n < 12; n++) for (const l of act(p, 'Red', 'forage', 30.2)) kinds.add(l);
    const ENOUGH = "forage: You've found enough for now. Try again in an hour.";
    const only = (lines: Set<string>, finds: string) =>
      [...lines].every((l) => l === ENOUGH || new RegExp(`^forage: You (found (${finds})|searched the ground and found nothing)\\.$`).test(l));
    expect(only(kinds, 'a mushroom|a stick'), [...kinds].join(' / ')).toBe(true);
    const q = makeParty(1, makeWorld('flat', 86_400), 3);
    q.place('Red', 0, 0);
    const grass = new Set<string>();
    for (let n = 0; n < 12; n++) for (const l of act(q, 'Red', 'forage', 30.2)) grass.add(l);
    expect(only(grass, 'a seed|berries'), [...grass].join(' / ')).toBe(true);
    expect([...kinds, ...grass].filter((l) => l.startsWith('forage: You found')).length).toBeGreaterThan(2);
  });
});

/** One pick_flowers decision, run until the agent is idle again (its walk first, if any): its lines. */
function picking(p: Party, name: PartyName, args: Record<string, unknown> = {}, maxSeconds = 90): string[] {
  const out = p.decide(name, [call('pick_flowers', args)]);
  for (let s = 0; s < maxSeconds && (p.q(name).current || p.q(name).pending.length); s += 0.1) out.push(...p.tick(0.1)[name]);
  return out;
}
const PICKED = 'pick_flowers: You picked a bunch of flowers.';
const heldKinds = (p: Party, name: PartyName): string[] => p.body(name).inventory.map((id) => p.world.items.get(id)!.kind);

describe('pick_flowers', () => {
  it('the flower cells within 2 m become Air (block edits, so the view follows), a bunch of flowers is held, and the regrowth is told', () => {
    const p = makeParty(1, makeWorld('full'));
    const regrowth = new FlowerRegrowth();
    p.ctx('Red').sys.flowers = regrowth;
    const meadow = p.world.places.find((pl) => pl.name === 'meadow')!;
    let spot = { x: meadow.center.x, y: meadow.center.y };
    for (let dx = -6; dx <= 6 && flowersNear(p.world, spot.x, spot.y, 2).length < 3; dx += 0.5) spot = { x: meadow.center.x + dx, y: meadow.center.y };
    const before = flowersNear(p.world, spot.x, spot.y, 2);
    expect(before.length).toBeGreaterThanOrEqual(3);
    const kinds = new Map(before.map((c) => [c, p.world.grid.data[c]]));
    p.place('Red', spot.x, spot.y);
    p.world.takeDelta();
    p.world.clock.t = 42;
    expect(act(p, 'Red', 'pick_flowers', 5.2)).toEqual([PICKED]);
    const gone = before.filter((c) => p.world.grid.data[c] === B.Air);
    expect(gone).toHaveLength(3);
    expect(p.world.takeDelta().blocks).toEqual(expect.arrayContaining(gone.map((c) => [c, B.Air])));
    const held = p.body('Red').inventory.map((id) => p.world.items.get(id)!);
    expect(held.map((it) => [it.kind, it.owner])).toEqual([['flowers', 'agent-1']]);
    // Picked at the end of the 5 s, each with the flower it was.
    expect(regrowth.serialize().sort((a, b) => a.cell - b.cell)).toEqual(gone.sort((a, b) => a - b).map((cell) => ({ cell, block: kinds.get(cell), t: expect.closeTo(47, 0) })));
  });

  // Task 4.12: that it walks there first is the system prompt's, said once for every hand action ("Hand actions walk to the target
  // first when needed").
  it('takes `at` (a place or x,y) and says that picked flowers grow back', () => {
    const def = makeParty(1).tools.find((t) => t.name === 'pick_flowers')!;
    expect(def.params).toEqual({ at: { type: 'string', description: 'A place or x,y. Default: the nearest flowers you can see.' } });
    expect(def.description).toBe('Gather up to 3 flowers into a bunch in 5 s. Picked flowers grow back after an island day.');
  });

  it('walks to the flowers of a named place', () => {
    const p = makeParty(1, makeWorld('full'));
    const meadow = p.world.places.find((pl) => pl.name === 'meadow')!;
    const well = p.world.places.find((pl) => pl.name === 'well')!;
    // None within 2 m of the well: on seed 1's island of world version 3 (Task TR) a few grow there, so they go.
    for (const c of flowersNear(p.world, well.center.x, well.center.y, 2)) p.world.grid.data[c] = B.Air;
    p.place('Red', well.center.x, well.center.y);
    expect(flowersNear(p.world, well.center.x, well.center.y, 2)).toEqual([]);
    expect(dist2(well.center, meadow.center)).toBeGreaterThan(15);
    const lines = picking(p, 'Red', { at: 'meadow' });
    expect(lines).toEqual(['pick_flowers: You reached the meadow.', PICKED]);
    expect(heldKinds(p, 'Red')).toEqual(['flowers']);
    expect(dist2(p.body('Red').pos, meadow.center)).toBeLessThanOrEqual(meadow.radius);
  });

  it('says plainly when no flowers are in sight, or none are at the place or spot named', () => {
    const flat = makeParty(1);
    expect(flat.call('Red', 'pick_flowers')).toEqual({ ok: false, message: "You can't see any flowers from here." });
    expect(flat.call('Red', 'pick_flowers', { at: '  ' })).toEqual({ ok: false, message: "You can't see any flowers from here." });
    const p = makeParty(1, makeWorld('full'));
    const pier = p.world.places.find((pl) => pl.name === 'pier')!;
    expect(flowersNear(p.world, pier.center.x, pier.center.y, pier.radius)).toEqual([]);
    p.place('Red', pier.center.x, pier.center.y);                    // none in reach here either
    expect(p.call('Red', 'pick_flowers', { at: 'pier' })).toEqual({ ok: false, message: 'There are no flowers at the pier.' });
    expect(flowersNear(p.world, 0, 55, 3)).toEqual([]);
    expect(p.call('Red', 'pick_flowers', { at: '0,55' })).toEqual({ ok: false, message: 'There are no flowers within 3 m of 0,55.' });
  });

  it('on arrival with none in reach it says so and sets off nowhere else', () => {
    const p = makeParty(1, makeWorld('full'));
    const well = p.world.places.find((pl) => pl.name === 'well')!;
    p.place('Red', well.center.x, well.center.y);
    expect(p.call('Red', 'pick_flowers').activity?.kind).toBe('walk');      // flowers in sight, none in reach
    p.ctx('Red').afterWalk = true;                                         // as if a walk had just ended here
    expect(p.call('Red', 'pick_flowers')).toEqual({ ok: false, message: 'There are no flowers within 2 m.' });
    expect(p.call('Red', 'pick_flowers', { at: 'meadow' })).toEqual({ ok: false, message: 'There are no flowers within 2 m.' });
  });

  it('flowers in reach are picked for `at` only when they lie in the place or spot named; a name of nowhere gets its words', () => {
    const p = makeParty(1, makeWorld('full'));
    const meadow = p.world.places.find((pl) => pl.name === 'meadow')!;
    const garden = p.world.places.find((pl) => pl.name === 'garden')!;
    let spot = { x: garden.center.x, y: garden.center.y };            // a spot by the garden with flowers in reach
    for (let dx = -4; dx <= 4 && !flowersNear(p.world, spot.x, spot.y, 2).length; dx += 0.25) spot = { x: garden.center.x + dx, y: garden.center.y + 2 };
    expect(flowersNear(p.world, spot.x, spot.y, 2).length).toBeGreaterThan(0);
    expect(dist2(spot, meadow.center)).toBeGreaterThan(meadow.radius + 2);
    p.place('Red', spot.x, spot.y);
    expect(p.call('Red', 'pick_flowers').activity?.kind).toBe('timed');                      // no `at`: the ones in reach
    expect(p.call('Red', 'pick_flowers', { at: `${spot.x},${spot.y}` }).activity?.kind).toBe('timed');   // the spot it stands on
    const toMeadow = p.call('Red', 'pick_flowers', { at: 'meadow' });
    expect(toMeadow.activity?.kind).toBe('walk');                                             // not the garden's flowers
    expect(toMeadow.message).toMatch(/^You set off for the meadow \(about \d+ m\)\.$/);
    expect(p.call('Red', 'pick_flowers', { at: 'nowhere' }).message).toMatch(/^I don't know "nowhere"\. Known places: /);
  });

  it('when the nearest flower cannot be reached it goes for the next-nearest, and says so plainly when none of 3 can be', () => {
    /** Stone walls 3 m high (past the 2 m climb) round a square 6 m across centred on (x, y), on the flat grass. */
    const pen = (w: World, x: number, y: number) => {
      const [i0, j0] = w.grid.cellOf(x - 3, y - 3, 0);
      const [i1, j1] = w.grid.cellOf(x + 3, y + 3, 0);
      const k0 = w.grid.topSolid(i0, j0) + 1;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        if (i === i0 || i === i1 || j === j0 || j === j1) for (let k = k0; k < k0 + 12; k++) w.grid.set(i, j, k, B.Stone);
      }
    };
    const flower = (w: World, x: number, y: number) => {
      const [i, j] = w.grid.cellOf(x, y, 0);
      w.grid.set(i, j, w.grid.topSolid(i, j) + 1, B.FlowerRed);
    };
    const w = makeWorld('flat');
    pen(w, 4, 0);
    flower(w, 4, 0);                                                    // the nearest, walled in
    flower(w, -7, 0);                                                   // farther, in the open
    const p = makeParty(1, w);
    p.place('Red', 0, 0);
    expect(picking(p, 'Red')).toEqual(['pick_flowers: You reached the flowers.', PICKED]);
    expect(dist2(p.body('Red').pos, { x: -7, y: 0 })).toBeLessThanOrEqual(2);

    const shut = makeWorld('flat');
    pen(shut, 4, 0);
    for (const y of [-1, 0, 1]) flower(shut, 4, y);                    // every flower in sight walled in
    const q = makeParty(1, shut);
    q.place('Red', 0, 0);
    expect(q.call('Red', 'pick_flowers')).toEqual({ ok: false, message: "You can't find a way to the flowers from here." });
  });

  it('a spell of pick_flowers on the mountain, in the forest and by the stream never walks to flowers it then cannot pick', () => {
    for (const name of ['mountain', 'forest', 'stream']) {
      const p = makeParty(1, makeWorld('full'));
      const place = p.world.places.find((pl) => pl.name === name)!;
      p.place('Red', place.center.x + place.radius / 2, place.center.y);
      const results = Array.from({ length: 8 }, () => picking(p, 'Red').at(-1));
      expect(results.filter((l) => !l?.startsWith(PICKED)), name).toEqual([]);
    }
  });
});

describe("Gaia's flowers (the owner's run, Full 770706548, all places on)", () => {
  const cfg: WorldConfig = { ...fullWorld(770706548), places: { market: true, onsen: true, port: true } };
  let gen: GeneratedWorld;
  beforeAll(() => { gen = generateWorld(cfg); }, 60_000);
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const island = (): World =>
    new World(cfg, { ...gen, grid: gen.grid.clone(), objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);

  // She stood at (21.2, 15.2) by the market and asked for flowers 306 times: "There are no flowers within 2 m."
  it('keeps finding flowers: three pick_flowers in a row all work', () => {
    const p = makeParty(1, island());
    p.place('Red', 21.2, 15.2);
    expect(flowersNear(p.world, 21.2, 15.2, 2)).toEqual([]);
    // 186 on her version-1 island; world version 2's house 3, 5 m south-west of her, stands on three of them (Task 3.2);
    // version 3 (Task TR) has grass where the track ran, so the island's flowers are drawn afresh: 182.
    expect(flowersNear(p.world, 21.2, 15.2, 15)).toHaveLength(182);
    for (let n = 0; n < 3; n++) expect(picking(p, 'Red').at(-1)).toBe(PICKED);
    expect(heldKinds(p, 'Red')).toEqual(['flowers', 'flowers', 'flowers']);
  });

  it('naming the flowers YOU SEE lists works too: at "flowers" and "flowers (growing)" both end with a bunch', () => {
    for (const at of ['flowers', 'flowers (growing)', 'the flowers', 'flower']) {
      const p = makeParty(1, island());
      p.place('Red', 21.2, 15.2);
      expect(picking(p, 'Red', { at }).at(-1), at).toBe(PICKED);
      expect(heldKinds(p, 'Red'), at).toEqual(['flowers']);
    }
  });

  it('a long spell of pick_flowers never walks to flowers it then cannot pick', () => {
    const p = makeParty(1, island());
    p.place('Red', 21.2, 15.2);
    const results = Array.from({ length: 20 }, () => picking(p, 'Red').at(-1));
    expect(results.filter((l) => !l?.startsWith(PICKED))).toEqual([]);
  });
});

describe('dive', () => {
  it("at the pier's end a seeded dive finds a shell; in the shallows it's refused", () => {
    expect(DIVE).toEqual({ seconds: 15, minDepth: 1.5, shell: 0.5, pearl: 0.05 });
    const seed = 6;                                                // its first draw, 0.526, gives a shell (0.05 to 0.55)
    const r = new Rng(seed).next();
    expect(r >= DIVE.pearl && r < DIVE.pearl + DIVE.shell, `seed ${seed} draws ${r}`).toBe(true);
    const p = makeParty(1, makeWorld('full'), seed);
    p.place('Red', 0, 59.4);
    expect(act(p, 'Red', 'dive', 15.2)).toEqual(['dive: You dove and found a shell.']);
    const held = p.world.items.get(p.body('Red').inventory[0])!;
    expect(held).toMatchObject({ kind: 'shell', owner: 'agent-1' });
    expect(ofType(p, 'item_spawned')).toEqual([expect.objectContaining({ itemId: held.id, by: 'agent-1' })]);
    p.place('Red', 2, 51.5);
    expect(p.call('Red', 'dive')).toEqual({ ok: false, message: "The water here isn't deep enough to dive." });
    p.place('Red', 20, -12);
    expect(p.call('Red', 'dive')).toEqual({ ok: false, message: "The water here isn't deep enough to dive." });
  });

  it('a pearl is rare, and worth 10 coins at the market', async () => {
    const { MARKET_PRICES } = await import('../economy');
    expect(MARKET_PRICES.sell.pearl).toBe(10);
    let seed = 1;
    while (new Rng(seed).next() >= DIVE.pearl) seed++;
    const p = makeParty(1, makeWorld('full'), seed);
    p.place('Red', 0, 59.4);
    expect(act(p, 'Red', 'dive', 15.2)).toEqual(['dive: You dove and found a pearl!']);
  });
});

describe('climb_tree', () => {
  /** Red beside an oak of the Full island's forest, Blue 25 m east of it and Green 6 m north of it. */
  function atTheOak(): { p: Party; tree: WorldObject } {
    const p = makeParty(3, makeWorld('full'));
    const tree = [...p.world.objects.values()].find((o) => o.kind === 'tree' && o.state.kind === 'oak')!;
    p.place('Red', tree.pos.x + 1.5, tree.pos.y);
    p.place('Blue', tree.pos.x + 25, tree.pos.y);
    p.place('Green', tree.pos.x, tree.pos.y - 6);
    return { p, tree };
  }

  it('up a tree an agent 25 m away is in sight (not at ground level, with 15 m sight), and it says so, as do others', () => {
    expect(TREE_VIEW_BONUS).toBe(15);
    const { p, tree } = atTheOak();
    expect(p.world.clock.sightRange()).toBe(15);
    expect(youSee(p.obs('Red'))).not.toContain('Blue (agent)');
    const lines = act(p, 'Red', 'climb_tree', 13, { target: tree.id });
    expect(lines).toEqual([`climb_tree: You reached the oak tree (${tree.id}).`, `climb_tree: You climbed ${tree.id}. You can see much farther from up here.`]);
    const red = p.body('Red');
    expect(red.upIn).toBe(tree.id);
    expect(red.pos.h).toBeGreaterThan(tree.pos.h + 3);
    expect(red.pos.h).toBeCloseTo(p.world.grid.surfaceH(red.pos.x, red.pos.y), 6);
    expect(dist2(red.pos, tree.pos)).toBeLessThan(2);
    const obs = p.obs('Red');
    expect(youLine(obs)).toContain(`, up in ${tree.id}`);
    expect(obs).toContain(`YOU SEE (within ${15 + TREE_VIEW_BONUS} m):`);
    expect(youSee(obs)).toContain('Blue (agent)');
    expect(youSee(p.obs('Green'))).toMatch(new RegExp(`- Red \\(agent\\) \\d+ m [a-z-]+, up in ${tree.id}`));
  });

  it('no foraging or diving from a treetop (Ruling GO)', () => {
    const { p, tree } = atTheOak();
    act(p, 'Red', 'climb_tree', 13, { target: tree.id });
    expect(p.call('Red', 'forage')).toEqual({ ok: false, message: 'Come down from the tree first.' });
    expect(p.call('Red', 'dive')).toEqual({ ok: false, message: 'Come down from the tree first.' });
  });

  it('nor picking up or taking what lies on the ground under it (sim M1), in the same words', () => {
    const { p, tree } = atTheOak();
    act(p, 'Red', 'climb_tree', 13, { target: tree.id });
    const red = p.body('Red');
    const shell = p.world.addItem('shell', { x: red.pos.x + 0.5, y: red.pos.y, h: p.world.grid.standH(red.pos.x + 0.5, red.pos.y) });
    shell.owner = p.body('Blue').id;
    expect(p.call('Red', 'pick_up', { item: shell.id })).toEqual({ ok: false, message: 'Come down from the tree first.' });
    expect(p.call('Red', 'take', { item: shell.id })).toEqual({ ok: false, message: 'Come down from the tree first.' });
    expect(shell.heldBy).toBeNull();
    expect(p.events.some((e) => e.type === 'crime')).toBe(false);
  });

  it('every sight test sees as far as YOU SEE up a tree: follow, and the EVENTS lines of what others do (Ruling GO)', () => {
    const { p, tree } = atTheOak();
    expect(p.call('Red', 'follow', { agent: 'Blue' })).toEqual({ ok: false, message: "You can't see Blue from here." });
    p.call('Blue', 'gesture', { kind: 'wave' });
    expect(p.obs('Red')).not.toContain('Blue waved.');
    act(p, 'Red', 'climb_tree', 13, { target: tree.id });
    expect(Math.round(dist2(p.body('Red').pos, p.body('Blue').pos))).toBeGreaterThan(20);
    expect(youSee(p.obs('Red'))).toContain('Blue (agent)');
    p.call('Blue', 'gesture', { kind: 'wave' });
    expect(p.obs('Red')).toContain('EVENTS:\n- Blue waved.');
    expect(p.call('Red', 'follow', { agent: 'Blue' })).toMatchObject({ ok: true, message: 'You start following Blue.' });
  });

  it('go_to afterwards climbs down first (2 s), then walks', () => {
    const { p, tree } = atTheOak();
    act(p, 'Red', 'climb_tree', 12, { target: tree.id });
    const red = p.body('Red');
    const top = { ...red.pos };
    const ground = p.world.grid.standH(top.x, top.y);
    // A spot 6 m from the tree that a walk gets to (east of seed 1's first oak on version 2; on version 3, Task TR, another
    // tree stands there).
    const nav = p.ctx('Red').nav;
    const to = [[6, 0], [0, 6], [-6, 0]].map(([dx, dy]) => ({ x: tree.pos.x + dx, y: tree.pos.y + dy }))
      .find((q) => nav.findPath({ x: tree.pos.x + 1.5, y: tree.pos.y }, q)?.reached)!;
    p.decide('Red', [call('go_to', { target: `${to.x},${to.y}` })]);
    p.tick(1);
    expect(red.upIn).toBe(tree.id);
    expect([red.pos.x, red.pos.y]).toEqual([top.x, top.y]);
    expect(red.pos.h).toBeLessThan(top.h);
    expect(red.pos.h).toBeGreaterThan(ground);
    expect(red.anim).toBe('climb');
    p.tick(1.2);
    expect(red.upIn ?? null).toBeNull();
    expect(red.pos.h).toBeLessThan(ground + 0.6);
    const lines = p.tick(10).Red;
    expect(lines.at(-1)).toMatch(/^go_to: You arrived at/);
    expect(dist2(red.pos, to)).toBeLessThan(0.5);
    expect(youLine(p.obs('Red'))).not.toContain('up in');
  });

  it('only trees and palms; nobody chops a tree someone is up in; a zombie under it cannot reach up', () => {
    const { p, tree } = atTheOak();
    const bush = [...p.world.objects.values()].find((o) => o.kind === 'bush')!;
    expect(p.call('Red', 'climb_tree', { target: bush.id })).toEqual({ ok: false, message: "That isn't a tree." });
    expect(p.call('Red', 'climb_tree', { target: 'Blue' })).toEqual({ ok: false, message: "That isn't a tree." });
    act(p, 'Red', 'climb_tree', 12, { target: tree.id });
    expect(p.call('Red', 'climb_tree', { target: tree.id })).toEqual({ ok: false, message: `You're already up in ${tree.id}.` });
    p.place('Green', tree.pos.x - 1, tree.pos.y);
    expect(p.call('Green', 'chop', { target: tree.id })).toEqual({ ok: false, message: 'Red is up in that tree.' });
    expect(p.call('Red', 'chop', { target: tree.id })).toEqual({ ok: false, message: "You're up in that tree." });
    expect(p.world.objects.has(tree.id)).toBe(true);

    // Task 3.5's reach: a zombie hits only within 1.5 m up or down, so one standing right under the climber never does.
    const w = p.world;
    w.cfg.events.zombies = true;
    w.clock.t = w.clock.tAt(1, 21, 0);
    const red = p.body('Red');
    const zombies = new ZombieDirector(new Rng(1));
    zombies.restore({ night: 1, zombies: [{ id: 'zombie#1', pos: { x: red.pos.x + 0.3, y: red.pos.y, h: w.grid.standH(red.pos.x + 0.3, red.pos.y) }, health: 100, targetId: null, lastHitT: -10 }] });
    const hits: string[] = [];
    const nav = p.ctx('Red').nav;
    for (let n = 0; n < 100; n++) {
      zombies.step(w, nav, 0.1, () => {}, (a) => hits.push(a.name));
      w.clock.advance(0.1);
    }
    expect(hits).toEqual([]);
    expect(zombies.list()[0].targetId).toBe('agent-1');
    // Nor can the climber hit the zombie under it: the same height reach, both ways (Ruling GN).
    p.ctx('Red').sys.zombies = zombies;
    expect(p.call('Red', 'attack', { target: 'zombie#1' })).toEqual({ ok: false, message: "You're up in a tree; zombie#1 is out of reach." });
    expect(zombies.list()[0].health).toBe(100);
  });
});

describe('hand to hand with someone up a tree (Ruling GN)', () => {
  /** Red up the oak; Blue on the ground right under it; Green too, at first. Each holds berries; Red and Green are hungry. */
  function upTheOak(): { p: Party; tree: WorldObject } {
    const { p, tree } = (() => {
      const q = makeParty(3, makeWorld('full'));
      const oak = [...q.world.objects.values()].find((o) => o.kind === 'tree' && o.state.kind === 'oak')!;
      q.place('Red', oak.pos.x + 1.5, oak.pos.y);
      return { p: q, tree: oak };
    })();
    act(p, 'Red', 'climb_tree', 13, { target: tree.id });
    const red = p.body('Red');
    expect(red.upIn).toBe(tree.id);
    p.place('Blue', red.pos.x + 0.6, red.pos.y);                  // 0.6 m across, about 4 m below
    p.place('Green', red.pos.x - 0.6, red.pos.y);
    for (const n of ['Red', 'Blue', 'Green'] as const) {
      const a = p.body(n);
      const it = p.world.addItem('berries', { ...a.pos });
      it.heldBy = a.id;
      it.owner = a.id;
      a.inventory.push(it.id);
    }
    p.body('Red').vitals!.hunger = 30;
    p.body('Green').vitals!.hunger = 30;
    return { p, tree };
  }

  it('attack, give and feed from the ground against a climber are refused, and from the tree against one on the ground', () => {
    const { p } = upTheOak();
    const up = { ok: false, message: 'Red is up in a tree, out of reach.' };
    expect(p.call('Blue', 'attack', { target: 'Red' })).toEqual(up);
    expect(p.call('Blue', 'give', { to: 'Red', item: 'berries' })).toEqual(up);
    expect(p.call('Blue', 'feed', { agent: 'Red', item: 'berries' })).toEqual(up);
    expect(p.call('Blue', 'gesture', { kind: 'hug', target: 'Red' })).toEqual(up);
    const down = { ok: false, message: "You're up in a tree; Blue is out of reach." };
    expect(p.call('Red', 'attack', { target: 'Blue' })).toEqual(down);
    expect(p.call('Red', 'give', { to: 'Blue', item: 'berries' })).toEqual(down);
    expect(p.call('Red', 'feed', { agent: 'Blue', item: 'berries' })).toEqual(down);
    p.place('Blue', p.body('Red').pos.x + 10, p.body('Red').pos.y);   // farther off it is no different: no walk is set off
    expect(p.call('Blue', 'attack', { target: 'Red' })).toEqual(up);
    expect(p.body('Red').vitals!.health).toBe(100);
    expect(p.body('Red').vitals!.hunger).toBe(30);
    expect(p.events.filter((e) => e.type === 'attack' || e.type === 'give' || e.type === 'care' || e.type === 'crime')).toEqual([]);
  });

  it('two climbers in the same tree reach each other', () => {
    const { p, tree } = upTheOak();
    act(p, 'Green', 'climb_tree', 13, { target: tree.id });
    expect(p.body('Green').upIn).toBe(tree.id);
    expect(p.call('Green', 'feed', { agent: 'Red', item: 'berries' })).toEqual({ ok: true, message: 'You fed Red berries.' });
    expect(p.call('Red', 'give', { to: 'Green', item: 'berries' }).ok).toBe(true);
    expect(p.call('Green', 'attack', { target: 'Red' })).toEqual({ ok: true, message: 'You hit Red (-15 health).' });
  });

  it('talking, looking and pointing are not hand to hand: say, look_at and point_at still work', () => {
    const { p } = upTheOak();
    expect(p.call('Blue', 'say', { text: 'come down!' })).toEqual({ ok: true, message: 'You said: "come down!" Red and Green heard you.' });
    expect(p.obs('Red')).toContain('Blue says: "come down!"');
    expect(p.call('Red', 'look_at', { target: 'Blue' }).ok).toBe(true);
    expect(p.call('Blue', 'point_at', { target: 'Red' }).ok).toBe(true);
    expect(p.call('Blue', 'gesture', { kind: 'wave', target: 'Red' }).ok).toBe(true);
  });
});

describe('listen', () => {
  it('names who spoke in the last 30 s, with direction and distance and none of the words', () => {
    expect(LISTEN_RANGE).toBe(40);
    const p = makeParty(2, new World(fullWorld(1), flatGenerated(100), 3600));
    p.place('Red', 0, 0);
    p.place('Blue', 25, 0);
    expect(p.decide('Blue', [call('say', { text: 'the plums are under the rock' })])).toEqual(['say: You said: "the plums are under the rock" Nobody is close enough to hear you. Red is too far away to hear.']);
    p.tick(10);
    const heard = p.call('Red', 'listen');
    expect(heard.ok).toBe(true);
    expect(heard.message).toBe('You listen. You hear: voices (Blue) 25 m east.');
    expect(heard.message).not.toMatch(/plum|rock/);
    p.tick(21);
    expect(p.call('Red', 'listen')).toEqual({ ok: true, message: 'You listen. You hear only the wind.' });
  });

  it('hears the sea and running water, nearest first, all in one line; never the well as the sea', () => {
    const p = makeParty(2, makeWorld('full'));
    p.place('Red', 0, 44);
    p.place('Blue', 2, 44);
    p.decide('Blue', [call('say', { text: 'look at the waves' })]);
    expect(p.call('Red', 'listen').message).toMatch(/^You listen\. You hear: voices \(Blue\) 2 m east; waves \d m south\.$/);
    p.place('Red', -2, -2);                                        // 3 m east of the stream below the spring; the sea is over 40 m off
    expect(p.call('Red', 'listen').message).toMatch(/^You listen\. You hear: running water 3 m (west|south-west|north-west)\.$/);
    const well = [...p.world.objects.values()].find((o) => o.kind === 'well')!;
    p.place('Red', well.pos.x + 3, well.pos.y);                    // the well's shaft goes down below the sea's level, but it is no sea
    expect(p.call('Red', 'listen').message).toMatch(/^You listen\. You hear: waves 2\d m (east|north-east|south-east); running water \d+ m [a-z-]+\.$/);
  });
});
