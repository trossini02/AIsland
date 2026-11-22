import { beforeAll, describe, expect, it } from 'vitest';
import { pickHighlights } from '../../run/highlights';
import { computeReport } from '../../run/report';
import { testConfig, testMeta } from '../../run/testEvents';
import { computeBehaviour } from '../../run/trackers';
import { B, isSolid } from '../../shared/blocks';
import { ALL_ILLEGAL, defaultAgent, defaultRunConfig, fullWorld, type WorldConfig } from '../../shared/config';
import type { GeneratedWorld, ItemKind } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import type { Pos, XY } from '../../shared/geometry';
import { ActionQueue } from '../actionQueue';
import { CrimeBook, ownerOfCell } from '../law/crimes';
import { Homes } from '../law/homes';
import { Police } from '../law/police';
import { stepAgent, type Activity } from '../movement';
import { navCellAt, type PathResult } from '../nav';
import { Sightings } from '../sightings';
import { flatGenerated, withAgent } from '../testing';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { FULL } from '../worldgen/layout';
import { ALL_TOOLS, toolsFor } from './index';
import { executeCall, type ToolContext } from './registry';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

// Task 6.3: building (spec §4.4, Stage 6 Review Focus 1 and 3, Rulings AV, BG and FM).

const TRACK = "The running track can't be changed.";
const NO_SUPPORT = 'Blocks need something solid below or beside them.';
/** What a refused height adds (2026-11-22 run: agents gave heights above their feet or a build's own height). */
const ON_TOP = ' Without a height it goes on top there, 1 m up.';
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const policeWorld = (): WorldConfig => ({ ...fullWorld(1), law: { enforcement: 'police', officer: 'agent-2', illegal: { ...ALL_ILLEGAL } } });

let fullGen: GeneratedWorld;
let fullGen2: GeneratedWorld | undefined;
beforeAll(() => { fullGen = generateWorld(policeWorld()); });

/**
 * A fresh copy of the Full island with its police post (seed 1, every place on), generated once for the file.
 * `worldgenVersion` 2: the island as that version built it, with the running track (the newest has none, Task TR).
 */
function full(worldgenVersion?: 2): World {
  const cfg = worldgenVersion ? { ...policeWorld(), worldgenVersion } : policeWorld();
  const g = worldgenVersion ? (fullGen2 ??= generateWorld(cfg)) : fullGen;
  return new World(cfg, { ...g, grid: g.grid.clone(), objects: clone(g.objects), items: clone(g.items), places: clone(g.places), spawns: clone(g.spawns) }, 3600);
}

/** A flat grass square (top at h 1), `sizeM` across. */
const flat = (sizeM = 60): World => new World(fullWorld(1), flatGenerated(sizeM), 3600);

function stand(w: World, a: { pos: { x: number; y: number; h: number } }, x: number, y: number): void {
  a.pos = { x, y, h: w.grid.standH(x, y) };
}

function hold(ctx: ToolContext, kind: ItemKind) {
  const a = ctx.agent;
  const it = ctx.world.addItem(kind, { ...a.pos });
  it.heldBy = a.id;
  it.owner = a.id;
  a.inventory.push(it.id);
  return it;
}

/** An item lying on the ground at (x, y), owned by `owner` (null: nobody). */
function lie(w: World, kind: ItemKind, at: XY, owner: string | null = null) {
  const it = w.addItem(kind, { x: at.x, y: at.y, h: w.grid.standH(at.x, at.y) });
  it.owner = owner as never;
  return it;
}

/** Starts the call as a decision and steps the queue for at most `seconds`; returns what the agent was told. */
function run(ctx: ToolContext, q: ActionQueue, tool: string, args: Record<string, unknown>, seconds = 60): string[] {
  const lines = q.accept(ctx, [{ tool, args }], ALL_TOOLS);
  return [...lines, ...stepUntilIdle(q, ctx, ALL_TOOLS, seconds)];
}
const build = (rig: Rig, args: Record<string, unknown>, seconds?: number) => run(rig.ctx, rig.q, 'build', args, seconds);
const call = (ctx: ToolContext, tool: string, args: Record<string, unknown>) => executeCall(ctx, { tool, args }, ALL_TOOLS);
const of = <T extends RunEvent['type']>(rig: Rig, type: T) => rig.events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);
const cellAtXY = (w: World, x: number, y: number, h: number): number => w.grid.index(...w.grid.cellOf(x, y, h));

describe('build (Task 6.3)', () => {
  it("a plank on grass raises the surface by 0.25 after 3 s: the plank is used up, and the block is the builder's", () => {
    const w = flat();
    const rig = makeRig(w);
    const plank = hold(rig.ctx, 'plank');
    expect(w.grid.surfaceH(1.1, 0.1)).toBe(1);
    rig.q.accept(rig.ctx, [{ tool: 'build', args: { material: 'plank', at: '1.1,0.1' } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 2.5);
    expect(rig.q.current?.kind).toBe('timed');
    expect(w.grid.surfaceH(1.1, 0.1)).toBe(1);
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 2)).toEqual(['build: You placed a planks block at (1.13, 0.13), 1 m up.']);
    expect(w.grid.surfaceH(1.1, 0.1)).toBe(1.25);
    expect(w.items.has(plank.id)).toBe(false);
    expect(rig.ctx.agent.inventory).toEqual([]);
    const cell = cellAtXY(w, 1.1, 0.1, 1.1);
    expect(w.grid.data[cell]).toBe(B.Planks);
    expect(w.cellOwner.get(cell)).toBe('agent-1');
    expect(ownerOfCell(w, cell)).toBe('agent-1');
    expect(of(rig, 'action')).toMatchObject([{ tool: 'build', ok: true, category: 'building' }]);
    expect(w.takeDelta().blocks).toEqual([[cell, B.Planks]]);                  // what the live view and the log get (the block-delta path)
  });

  it('each material makes its block: planks, stone brick from a stone block or a block, a log, dirt and sand', () => {
    const w = flat();
    const rig = makeRig(w);
    const made: [string, number][] = [['plank', B.Planks], ['stone block', B.StoneBrick], ['logs', B.Log], ['dirt', B.Dirt], ['sand', B.Sand], ['block', B.StoneBrick]];
    made.forEach(([material, b], n) => {
      const x = -1.375 + n * 0.5;
      hold(rig.ctx, ({ 'stone block': 'stone_block', logs: 'log' } as Record<string, ItemKind>)[material] ?? (material as ItemKind));
      expect(build(rig, { material, at: `${x},1.125` }).at(-1), material).toMatch(/^build: You placed a [a-z ]+ block at \([-\d.]+, 1\.13\), 1 m up\.$/);
      expect(w.grid.data[cellAtXY(w, x, 1.125, 1.1)], material).toBe(b);
    });
    expect(call(rig.ctx, 'build', { material: 'gold', at: '1,1' }))
      .toEqual({ ok: false, message: 'You can\'t build with "gold". Say what to build with: plank, stone block, log, dirt, sand, block.' });
  });

  it("takes the material from the hands first, then from within 2 m; another agent's lying there is not used (Ruling FK)", () => {
    const w = flat();
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    const held = hold(rig.ctx, 'plank');
    const near = lie(w, 'plank', { x: red.pos.x - 0.5, y: red.pos.y });
    build(rig, { material: 'plank', at: '1.1,0.1' });
    expect([w.items.has(held.id), w.items.has(near.id)]).toEqual([false, true]);
    build(rig, { material: 'planks', at: '1.6,0.1' });
    expect(w.items.has(near.id)).toBe(false);
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.6,0.1' })).toEqual({ ok: false, message: 'You have no plank.' });
    const blue = withAgent(w, 'Blue');
    const theirs = lie(w, 'plank', { x: red.pos.x - 0.5, y: red.pos.y }, blue.id);
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.6,0.1' })).toEqual({ ok: false, message: "You have no plank (the plank nearby is Blue's)." });
    lie(w, 'plank', { x: red.pos.x + 4, y: red.pos.y });                         // more than 2 m away
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.6,0.1' }).ok).toBe(false);
    expect(w.items.has(theirs.id)).toBe(true);
  });

  it('in mid-air at height 5 with nothing below or beside it is refused; beside a solid block it goes at that height', () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig.ctx, 'plank');
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.1,0.1', height: 5 })).toEqual({ ok: false, message: NO_SUPPORT + ON_TOP });
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.1,0.1,5' })).toEqual({ ok: false, message: NO_SUPPORT + ON_TOP });
    const [i, j, k] = w.grid.cellOf(1.1, 0.1, 2.5);
    w.grid.set(i + 1, j, k, B.Stone);                                           // a stone east of it, 2.5 m up
    expect(build(rig, { material: 'plank', at: '1.1,0.1', height: 2.5 }).at(-1)).toBe('build: You placed a planks block at (1.13, 0.13), 2.5 m up.');
    expect(w.grid.get(i, j, k)).toBe(B.Planks);
    expect(w.grid.get(i, j, k - 1)).toBe(B.Air);
  });

  it('a spot too high above where the builder would stand is refused before any walk (Ruling FQ), and near too', () => {
    const w = flat();
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    hold(rig.ctx, 'plank');
    const TOO_HIGH = { ok: false, message: 'That spot is too high to reach; build steps up to it.' };
    const [i, j, k] = w.grid.cellOf(8.1, 0.1, 5);
    w.grid.set(i + 1, j, k, B.Stone);                                           // a support beside it, 5 m up
    const start = { ...red.pos };
    expect(call(rig.ctx, 'build', { material: 'plank', at: '8.1,0.1', height: 5 })).toEqual(TOO_HIGH);
    expect(red.pos).toEqual(start);
    expect(rig.q.current).toBeNull();
    expect(build(rig, { material: 'plank', at: '8.1,0.1', height: 5 })).toEqual([`build: ${TOO_HIGH.message}`]);
    expect(red.pos).toEqual(start);                                             // it never set off
    const [ni, nj, nk] = w.grid.cellOf(1.1, 0.1, 3.5);
    w.grid.set(ni + 1, nj, nk, B.Stone);
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.1,0.1', height: 3.5 })).toEqual(TOO_HIGH);   // 2.625 m above its feet
  });

  it('on the running track (world version 2) it is refused, and nothing goes above 20 m or into a full cell', () => {
    const w = full(2);
    const rig = makeRig(w);
    hold(rig.ctx, 'plank');
    const track = w.places.find((p) => p.name === 'running track')!.center;
    expect(call(rig.ctx, 'build', { material: 'plank', at: `${track.x},${track.y}` })).toEqual({ ok: false, message: TRACK });
    expect(call(rig.ctx, 'build', { material: 'plank', at: `${track.x},${track.y}`, height: w.grid.standH(track.x, track.y) + 1 }))
      .toEqual({ ok: false, message: TRACK });
    // Version 3 has no track (Task TR): where the loop ran east of the meadow is grass, and a block goes there.
    const now = makeRig(full());
    hold(now.ctx, 'plank');
    const east = { x: FULL.track.c.x + FULL.track.r, y: FULL.track.c.y };
    expect(call(now.ctx, 'build', { material: 'plank', at: `${east.x},${east.y}` }).ok).toBe(true);
    const f = makeRig(flat());
    hold(f.ctx, 'plank');
    expect(call(f.ctx, 'build', { material: 'plank', at: '1.1,0.1', height: 20 })).toEqual({ ok: false, message: 'Nothing can be built above 20 m.' });
    expect(call(f.ctx, 'build', { material: 'plank', at: '1.1,0.1', height: 0.5 })).toEqual({ ok: false, message: "There's already a block there." + ON_TOP });
  });

  it('a cell someone stands in, or something lies in, is refused, when asked and when the time is up', () => {
    const w = flat();
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    hold(rig.ctx, 'plank');
    const blue = withAgent(w, 'Blue');
    blue.pos = { x: 1.15, y: 0.1, h: 1 };
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.1,0.1' })).toEqual({ ok: false, message: 'Blue is standing there.' });
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.1,0.1', height: 2.5 })).toEqual({ ok: false, message: NO_SUPPORT + ON_TOP });
    w.grid.set(...w.grid.cellOf(1.35, 0.1, 2.5), B.Stone);
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.1,0.1', height: 2.5 })).toEqual({ ok: false, message: 'Blue is standing there.' });   // at head height
    expect(call(rig.ctx, 'build', { material: 'plank', at: `${red.pos.x},${red.pos.y}` })).toEqual({ ok: false, message: 'You are standing there.' });
    const ball = w.addItem('ball', { x: 1.6, y: 0.1, h: 1 });
    expect(call(rig.ctx, 'build', { material: 'plank', at: '1.6,0.1' })).toEqual({ ok: false, message: `The ball (${ball.id}) is lying there.` });
    blue.pos = { x: 3, y: 3, h: 1 };
    rig.q.accept(rig.ctx, [{ tool: 'build', args: { material: 'plank', at: '1.1,0.1' } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 2);
    blue.pos = { x: 1.15, y: 0.1, h: 1 };                                       // steps in while Red works
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5)).toEqual(['build: Blue is standing there.']);
    expect(w.grid.surfaceH(1.1, 0.1)).toBe(1);
    expect(red.inventory).toHaveLength(1);
  });

  it("walks within 3 m of a far spot first, then builds, logged once as one build: one built in the trackers, a building span and a first-build highlight", () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig.ctx, 'dirt');
    const lines = build(rig, { material: 'dirt', at: '8.1,0.1' });
    expect(lines[0]).toMatch(/^build: You reached the spot 8\.125,0\.125\.$/);
    expect(lines[1]).toBe('build: You placed a dirt block at (8.13, 0.13), 1 m up.');
    expect(Math.hypot(rig.ctx.agent.pos.x - 8.125, rig.ctx.agent.pos.y - 0.125)).toBeLessThanOrEqual(3);
    expect(of(rig, 'action').map((e) => [e.tool, e.ok])).toEqual([['build', true]]);
    const report = computeReport(testMeta(), testConfig(), rig.events);
    expect(report.behaviour[0].counts.built).toBe(1);
    expect(report.agents[0].activity.map((s) => s.category)).toEqual(['building']);
    expect(report.highlights.filter((h) => h.kind === 'first').map((h) => [h.title, h.detail]))
      .toEqual([["Red's first build", 'Red placed a dirt block at (8.13, 0.13), 1 m up.']]);
  });

  it("refuses a cell in another agent's home (\"That's Blue's home.\") but not in its own (Ruling FM)", () => {
    const w = flat(110);
    const rig = makeRig(w);
    const blue = withAgent(w, 'Blue');
    for (const slot of [1, 2]) w.addObject('home', `home ${slot}`, { x: -2 + 9.5 * (slot - 1) + 3.5, y: 49.5, h: 1 }, 3.5, { slot });
    const homes = new Homes(new Sightings());
    homes.assign(w, [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')]);
    rig.ctx.sys.homes = homes;
    stand(w, rig.ctx.agent, 6.25, 49.5);                                        // between home 1 (Red's) and home 2 (Blue's)
    hold(rig.ctx, 'plank');
    expect(call(rig.ctx, 'build', { material: 'plank', at: '8.1,49.6' })).toEqual({ ok: false, message: `That's ${blue.name}'s home.` });
    // Task 3.4: its wall line too (where its doorway and windows are), though that is not its inside.
    expect(call(rig.ctx, 'build', { material: 'plank', at: '7.6,49.6' })).toEqual({ ok: false, message: `That's ${blue.name}'s home.` });
    expect(build(rig, { material: 'plank', at: '4.6,49.6' }).at(-1)).toMatch(/^build: You placed a planks block at /);
  });

  it('refuses a cell a world object needs, as dig does (Ruling EX): the market counter, a garden plot and the cell on it', () => {
    const w = full();
    const rig = makeRig(w);
    hold(rig.ctx, 'plank');
    const counter = [...w.objects.values()].find((o) => o.kind === 'market_counter')!;
    expect(call(rig.ctx, 'build', { material: 'plank', at: `${counter.pos.x},${counter.pos.y}` }))
      .toEqual({ ok: false, message: `That's part of the market counter (${counter.id}). Leave it be.` });
    const plot = [...w.objects.values()].find((o) => o.kind === 'garden_plot')!;
    expect(call(rig.ctx, 'build', { material: 'plank', at: `${plot.pos.x},${plot.pos.y}` }))
      .toEqual({ ok: false, message: `That's part of the garden plot (${plot.id}). Leave it be.` });
    expect(rig.events).toEqual([]);
  });

  it('a 4 × 9 dirt wall across the way makes go_to go round it; digging out one column opens a shorter way (Ruling BG, Review Focus 3)', () => {
    const w = flat();
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    // A stone barrier 3 m high along x 0..0.25, from y -6 to 7.5, with a 1.5 m gap at y 0..1.5.
    const [bi] = w.grid.cellOf(0.1, 0, 0);
    for (let y = -6; y < 7.5; y += 0.25) {
      if (y >= 0 && y < 1.5) continue;
      const [, j] = w.grid.cellOf(0.1, y + 0.1, 0);
      for (let k = 16; k < 28; k++) w.grid.set(bi, j, k, B.Stone);
    }
    rig.ctx.nav.rebuild();
    const from = { x: -3, y: 0.75 };
    const way = (): PathResult => {
      stand(w, red, from.x, from.y);
      const r = call(rig.ctx, 'go_to', { target: '3,0.75' });
      expect(r.ok).toBe(true);
      return (r.activity as { path: PathResult }).path;
    };
    expect(way().lengthM).toBeLessThan(7);                                    // straight through the gap

    // The wall: 4 columns (y 0.25..1.25) of 9 dirt blocks each (2.25 m: too high to climb), from a pile at Red's feet.
    stand(w, red, -0.6, 0.75);
    for (let n = 0; n < 36; n++) lie(w, 'dirt', { x: -0.6, y: 0.75 });
    const wall = [0.375, 0.625, 0.875, 1.125];
    for (const y of wall) for (let n = 0; n < 9; n++) expect(build(rig, { material: 'dirt', at: `0.125,${y}` }).at(-1)).toMatch(/^build: You placed a dirt block /);
    for (const y of wall) expect(w.grid.standH(0.125, y)).toBe(3.25);

    const around = way();
    expect(around.reached).toBe(true);
    expect(around.lengthM).toBeGreaterThan(12);
    const inWall = (p: XY) => p.x >= 0 && p.x < 0.25 && p.y >= 0.25 && p.y < 1.25;
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: '3,0.75' } }], ALL_TOOLS);
    for (let s = 0; s < 60 && rig.q.current; s += 0.1) {
      rig.q.step(rig.ctx, 0.1, ALL_TOOLS);
      w.clock.advance(0.1);
      expect(inWall(red.pos), `${red.pos.x},${red.pos.y}`).toBe(false);
    }
    expect(Math.hypot(red.pos.x - 3, red.pos.y - 0.75)).toBeLessThan(0.1);

    // Digging out the column at y 0.375 (alone in its 0.5 m walk-map cell) opens the way again.
    stand(w, red, -0.6, 0.375);
    for (let n = 0; n < 9; n++) expect(run(rig.ctx, rig.q, 'dig', { at: '0.125,0.375' }).at(-1)).toMatch(/^dig: You dug up your own dirt block /);
    expect(w.grid.standH(0.125, 0.375)).toBe(1);
    expect(way().lengthM).toBeLessThan(7);
  }, 30_000);

  it('a 6-block tower sets the tallest-build record: nothing for the first block, then each block more, up to 1.5 m', () => {
    const w = flat();
    const rig = makeRig(w);
    for (let n = 0; n < 6; n++) lie(w, 'plank', { x: rig.ctx.agent.pos.x - 0.5, y: rig.ctx.agent.pos.y });
    build(rig, { material: 'plank', at: '1.1,0.1' });
    expect(of(rig, 'record')).toEqual([]);
    for (let n = 1; n < 6; n++) build(rig, { material: 'plank', at: '1.1,0.1' });
    expect(w.grid.standH(1.1, 0.1)).toBe(2.5);
    expect(of(rig, 'record').map((e) => e.value)).toEqual([0.5, 0.75, 1, 1.25, 1.5]);
    expect(of(rig, 'record').at(-1)).toMatchObject({ type: 'record', agentId: 'agent-1', what: 'tallest build', value: 1.5, unit: 'm' });
    hold(rig.ctx, 'plank');
    build(rig, { material: 'plank', at: '2.1,0.1' });                         // a lower build elsewhere is no record
    expect(of(rig, 'record')).toHaveLength(5);
    // Ruling FO: the tower, built within one island hour (150 s on the 60-minute day), is one record in the trackers;
    // every new best is still an event, and the highlights keep the best of each island hour (Ruling FS).
    const records = () => computeBehaviour(rig.events, testConfig())[0].counts.records;
    expect(records()).toBe(1);
    w.clock.t = 160;                                                           // the next island hour
    hold(rig.ctx, 'plank');
    build(rig, { material: 'plank', at: '1.1,0.1' });
    expect(of(rig, 'record').map((e) => e.value)).toEqual([0.5, 0.75, 1, 1.25, 1.5, 1.75]);
    expect(records()).toBe(2);
    expect(pickHighlights(rig.events, testConfig()).filter((h) => h.kind === 'record').map((h) => h.detail)).toEqual(['1.5 m', '1.75 m']);
  });

  it("chopping, mining, digging or smashing a block someone else built is vandalism against them; one's own is not (Ruling AV)", () => {
    const w = flat();
    const rig = makeRig(w);
    const blue = withAgent(w, 'Blue');
    const blueCtx: ToolContext = { ...rig.ctx, agent: blue };
    const bq = new ActionQueue();
    const spots = { plank: '1.125,0.125', stone_block: '1.125,0.625', dirt: '1.125,-0.375', sand: '1.125,1.125' } as const;
    for (const [kind, at] of Object.entries(spots)) {
      hold(rig.ctx, kind as ItemKind);
      expect(build(rig, { material: kind, at }).at(-1)).toMatch(/^build: You placed /);
    }
    stand(w, blue, 2, 0.5);
    hold(blueCtx, 'axe');
    hold(blueCtx, 'pickaxe');
    expect(run(blueCtx, bq, 'chop', { target: spots.plank }).at(-1)).toMatch(/^chop: You chopped Red's planks block at 1\.13,0\.13,1\.13\. You got a plank \(plank#\d+\)\.$/);
    expect(run(blueCtx, bq, 'mine', { at: spots.stone_block }).at(-1)).toMatch(/^mine: You mined Red's stone brick block at 1\.13,0\.63,1\.13\. You got a stone block /);
    expect(call(blueCtx, 'smash', { target: `${spots.sand},1.1` })).toMatchObject({ ok: true, message: expect.stringMatching(/^You smashed Red's sand block at /) });
    expect(of(rig, 'crime').map((c) => [c.kind, c.offender, c.victim])).toEqual([
      ['vandalism', 'agent-2', 'agent-1'], ['vandalism', 'agent-2', 'agent-1'], ['vandalism', 'agent-2', 'agent-1'],
    ]);
    expect(run(rig.ctx, rig.q, 'dig', { at: spots.dirt }).at(-1)).toMatch(/^dig: You dug up your own dirt block at 1\.13,-0\.38,1\.13\. You got dirt /);
    expect(of(rig, 'crime')).toHaveLength(3);
    expect(w.cellOwner.size).toBe(0);                                          // a block taken away is nobody's
  });

  it("a log someone built where a tree's trunk was is that block alone: chopping it doesn't fell the tree", () => {
    const w = full();
    const rig = makeRig(w);
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && !w.isWater(o.pos.x + 1, o.pos.y))!;
    const trunk = Math.min(...(tree.state.cells as number[]).filter((c) => w.grid.data[c] === B.Log));
    w.setBlock(...w.grid.fromIndex(trunk), B.Log, 'agent-1');                 // as if Red had built it there
    const at = w.grid.centerOf(...w.grid.fromIndex(trunk));
    stand(w, rig.ctx.agent, tree.pos.x + 1, tree.pos.y);
    hold(rig.ctx, 'axe');
    expect(run(rig.ctx, rig.q, 'chop', { target: `${at.x},${at.y},${at.h}` }).at(-1)).toMatch(/^chop: You chopped your own log block at .* You got a log \(log#\d+\)\.$/);
    expect(w.objects.has(tree.id)).toBe(true);
  });

  it('a crafted plank that does not fit lies at the feet with the bag words (Task 3.6)', () => {
    const w = flat();
    const rig = makeRig(w);
    for (const kind of ['axe', 'pickaxe', 'ball', 'shell'] as ItemKind[]) hold(rig.ctx, kind);
    for (let n = 0; n < 2; n++) hold(rig.ctx, 'log');                          // one log is left after the craft: the bag stays full
    const lines = run(rig.ctx, rig.q, 'craft', { recipe: 'plank' });
    expect(lines.at(-1)).toBe('craft: You made 4 planks. Your bag is full, so they lie at your feet.');
    const planks = [...w.items.values()].filter((it) => it.kind === 'plank');
    expect(planks.map((p) => p.heldBy)).toEqual([null, null, null, null]);
    // A block chopped with the bag full: its plank lies at the feet in the same words.
    const at = { x: rig.ctx.agent.pos.x + 1, y: rig.ctx.agent.pos.y };
    const [i, j] = w.grid.cellOf(at.x, at.y, 0);
    const k = w.grid.cellOf(at.x, at.y, w.grid.surfaceH(at.x, at.y) + 0.1)[2];
    w.setBlock(i, j, k, B.Planks, 'agent-1');
    const c = w.grid.centerOf(i, j, k);
    expect(run(rig.ctx, rig.q, 'chop', { target: `${c.x},${c.y},${c.h}` }).at(-1))
      .toMatch(/^chop: You chopped your own planks block at .* You got a plank \(plank#5\)\. Your bag is full, so a plank \(plank#5\) lies at your feet\.$/);
  });

  it("a jailed agent's building can't free it: the cell is the jail's, and its walks stay inside (Task 4.6)", () => {
    const w = full();
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    const blue = withAgent(w, 'Blue');
    const sightings = new Sightings();
    const police = new Police('agent-2', sightings);
    rig.ctx.sys.police = police;
    rig.ctx.sys.jailed = (id) => police.isJailed(id);
    expect(police.arrest(w, blue, red, new CrimeBook(sightings, ALL_ILLEGAL), rig.ctx.emit).ok).toBe(true);
    const cell = [...w.objects.values()].find((o) => o.kind === 'jail_cell')!;
    hold(rig.ctx, 'dirt');
    expect(call(rig.ctx, 'build', { material: 'dirt', at: `${red.pos.x + 0.5},${red.pos.y}` }))
      .toEqual({ ok: false, message: `That's part of the jail cell (${cell.id}). Leave it be.` });
    const out = call(rig.ctx, 'go_to', { target: `${red.pos.x + 8},${red.pos.y}` });
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/^You're in jail until /);
  });
});

describe('a walk under way meets blocks put after its way was planned (Ruling FP)', () => {
  /** `n` blocks from the floor up at (x, y), as someone's build puts them: owned, and the walk map rebuilt round them. */
  function pillar(rig: Rig, x: number, y: number, n: number): void {
    const w = rig.ctx.world;
    const [i, j] = w.grid.cellOf(x, y, 0);
    const k0 = w.grid.topSolid(i, j) + 1;
    for (let k = k0; k < k0 + n; k++) w.setBlock(i, j, k, B.Dirt, 'agent-2');
    const c = w.grid.centerOf(i, j, 0);
    rig.ctx.nav.rebuildAround(c.x, c.y);
  }
  /** True when a solid cell is in the body standing at p, from just above its feet to its head. */
  function inSolid(w: World, p: Pos): boolean {
    const [i, j, k0] = w.grid.cellOf(p.x, p.y, p.h + 0.01);
    const k1 = w.grid.cellOf(p.x, p.y, p.h + 1.7)[2];
    for (let k = k0; k <= k1; k++) if (isSolid(w.grid.get(i, j, k))) return true;
    return false;
  }
  /** Red, on its way from (-4, 0.5) to (4, 0.5) for 1 s. */
  function underWay() {
    const w = flat();
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    stand(w, red, -4, 0.5);
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: '4,0.5' } }], ALL_TOOLS);
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 1)).toEqual([]);
    expect(rig.q.current?.kind).toBe('walk');
    return { w, rig, red };
  }
  /** Steps Red's walk to its end (at most 60 s), checking at every step that its body is in no solid cell. */
  function walkOn(w: World, rig: Rig): string[] {
    const lines: string[] = [];
    for (let s = 0; s < 60 && rig.q.current; s += 0.1) {
      lines.push(...rig.q.step(rig.ctx, 0.1, ALL_TOOLS));
      w.clock.advance(0.1);
      const p = rig.ctx.agent.pos;
      expect(inSolid(w, p), `inside a block at ${p.x.toFixed(2)},${p.y.toFixed(2)},${p.h.toFixed(2)}`).toBe(false);
    }
    return lines;
  }

  // The wall in the first voxel column of its 0.5 m walk-map cell (x 0..0.25), and in the second (x 0.25..0.5), where the
  // walker is stopped on the free column of the wall's own cell.
  for (const x of [0.125, 0.375]) {
    it(`a wall built across its way at x ${x} makes the walker go round it from where it stands: never inside a block, it ends on the far side`, () => {
      const { w, rig, red } = underWay();
      expect(red.pos.x).toBeLessThan(-2);
      for (let y = -2; y <= 3 + 1e-9; y += 0.25) pillar(rig, x, y, 9);        // 2.25 m high: too high to climb
      expect(walkOn(w, rig)).toEqual(['go_to: You arrived at the spot.']);
      expect(Math.hypot(red.pos.x - 4, red.pos.y - 0.5)).toBeLessThan(0.1);
    });
  }

  it('a single tall pillar put on its line, in the second column of a walk-map cell, is walked round too', () => {
    const { w, rig, red } = underWay();
    pillar(rig, 0.375, 0.625, 9);                                               // on the line y 0.5, x 0.25..0.5
    expect(walkOn(w, rig)).toEqual(['go_to: You arrived at the spot.']);
    expect(Math.hypot(red.pos.x - 4, red.pos.y - 0.5)).toBeLessThan(0.1);
  });

  it('an agent that builds a tall pillar beside itself in its own walk-map cell can still walk away from it, either way', () => {
    for (const to of ['-4,0.6', '4,0.6']) {
      const w = flat();
      const rig = makeRig(w);
      const red = rig.ctx.agent;
      stand(w, red, 0.1, 0.6);
      for (let n = 0; n < 9; n++) lie(w, 'dirt', { x: 0.1, y: 0.6 });
      for (let n = 0; n < 9; n++) expect(build(rig, { material: 'dirt', at: '0.375,0.625' }).at(-1)).toMatch(/^build: You placed a dirt block /);
      expect(w.grid.standH(0.375, 0.625)).toBe(3.25);
      rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: to } }], ALL_TOOLS);
      expect(walkOn(w, rig), to).toEqual(['go_to: You arrived at the spot.']);
      const [x, y] = to.split(',').map(Number);
      expect(Math.hypot(red.pos.x - x, red.pos.y - y)).toBeLessThan(0.1);
    }
  });

  it('after a re-plan the walk still heeds the blocks it met while it is in that walk-map cell, which the map can\'t see inside', () => {
    const w = flat();
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    stand(w, red, 0.1, 0.6);
    const before = w.blockChanges;
    pillar(rig, 0.375, 0.625, 9);
    const through = (guard?: { cell: number; since: number }): Activity => ({
      kind: 'walk', idx: 1, run: false, goal: 'the spot', then: null, plannedAt: w.blockChanges, guard,
      path: { points: [{ ...red.pos }, { x: 1, y: 0.6, h: 1 }], modes: ['walk'], reached: true, lengthM: 0.9 },   // right through the pillar
    });
    expect(stepAgent(w, red, through({ cell: navCellAt(w, red.pos.x, red.pos.y), since: before }), 0.2).blocked).toBe(true);
    expect(red.pos.x).toBe(0.1);
    expect(stepAgent(w, red, through(), 0.2).blocked).toBeUndefined();         // without it, a block the way knew of is the map's
  });

  it('a walker walled in on every side stops where it stands: "Your way is blocked."', () => {
    const { w, rig, red } = underWay();
    const at = { x: red.pos.x, y: red.pos.y };
    for (let dx = -1; dx <= 1 + 1e-9; dx += 0.25) {
      for (let dy = -1; dy <= 1 + 1e-9; dy += 0.25) if (Math.max(Math.abs(dx), Math.abs(dy)) > 0.99) pillar(rig, at.x + dx, at.y + dy, 9);
    }
    expect(walkOn(w, rig)).toEqual(['go_to: Your way is blocked.']);
    expect(of(rig, 'action').at(-1)).toMatchObject({ tool: 'go_to', ok: false, message: 'Your way is blocked.' });
    expect(Math.max(Math.abs(red.pos.x - at.x), Math.abs(red.pos.y - at.y))).toBeLessThan(1);
    expect(rig.q.current).toBeNull();
  });
});

describe('who gets build', () => {
  const names = (cfg: WorldConfig, agents: 1 | 2) =>
    toolsFor({ ...defaultRunConfig(cfg), agents: ([0, 1] as const).slice(0, agents).map((n) => defaultAgent(n, 'fake', 'm')) }).map((t) => t.name);

  it('comes with building on, for a lone agent too, and not without it', () => {
    for (const agents of [1, 2] as const) expect(names(fullWorld(1), agents)).toContain('build');
    expect(names({ ...fullWorld(1), abilities: { talk: true, buildCraft: false } }, 2)).not.toContain('build');
  });

  it('is a Stage 6 building activity with a neutral description (Ruling DO)', () => {
    const t = ALL_TOOLS.find((d) => d.name === 'build')!;
    expect([t.stage, t.kind, t.category]).toEqual([6, 'activity', 'building']);
    expect(Object.keys(t.params)).toEqual(['material', 'at', 'height']);
    expect(t.description).not.toMatch(/crime|illegal|forbidden|steal|theft/i);
  });
});

describe('a build named as YOU SEE shows it (2026-11-22 run)', () => {
  it('build, place_block, examine and look_at take "your build"', () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig.ctx, 'plank');
    build(rig, { material: 'plank', at: '1.1,0.1' });
    hold(rig.ctx, 'plank');
    expect(build(rig, { material: 'plank', at: 'your build' }).at(-1)).toBe('build: You placed a planks block at (1.13, 0.13), 1.25 m up.');
    hold(rig.ctx, 'plank');
    expect(run(rig.ctx, rig.q, 'place_block', { item: 'plank', at: 'my build' }).at(-1)).toBe('place_block: You placed a planks block at (1.13, 0.13), 1.5 m up.');
    expect(call(rig.ctx, 'examine', { target: 'your build (3 blocks)' })).toMatchObject({ ok: true });
    expect(call(rig.ctx, 'look_at', { target: 'your build' })).toMatchObject({ ok: true });
  });
});

describe('the height a refused build hints at (2026-11-22 run, on the mountain)', () => {
  it('is where the block goes without a height, on a slope too', () => {
    const w = full();
    const rig = makeRig(w);
    stand(w, rig.ctx.agent, -1.8, -10.3);                                     // on the mountain's slope, 6 m up
    hold(rig.ctx, 'plank');
    const refused = call(rig.ctx, 'build', { material: 'plank', at: '-1.3,-10.8', height: 2.5 });
    const hinted = /Without a height it goes on top there, ([\d.]+) m up\.$/.exec(refused.message)?.[1];
    expect(refused.ok, refused.message).toBe(false);
    expect(hinted, refused.message).toBeDefined();
    expect(build(rig, { material: 'plank', at: '-1.3,-10.8' }).at(-1)).toBe(`build: You placed a planks block at (-1.38, -10.88), ${hinted} m up.`);
  });
});
