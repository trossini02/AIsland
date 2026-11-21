import { beforeAll, describe, expect, it } from 'vitest';
import { B, isOverhead, isSolid } from '../../shared/blocks';
import { bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type WorldConfig } from '../../shared/config';
import type { AgentBody, GeneratedWorld, ItemKind } from '../../shared/entities';
import { ITEM_DEFS, itemPhrase } from '../../shared/items';
import type { RunEvent } from '../../shared/events';
import type { XY } from '../../shared/geometry';
import { Fire } from '../law/fire';
import { Rng } from '../rng';
import { flatGenerated, withAgent } from '../testing';
import { World, type Settled } from '../world';
import { generateWorld } from '../worldgen';
import { FULL } from '../worldgen/layout';
import { ALL_TOOLS, toolsFor } from './index';
import { STANDING_ON_IT, TOO_DEEP } from './pits';
import { executeCall } from './registry';
import { makeRig, stepUntilIdle, type Rig } from './testkit';
import { cellAt, centreOf } from './vandal';

// Task 6.1: chop, mine and dig (spec §4.4, Stage 6 Review Focus 2, Rulings AR, AV, EW and EX).

const TRACK = "The running track can't be changed.";
const NO_PICKAXE_CRAFT = 'You need a pickaxe to break rock: a wooden one (2 planks and 2 sticks) or a stone one (2 sticks and 2 stones).';
const JAILED_DIG = "You can't dig or mine while you're in jail.";
const TREE_BLOCKS: number[] = [B.Log, B.Cloth, B.Leaves, B.Bush, B.PalmLeaves];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

let fullGen: GeneratedWorld;
let fullGen2: GeneratedWorld | undefined;
beforeAll(() => { fullGen = generateWorld(fullWorld(1)); });

/**
 * A fresh copy of the Full island (seed 1, every place on), generated once for the file. `worldgenVersion` 2: the island as
 * that version built it, with the running track and its bridge (the newest has none, Task TR), made when first asked for.
 */
function full(worldgenVersion?: 2): World {
  const cfg = worldgenVersion ? { ...fullWorld(1), worldgenVersion } : fullWorld(1);
  const g = worldgenVersion ? (fullGen2 ??= generateWorld(cfg)) : fullGen;
  return new World(cfg, { ...g, grid: g.grid.clone(), objects: clone(g.objects), items: clone(g.items), places: clone(g.places), spawns: clone(g.spawns) }, 3600);
}

/** A flat grass square (top at h 1), with `structures` as the island's public cells. */
function flat(cfg: WorldConfig = fullWorld(1), structures: number[] = []): World {
  return new World(cfg, { ...flatGenerated(), structures: new Set(structures) }, 3600);
}

/** The highest solid cell at (x, y) that isn't overhead (the floor, under any canopy). */
function topCell(w: World, x: number, y: number): number {
  const [i, j] = w.grid.cellOf(x, y, 0);
  for (let k = w.grid.dims.nh - 1; k >= 0; k--) {
    const b = w.grid.get(i, j, k);
    if (isSolid(b) && !isOverhead(b)) return w.grid.index(i, j, k);
  }
  return -1;
}

/** Puts the agent on the floor at (x, y). */
function stand(w: World, a: { pos: { x: number; y: number; h: number } }, x: number, y: number): void {
  a.pos = { x, y, h: w.grid.standH(x, y) };
}

function hold(rig: Rig, kind: ItemKind, who = rig.ctx.agent) {
  const it = rig.ctx.world.addItem(kind, { ...who.pos });
  it.heldBy = who.id;
  it.owner = who.id;
  who.inventory.push(it.id);
  return it;
}

/** Starts the call as a decision and steps the queue for at most `seconds`; returns what the agent was told. */
function run(rig: Rig, tool: string, args: Record<string, unknown>, seconds = 120): string[] {
  const lines = rig.q.accept(rig.ctx, [{ tool, args }], ALL_TOOLS);
  return [...lines, ...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, seconds)];
}

const call = (rig: Rig, tool: string, args: Record<string, unknown>) => executeCall(rig.ctx, { tool, args }, ALL_TOOLS);
const crimes = (rig: Rig) => rig.events.filter((e): e is Extract<RunEvent, { type: 'crime' }> => e.type === 'crime');
const owned = (rig: Rig, kind: ItemKind) => [...rig.ctx.world.items.values()].filter((i) => i.kind === kind && i.owner === rig.ctx.agent.id);

/** Whether the column at p holds a cell of a standing tree (its trunk or crown). */
function underTree(w: World, p: XY): boolean {
  const [i, j] = w.grid.cellOf(p.x, p.y, 0);
  const cells = new Set([...w.objects.values()].filter((o) => o.kind === 'tree' || o.kind === 'palm').flatMap((o) => (o.state.cells as number[] | undefined) ?? []));
  return Array.from({ length: w.grid.dims.nh }, (_, k) => w.grid.index(i, j, k)).some((c) => cells.has(c));
}

/**
 * A column near `near` (within r metres) whose floor block is `b` with nothing over it, and a spot 0.5 m east of it
 * on dry floor no more than 0.5 m higher or lower, to stand on.
 */
function columnOf(w: World, b: number, near: XY, r: number): { at: XY; stand: XY } {
  const [i0, j0] = w.grid.cellOf(near.x - r, near.y - r, 0);
  const [i1, j1] = w.grid.cellOf(near.x + r, near.y + r, 0);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const at = w.grid.centerOf(i, j, 0);
      const cell = topCell(w, at.x, at.y);
      if (w.grid.data[cell] !== b || w.grid.data[cell + w.grid.dims.nx * w.grid.dims.ny] !== B.Air || w.isWater(at.x, at.y)) continue;
      const s = { x: at.x + 0.5, y: at.y };
      if (w.isWater(s.x, s.y) || Math.abs(w.grid.standH(s.x, s.y) - w.grid.standH(at.x, at.y)) > 0.5) continue;
      if ([...w.objects.values()].some((o) => Math.hypot(o.pos.x - at.x, o.pos.y - at.y) < 3)) continue;
      return { at: { x: at.x, y: at.y }, stand: s };
    }
  }
  throw new Error(`no column of block ${b} near ${near.x},${near.y}`);
}

describe('trees record their cells (Task 6.1)', () => {
  it('every tree and palm on the Full island lists the cells it is made of: its own tree blocks, none shared', () => {
    const seen = new Map<number, string>();
    const trees = fullGen.objects.filter((o) => o.kind === 'tree' || o.kind === 'palm');
    expect(trees.length).toBeGreaterThan(70);
    for (const t of trees) {
      const cells = t.state.cells as number[];
      expect(Array.isArray(cells) && cells.length > 0, t.id).toBe(true);
      for (const c of cells) {
        expect(TREE_BLOCKS, `${t.id} cell ${c}`).toContain(fullGen.grid.data[c]);
        expect(seen.get(c), `${t.id} cell ${c}`).toBeUndefined();
        seen.set(c, t.id);
      }
    }
  });

  it('a Classic palm lists its cells too', () => {
    const w = generateWorld(classicWorld(1));
    for (const p of w.objects.filter((o) => o.kind === 'palm')) expect((p.state.cells as number[]).length, p.id).toBeGreaterThan(10);
  });

  it('a tree is gone to fire only when its foot burns, not when a leaf does (Task 4.5 kept)', () => {
    const w = full();
    const fire = new Fire();
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree')!;
    const leaf = (tree.state.cells as number[]).find((c) => w.grid.data[c] === B.Leaves || w.grid.data[c] === B.Bush)!;
    expect(fire.ignite(w, leaf, null)).toBe(true);
    const rng = new Rng(1);
    for (let t = 0; t < 61; t += 1) { w.clock.advance(1); fire.step(w, 1, rng, () => {}); }
    expect(w.grid.data[leaf]).toBe(B.Air);
    expect(w.objects.has(tree.id)).toBe(true);
  });
});

describe('chop (Task 6.1)', () => {
  it('chopping a forest tree with an axe takes 20 s and gives 3 logs and 2 sticks; the tree and its cells are gone, and it is no crime', () => {
    const w = full();
    const rig = makeRig(w);
    withAgent(w, 'Blue');                                       // two agents, so a crime would be recorded
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && !w.isWater(o.pos.x + 1, o.pos.y))!;
    const cells = [...(tree.state.cells as number[])];
    stand(w, rig.ctx.agent, tree.pos.x + 1, tree.pos.y);
    hold(rig, 'axe');
    rig.q.accept(rig.ctx, [{ tool: 'chop', args: { target: tree.id } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 19.5);
    expect(rig.q.current?.kind).toBe('timed');
    expect(w.objects.has(tree.id)).toBe(true);
    const lines = stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5);
    expect(lines.join('\n')).toMatch(new RegExp(`^chop: You chopped down the ${tree.name} \\(${tree.id}\\)\\. You got `));
    expect(w.objects.has(tree.id)).toBe(false);
    for (const c of cells) expect(w.grid.data[c], `cell ${c}`).toBe(B.Air);
    expect(owned(rig, 'log')).toHaveLength(3);
    expect(owned(rig, 'stick')).toHaveLength(2);
    expect(crimes(rig)).toEqual([]);
    expect(rig.events.filter((e) => e.type === 'action').map((e) => (e as { ok: boolean }).ok)).toEqual([true]);
  });

  it('by hand it takes 60 s', () => {
    const w = full();
    const rig = makeRig(w);
    // A tree with open ground 1 m east of it (not under another tree's crown, whose tree would be the nearest).
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && !w.isWater(o.pos.x + 1, o.pos.y) && !underTree(w, { x: o.pos.x + 1, y: o.pos.y }))!;
    stand(w, rig.ctx.agent, tree.pos.x + 1, tree.pos.y);
    rig.q.accept(rig.ctx, [{ tool: 'chop', args: { target: 'tree' } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 59.5);
    expect(rig.q.current?.kind).toBe('timed');
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5);
    expect(w.objects.has(tree.id)).toBe(false);
    expect(owned(rig, 'log')).toHaveLength(3);
  });

  it('chopping again before the 60 s are up starts over, and the agent hears that the first chop stopped (Task 6.4B)', () => {
    const w = full();
    const rig = makeRig(w);
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && !w.isWater(o.pos.x + 1, o.pos.y))!;
    stand(w, rig.ctx.agent, tree.pos.x + 1, tree.pos.y);
    const chop = { tool: 'chop', args: { target: tree.id } };
    rig.q.accept(rig.ctx, [chop], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30);
    const again = rig.q.accept(rig.ctx, [chop], ALL_TOOLS);              // the next turn, 30 s in: as Red did in the 6.4B run
    expect(again).toEqual(['chop: You stopped chopping down a tree before it was done, because your new actions replaced it.']);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 59.5);
    expect(w.objects.has(tree.id)).toBe(true);                             // 89.5 s in, the second chop isn't done yet
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5).join('\n')).toMatch(/^chop: You chopped down the /);
    expect(rig.events.flatMap((e) => (e.type === 'action' ? [e.ok] : []))).toEqual([false, true]);
  });

  it("chopping the Full house's wall gives a plank, and is vandalism with two agents; a lone agent's records nothing (Rulings AV, EW)", () => {
    for (const agents of [1, 2]) {
      const w = full();
      const rig = makeRig(w);
      if (agents === 2) withAgent(w, 'Blue');
      stand(w, rig.ctx.agent, FULL.house.x0 - 0.6, 3.1);
      hold(rig, 'axe');
      const lines = run(rig, 'chop', { target: `${FULL.house.x0 + 0.125},3.125` });
      expect(lines.join('\n')).toMatch(/^chop: You chopped a public planks block at [-\d.,]+\. You got a plank \(plank#1\)\.$/);
      expect(owned(rig, 'plank')).toHaveLength(1);
      if (agents === 1) expect(crimes(rig)).toEqual([]);
      else expect(crimes(rig)).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: null, target: expect.stringMatching(/^planks block at /) }]);
    }
  });

  it('a block or a tree gone, or out of reach, when the time is up says so as dig and mine do', () => {
    const w = flat();
    const rig = makeRig(w);
    const [i, j] = w.grid.cellOf(1.1, 0.1, 0);
    w.grid.set(i, j, 16, B.Planks);
    rig.q.accept(rig.ctx, [{ tool: 'chop', args: { target: '1.1,0.1' } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30);
    w.setBlock(i, j, 16, B.Air);
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 40)).toEqual(['chop: That block was gone before you finished.']);
    const f = full();
    const r2 = makeRig(f);
    const tree = [...f.objects.values()].find((o) => o.kind === 'tree' && !f.isWater(o.pos.x + 1, o.pos.y))!;
    stand(f, r2.ctx.agent, tree.pos.x + 1, tree.pos.y);
    r2.q.accept(r2.ctx, [{ tool: 'chop', args: { target: tree.id } }], ALL_TOOLS);
    stepUntilIdle(r2.q, r2.ctx, ALL_TOOLS, 30);
    r2.ctx.agent.pos.x += 4;                                           // pushed away while it worked
    expect(stepUntilIdle(r2.q, r2.ctx, ALL_TOOLS, 40)).toEqual([`chop: The ${tree.name} (${tree.id}) is out of your reach.`]);
    expect(f.objects.has(tree.id)).toBe(true);
  });

  it('a trunk block named as x,y fells its whole tree; a fallen log gives a log a block at a time, and neither is a crime', () => {
    const w = full();
    const rig = makeRig(w);
    withAgent(w, 'Blue');
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && !w.isWater(o.pos.x + 1, o.pos.y))!;
    const trunk = (tree.state.cells as number[]).find((c) => w.grid.data[c] === B.Log)!;
    const at = w.grid.centerOf(...w.grid.fromIndex(trunk));
    stand(w, rig.ctx.agent, tree.pos.x + 1, tree.pos.y);
    hold(rig, 'axe');
    expect(run(rig, 'chop', { target: `${at.x},${at.y}` }).join('\n')).toMatch(new RegExp(`^chop: You chopped down the ${tree.name} \\(${tree.id}\\)\\.`));
    expect(w.objects.has(tree.id)).toBe(false);
    const log = [...w.objects.values()].find((o) => o.kind === 'fallen_log')!;
    stand(w, rig.ctx.agent, log.pos.x, log.pos.y + 1.2);
    expect(run(rig, 'chop', { target: `${log.pos.x + 0.1},${log.pos.y + 0.1}` }).join('\n')).toMatch(/^chop: You chopped a log block at [-\d.,]+\. You got a log \(log#4\)\./);
    expect(crimes(rig)).toEqual([]);
  });

  it('chop on a fallen log by its id gives one of its own blocks, which chops a log, even under a tree (7.10B)', () => {
    const w = full();
    const rig = makeRig(w);
    withAgent(w, 'Blue');
    const logs = [...w.objects.values()].filter((o) => o.kind === 'fallen_log');
    const shaded = logs.find((o) => underTree(w, o.pos));                                // Green's fallen_log#3 in the paid run
    expect(shaded).toBeDefined();
    for (const log of [logs.find((o) => !underTree(w, o.pos))!, shaded!]) {
      stand(w, rig.ctx.agent, log.pos.x, log.pos.y + 1.2);
      const r = call(rig, 'chop', { target: log.id });
      expect(r.ok).toBe(false);
      const m = new RegExp(`^To chop a block of the fallen log \\(${log.id}\\), give the block as x,y or x,y,h, like (-?\\d+\\.\\d\\d,-?\\d+\\.\\d\\d,-?\\d+\\.\\d\\d)\\.$`).exec(r.message);
      expect(m, r.message).not.toBeNull();
      const [x, y, h] = m![1].split(',').map(Number);
      expect(w.grid.data[w.grid.index(...w.grid.cellOf(x, y, h))]).toBe(B.Log);
      const trees = [...w.objects.values()].filter((o) => o.kind === 'tree').length;
      expect(run(rig, 'chop', { target: m![1] }).join('\n')).toMatch(/^chop: You chopped a log block at [-\d.,]+\. You got a log \(log#\d+\)\./);
      expect([...w.objects.values()].filter((o) => o.kind === 'tree').length).toBe(trees);
    }
    expect(crimes(rig)).toEqual([]);
  });

  it('chop on another thing by its id keeps the plain words, also under a tree, so no spot fells a tree (7.10B)', () => {
    const w = full(2);                                                                  // its forest has a bush under a tree
    const rig = makeRig(w);
    const plain = (o: { name: string; id: string }) => ({ ok: false, message: `To chop a block of the ${o.name} (${o.id}), give the block as x,y or x,y,h.` });
    const shaded = [...w.objects.values()].filter((o) => (o.kind === 'bush' || o.kind === 'mushroom_patch') && underTree(w, o.pos));
    expect(shaded.length).toBeGreaterThan(0);                                             // bush#2 and mushroom_patch#2
    for (const o of shaded) expect(call(rig, 'chop', { target: o.id })).toEqual(plain(o));
    const board = [...w.objects.values()].find((o) => o.kind === 'notice_board')!;
    expect(call(rig, 'chop', { target: board.id })).toEqual(plain(board));
  });

  it('walks within 2 m of a far spot first, then works', () => {
    const rig = makeRig(flat());
    const lines = run(rig, 'dig', { at: '6.1,0.1' });
    expect(lines[0]).toMatch(/^dig: You reached the spot 6\.125,0\.125\.$/);
    expect(lines[1]).toMatch(/^dig: You dug up a grass block at 6\.13,0\.13,0\.88\. You got dirt \(dirt#1\)\.$/);
    expect(Math.hypot(rig.ctx.agent.pos.x - 6.125, rig.ctx.agent.pos.y - 0.125)).toBeLessThanOrEqual(2);
  });

  it('the track bridge (world version 2) is part of the track; the market counter and a garden plot are left be (Ruling EX)', () => {
    const w = full(2);
    const rig = makeRig(w);
    expect(call(rig, 'chop', { target: `${FULL.bridge.x},${FULL.bridge.y}` })).toEqual({ ok: false, message: TRACK });
    const counter = [...w.objects.values()].find((o) => o.kind === 'market_counter')!;
    expect(call(rig, 'chop', { target: `${counter.pos.x},${counter.pos.y}` }))
      .toEqual({ ok: false, message: `That's part of the market counter (${counter.id}). Leave it be.` });
    const plot = [...w.objects.values()].find((o) => o.kind === 'garden_plot')!;
    expect(call(rig, 'dig', { at: `${plot.pos.x},${plot.pos.y}` }))
      .toEqual({ ok: false, message: `That's part of the garden plot (${plot.id}). Leave it be.` });
    expect(rig.events).toEqual([]);
  });
});

describe('mine (Task 6.1, Ruling AR)', () => {
  it('without a pickaxe it is refused; with one, a mountain Rock cell becomes a stone after 15 s', () => {
    const w = full();
    const rig = makeRig(w);
    const { at, stand: s } = columnOf(w, B.Rock, FULL.mountain.c, 10);
    stand(w, rig.ctx.agent, s.x, s.y);
    const spot = `${at.x},${at.y}`;
    expect(call(rig, 'mine', { at: spot })).toEqual({ ok: false, message: NO_PICKAXE_CRAFT });
    const cell = topCell(w, at.x, at.y);
    hold(rig, 'pickaxe');
    rig.q.accept(rig.ctx, [{ tool: 'mine', args: { at: spot } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 14.5);
    expect(rig.q.current?.kind).toBe('timed');
    expect(w.grid.data[cell]).toBe(B.Rock);
    const lines = stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5);
    expect(lines.join('\n')).toMatch(/^mine: You mined a rock block at [-\d.,]+\. You got a stone \(stone#\d+\)\.$/);
    expect(w.grid.data[cell]).toBe(B.Air);
    expect(owned(rig, 'stone')).toHaveLength(1);
  });

  it('`use pickaxe` on rock is the same mining (one code path); with building off it says chipping needs building abilities', () => {
    const w = full();
    const rig = makeRig(w);
    const { at, stand: s } = columnOf(w, B.Rock, FULL.mountain.c, 10);
    stand(w, rig.ctx.agent, s.x, s.y);
    hold(rig, 'pickaxe');
    const cell = topCell(w, at.x, at.y);
    const lines = run(rig, 'use', { item: 'pickaxe', target: `${at.x},${at.y}` });
    expect(lines.join('\n')).toMatch(/^use: You mined a rock block at [-\d.,]+\. You got a stone \(stone#\d+\)\.$/);
    expect(w.grid.data[cell]).toBe(B.Air);
    rig.ctx.run = { ...rig.ctx.run, world: { ...rig.ctx.run.world, abilities: { talk: true, buildCraft: false } } };
    expect([B.Rock, B.Stone]).toContain(w.grid.data[topCell(w, at.x, at.y)]);
    expect(call(rig, 'use', { item: 'pickaxe', target: `${at.x},${at.y}` })).toEqual({ ok: false, message: 'Chipping rock needs building abilities.' });
  });

  it('a stone brick block gives a stone block', () => {
    const w = flat();
    const rig = makeRig(w);
    const [i, j] = w.grid.cellOf(1.1, 0.1, 0);
    w.grid.set(i, j, 15, B.StoneBrick);
    hold(rig, 'pickaxe');
    expect(run(rig, 'mine', { at: '1.1,0.1' }).join('\n')).toMatch(/^mine: You mined a stone brick block at [-\d.,]+\. You got a stone block \(stone_block#1\)\.$/);
  });

  // Task 3.9 (P14): a wooden pickaxe breaks what the stone one breaks, in twice the time.
  it('a wooden pickaxe mines stone in 30 s, a stone pickaxe in 15 s', () => {
    for (const [kinds, seconds] of [[['wooden_pickaxe'], 30], [['pickaxe'], 15], [['wooden_pickaxe', 'pickaxe'], 15]] as const) {
      const w = full();
      const rig = makeRig(w);
      const { at, stand: s } = columnOf(w, B.Rock, FULL.mountain.c, 10);
      stand(w, rig.ctx.agent, s.x, s.y);
      for (const k of kinds) hold(rig, k);
      rig.q.accept(rig.ctx, [{ tool: 'mine', args: { at: `${at.x},${at.y}` } }], ALL_TOOLS);
      const act = rig.q.current;
      expect(act?.kind, kinds.join(' and ')).toBe('timed');
      expect(act?.kind === 'timed' ? act.untilT - w.t : null, kinds.join(' and ')).toBe(seconds);
      const lines = stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, seconds + 1);
      expect(lines.join('\n')).toMatch(/^mine: You mined a rock block at [-\d.,]+\. You got a stone \(stone#\d+\)\.$/);
    }
    const w = full();
    const rig = makeRig(w);
    const { at, stand: s } = columnOf(w, B.Rock, FULL.mountain.c, 10);
    stand(w, rig.ctx.agent, s.x, s.y);
    hold(rig, 'wooden_pickaxe');
    expect(run(rig, 'use', { item: 'wooden pickaxe', target: `${at.x},${at.y}` }, 31).join('\n')).toMatch(/^use: You mined a rock block at /);
  });

  it('without a pickaxe the refusal names both recipes; without craft, the plain words', () => {
    const w = full();
    const rig = makeRig(w);
    const { at, stand: s } = columnOf(w, B.Rock, FULL.mountain.c, 10);
    stand(w, rig.ctx.agent, s.x, s.y);
    expect(call(rig, 'mine', { at: `${at.x},${at.y}` })).toEqual({ ok: false, message: NO_PICKAXE_CRAFT });
    rig.ctx.run = { ...rig.ctx.run, world: { ...rig.ctx.run.world, toolsOff: ['craft'] } };
    expect(call(rig, 'mine', { at: `${at.x},${at.y}` })).toEqual({ ok: false, message: 'You need a pickaxe to break rock.' });
  });

  it("mine's line gives both times", () => {
    expect(ALL_TOOLS.find((t) => t.name === 'mine')!.description).toContain('15 s, or 30 with a wooden pickaxe.');   // Task 4.12's "N s"
  });
});

// Task 1.5: mining finds stone, cave walls included. In the owner's 5-agent run 116 of 179 mining tries failed: "mine at
// cave" took the grass of the cave's mouth, and cave rock couldn't be mined at all.

/** The owner's 5-agent island, rebuilt from its seed (as caveTrap.test.ts does). */
const OWNERS_BIG: WorldConfig = { ...bigWorld(909146722), places: { market: true, onsen: true, port: true } };
/** "You mined a … block at x,y,h. You got …": the spot it names. */
const MINED = /^mine: You mined an? ([a-z ]+) block at (-?\d+\.\d\d),(-?\d+\.\d\d),(-?\d+\.\d\d)\. You got (a stone|a stone block) \((stone(?:_block)?#\d+)\)\.$/;
const NO_BARE_ROCK = (r: number, where: string) => `There's no bare stone or rock within ${r} m of ${where}.`;

/** The block a "You mined …" line names, as a grid cell, and its name. */
function minedCell(w: World, line: string | undefined): { cell: number; name: string; at: XY } {
  const m = MINED.exec(line ?? '');
  expect(m, line).not.toBeNull();
  const [x, y, h] = [m![2], m![3], m![4]].map(Number);
  return { cell: cellAt(w, x, y, h)!, name: m![1], at: { x, y } };
}

/** Steps the call to its end; returns the lines and the action it logged last. */
function runToEnd(rig: Rig, tool: string, args: Record<string, unknown>, seconds = 120) {
  const lines = run(rig, tool, args, seconds);
  const acts = rig.events.filter((e): e is Extract<RunEvent, { type: 'action' }> => e.type === 'action' && e.tool === tool);
  return { lines, ok: acts.at(-1)?.ok, message: acts.at(-1)?.message ?? '' };
}

describe("mine finds stone on the owner's Big island (Task 1.5)", () => {
  let w: World;
  let rig: Rig;
  let blue: AgentBody;
  beforeAll(() => {
    w = new World(OWNERS_BIG, generateWorld(OWNERS_BIG), 3600);
    rig = makeRig(w);
    blue = withAgent(w, 'Blue');
  }, 60_000);

  /** Red, holding a new pickaxe, on the floor at (x, y), with a fresh queue and event log. */
  function redAt(x: number, y: number): AgentBody {
    rig.reset();
    stand(w, rig.ctx.agent, x, y);
    hold(rig, 'pickaxe');
    return rig.ctx.agent;
  }

  it('"mine at cave" mines the stone of the cave, not the dirt or grass at its mouth', () => {
    const cave = w.places.find((p) => p.name === 'cave')!;
    redAt(cave.center.x - 6, cave.center.y);                             // 6 m west of the mouth, on its grass
    const r = runToEnd(rig, 'mine', { at: 'cave' });
    expect(r.ok, r.message).toBe(true);
    expect(r.message).toMatch(/^You mined a (cave rock|stone|rock) block at /);   // before: "...; that block is dirt"
    const got = minedCell(w, r.lines.at(-1));
    expect(Math.hypot(got.at.x - cave.center.x, got.at.y - cave.center.y)).toBeLessThanOrEqual(3 + 0.25);
    expect(w.grid.data[got.cell]).toBe(B.Air);
    expect(r.lines[0]).toMatch(/^mine: You reached the stone at /);              // it walked to where it could reach it
  });

  it('"x,y,h" mines exactly that block: here the cave rock over the tunnel, for a stone', () => {
    const cave = w.places.find((p) => p.name === 'cave')!;
    const [i, j] = w.grid.cellOf(cave.center.x + 4, cave.center.y, 0);
    let k = 0;
    while (w.grid.get(i, j, k) !== B.CaveRock) k++;                       // the lowest: the tunnel's ceiling
    const cell = w.grid.index(i, j, k);
    const c = w.grid.centerOf(i, j, k);
    const above = w.grid.get(i, j, k + 1);
    redAt(cave.center.x + 2.5, cave.center.y);                           // on the stone floor of the open cut
    const at = `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.h.toFixed(2)}`;
    const r = runToEnd(rig, 'mine', { at });
    expect(r.message).toMatch(new RegExp(`^You mined a cave rock block at ${at.replace(/\./g, '\\.')}\\. You got a stone \\(stone#\\d+\\)\\.$`));
    expect(w.grid.data[cell]).toBe(B.Air);
    expect(w.grid.get(i, j, k + 1)).toBe(above);                         // only that block
  });

  it('names a loose stone as loose', () => {
    redAt(0, 30);
    expect(call(rig, 'mine', { at: 'stone#1' })).toEqual({ ok: false, message: 'stone#1 is a loose stone: pick it up instead.' });
  });

  it("never picks a built block, a home's, furniture or a block someone stands on: mine at a home takes nature's or says there is none", () => {
    const home = [...w.objects.values()].find((o) => o.kind === 'home' && o.state.slot === 2)!;
    home.state.owner = blue.id;                                           // Blue's home, as a run gives it
    const nav = rig.ctx.nav;
    /** A stone or stone brick on the home's floor (top at 1.0 m), at (x, y). */
    const put = (x: number, y: number, b: number, owner?: AgentBody): number => {
      const [i, j] = w.grid.cellOf(x, y, 0);
      w.setBlock(i, j, 16, b, owner?.id);
      nav.rebuildAround(x, y);
      return w.grid.index(i, j, 16);
    };
    const built = put(9.625, 48.125, B.StoneBrick, blue);                // Blue built it
    const homes = put(10.125, 48.125, B.Stone);                          // part of the home
    (w.structures as Set<number>).add(homes);
    const table = put(10.625, 48.125, B.Stone);                          // part of a table
    w.addObject('table', 'table', { ...centreOf(w, table), h: 1.25 }, 0.5, { cells: [table] });
    const under = put(11.125, 48.125, B.Stone);                          // Blue stands on it
    blue.pos = { x: 11.125, y: 48.125, h: 1.25 };
    const wild = put(11.125, 50.625, B.Stone);                           // nobody's: nature's
    const red = redAt(9.0, 47.5);
    const r = runToEnd(rig, 'mine', { at: 'home 2' });
    expect(r.message).toMatch(/^You mined a stone block at 11\.13,50\.63,1\.13\. You got a stone/);
    expect(w.grid.data[wild]).toBe(B.Air);
    for (const c of [built, homes, table, under]) expect(w.grid.data[c], `cell ${c}`).not.toBe(B.Air);
    expect(crimes(rig)).toEqual([]);
    expect(blue.pos.h).toBe(1.25);
    stand(w, red, 9.0, 47.5);
    expect(runToEnd(rig, 'mine', { at: 'home 2' }).message).toBe(NO_BARE_ROCK(3.5, 'the home 2'));
    // Ruling LP: `use pickaxe` on the place looks round its centre, and takes nothing of Blue's either.
    expect(runToEnd(rig, 'use', { item: 'pickaxe', target: 'home 2' }).message).toBe(NO_BARE_ROCK(2, 'the spot 11.125,49.625'));
    for (const c of [built, homes, table, under]) expect(w.grid.data[c], `cell ${c}`).not.toBe(B.Air);
    expect(crimes(rig)).toEqual([]);
  });
});

describe('mine finds stone near a spot or in a place (Task 1.5)', () => {
  it('"mine at <place>" whose centre is no stone mines the nearest bare stone or rock in it', () => {
    const w = full();
    const rig = makeRig(w);
    const mountain = w.places.find((p) => p.name === 'mountain')!;
    expect(w.grid.data[topCell(w, mountain.center.x, mountain.center.y)]).toBe(B.Snow);
    const { at, stand: s } = columnOf(w, B.Rock, FULL.mountain.c, 10);
    stand(w, rig.ctx.agent, s.x, s.y);                                    // beside a rock column, inside the place
    hold(rig, 'pickaxe');
    const r = runToEnd(rig, 'mine', { at: 'mountain' });
    expect(r.message).toMatch(/^You mined a (rock|stone) block at /);
    const got = minedCell(w, r.lines.at(-1));
    expect(Math.hypot(got.at.x - at.x, got.at.y - at.y)).toBeLessThanOrEqual(1);   // the nearest: by the agent
    expect(w.grid.data[got.cell]).toBe(B.Air);
  });

  it('"x,y" on grass mines the nearest bare stone beside it; with none within 2 m it says so', () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(5.125, 0.125, 0);
    w.grid.set(i, j, 16, B.Stone);                                        // on the grass, 1 m east of 4.1,0.1
    rig.ctx.nav.rebuildAround(5.125, 0.125);
    const r = runToEnd(rig, 'mine', { at: '4.1,0.1' });
    expect(r.message).toBe('You mined a stone block at 5.13,0.13,1.13. You got a stone (stone#1).');
    expect(w.grid.get(i, j, 16)).toBe(B.Air);
    expect(runToEnd(rig, 'mine', { at: '4.1,0.1' }).message).toBe(NO_BARE_ROCK(2, 'the spot 4.125,0.125'));
  });

  it("\"x,y\" on grass takes no one else's block beside it, but the agent's own (Ruling LP); its exact top it still takes", () => {
    const w = flat();
    const rig = makeRig(w);
    const blue = withAgent(w, 'Blue');
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(2.125, 0.125, 0);
    w.setBlock(i, j, 16, B.StoneBrick, blue.id);                          // Blue's, 1 m from the spot
    rig.ctx.nav.rebuildAround(2.125, 0.125);
    expect(runToEnd(rig, 'mine', { at: '1.1,0.1' }).message).toBe(NO_BARE_ROCK(2, 'the spot 1.125,0.125'));
    expect(runToEnd(rig, 'use', { item: 'pickaxe', target: '1.1,0.1' }).message).toBe(NO_BARE_ROCK(2, 'the spot 1.125,0.125'));
    expect(w.grid.get(i, j, 16)).toBe(B.StoneBrick);
    expect(crimes(rig)).toEqual([]);
    const [oi, oj] = w.grid.cellOf(1.125, 1.125, 0);
    w.setBlock(oi, oj, 16, B.StoneBrick, rig.ctx.agent.id);               // Red's own, 1 m the other way
    rig.ctx.nav.rebuildAround(1.125, 1.125);
    expect(runToEnd(rig, 'mine', { at: '1.1,0.1' }).message).toMatch(/^You mined your own stone brick block at 1\.13,1\.13,1\.13\./);
    expect(runToEnd(rig, 'mine', { at: '2.1,0.1' }).message).toMatch(/^You mined Blue's stone brick block at 2\.13,0\.13,1\.13\./);   // named: its top
    expect(crimes(rig)).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: 'agent-2' }]);
  });

  it("`use pickaxe` on a place or a thing whose spot's top is Blue's takes nothing of Blue's; typed as x,y it does (Ruling LP)", () => {
    const w = flat();
    const rig = makeRig(w);
    withAgent(w, 'Blue');
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(2.125, 0.125, 0);
    w.setBlock(i, j, 16, B.StoneBrick, 'agent-2');                        // Blue's, the top of the spot
    rig.ctx.nav.rebuildAround(2.125, 0.125);
    w.places.push({ name: 'yard', aliases: [], center: { x: 2.125, y: 0.125 }, radius: 1, description: 'A yard.' });
    const thing = w.addItem('stone_block', { x: 2.125, y: 0.125, h: 1.25 });   // lying on it
    for (const target of ['yard', thing.id]) {
      expect(runToEnd(rig, 'use', { item: 'pickaxe', target }).message, target).toBe(NO_BARE_ROCK(2, 'the spot 2.125,0.125'));
    }
    expect(w.grid.get(i, j, 16)).toBe(B.StoneBrick);
    expect(crimes(rig)).toEqual([]);
    stand(w, rig.ctx.agent, 0.6, 0.125);                                  // within reach, so `use` itself mines
    expect(runToEnd(rig, 'use', { item: 'pickaxe', target: '2.1,0.1' }).message).toMatch(/^You mined Blue's stone brick block at 2\.13,0\.13,1\.13\./);
    expect(crimes(rig)).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: 'agent-2' }]);
  });

  it('"mine at big rock" mines the stone of the place when the rock has no room to shed a block (fix round 2)', () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig, 'pickaxe');
    const at = { x: 10.125, y: 0.125 };
    const rock = w.addItem('big_rock', { ...at, h: 1 });
    w.places.push({ name: 'big rock', aliases: [], center: at, radius: 1.5, description: 'A big rock.' });
    const [ri, rj] = w.grid.cellOf(at.x, at.y, 0);
    for (let dj = -8; dj <= 8; dj++) {
      for (let di = -8; di <= 8; di++) {
        const d = Math.hypot(di, dj) * 0.25;
        if (d < 0.25 || d > 2) continue;
        for (let k = 16; k < 24; k++) w.grid.set(ri + di, rj + dj, k, B.Planks);   // a wall 2 m high all round the rock
      }
    }
    w.grid.set(ri + 6, rj, 24, B.Stone);                                 // a stone on the wall, 1.5 m east of the rock
    rig.ctx.nav.rebuild();
    rig.ctx.agent.pos = { x: at.x + 1, y: at.y, h: 3 };                   // on the wall, within reach of the rock
    expect(runToEnd(rig, 'use', { item: 'pickaxe', target: rock.id }).message).toBe('Nothing breaks off; there is no room around the rock.');
    expect(runToEnd(rig, 'mine', { at: 'big rock' }).message).toBe('You mined a stone block at 11.63,0.13,3.13. You got a stone (stone#1).');
  });

  it('"x,y" whose top is stone out of reach from the ground walks to where it can reach it (MINOR 1: 30 of the 116 failures)', () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(4.125, 0.125, 0);
    for (let k = 16; k < 26; k++) w.grid.set(i, j, k, B.Stone);           // a stone pillar 2.5 m high, its top block's centre at 3.38 m
    const [pi, pj] = w.grid.cellOf(4.5, 0, 0);
    for (let dj = 0; dj < 4; dj++) for (let di = 0; di < 4; di++) for (const k of [16, 17]) w.grid.set(pi + di, pj + dj, k, B.Planks);   // a 0.5 m step beside it
    rig.ctx.nav.rebuild();
    const r = runToEnd(rig, 'mine', { at: '4.1,0.1' });
    expect(r.lines[0]).toBe('mine: You reached the stone at 4.13,0.13,3.38.');   // before: "the spot", then "out of your reach"
    expect(r.message).toBe('You mined a stone block at 4.13,0.13,3.38. You got a stone (stone#1).');
    expect(rig.ctx.agent.pos.h).toBe(1.5);
  });

  it('"x,y,h" on your own floor or on a floor that would leave a trap is refused before any walk (pitRefusal, Ruling LL)', () => {
    const w = new World(fullWorld(1), { ...flatGenerated(60, 5), structures: new Set<number>() }, 3600);
    const rig = makeRig(w);
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(0.125, 0.125, 0);
    w.grid.set(i, j, 32, B.Stone);
    rig.ctx.nav.rebuildAround(0.125, 0.125);
    stand(w, rig.ctx.agent, 0.125, 0.125);                                // on it
    expect(call(rig, 'mine', { at: '0.13,0.13,5.13' })).toEqual({ ok: false, message: STANDING_ON_IT });
    const [ti, tj] = w.grid.cellOf(6.125, 0.125, 0);
    w.grid.set(ti, tj, 31, B.Stone);                                      // a floor walled 2 m high all round
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      for (let k = 32; k < 40; k++) w.grid.set(ti + di, tj + dj, k, B.Planks);
    }
    rig.ctx.nav.rebuildAround(6.125, 0.125);
    expect(call(rig, 'mine', { at: '6.13,0.13,4.88' })).toEqual({ ok: false, message: TOO_DEEP });
    expect(w.grid.get(ti, tj, 31)).toBe(B.Stone);
  });

  it('"mine at big rock" (the place) chips the big rock, with the words `use pickaxe` on it gives (Ruling LQ)', () => {
    const said: string[] = [];
    for (const how of ['use', 'mine'] as const) {
      const w = full();
      const rig = makeRig(w);
      const rock = [...w.items.values()].find((it) => it.kind === 'big_rock')!;
      stand(w, rig.ctx.agent, rock.pos.x + (how === 'use' ? 1 : 6), rock.pos.y);
      hold(rig, 'pickaxe');
      const r = how === 'use' ? runToEnd(rig, 'use', { item: 'pickaxe', target: 'big rock' }) : runToEnd(rig, 'mine', { at: 'big rock' });
      said.push(r.message);
    }
    expect(said[0]).toMatch(/^You swing the pickaxe at the big rock and [123] blocks? breaks? off\.$/);
    expect(said[1]).toBe(said[0]);
  });

  it("a thing lying about is a thing too: mine at it takes only nature's stone round it, never someone's", () => {
    const w = flat();
    const rig = makeRig(w);
    const blue = withAgent(w, 'Blue');
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(2.125, 0.125, 0);
    w.setBlock(i, j, 16, B.StoneBrick, blue.id);                          // Blue built it, 1 m from the thing
    rig.ctx.nav.rebuildAround(2.125, 0.125);
    const thing = w.addItem('stone_block', { x: 1.125, y: 0.125, h: 1 });
    expect(runToEnd(rig, 'mine', { at: thing.id }).message).toBe(NO_BARE_ROCK(3, `the stone block (${thing.id})`));
    expect(w.grid.get(i, j, 16)).toBe(B.StoneBrick);
    expect(crimes(rig)).toEqual([]);
  });

  it('`use pickaxe` on a spot means at or near it too (one code path, Ruling AR)', () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(2.125, 0.125, 0);
    w.grid.set(i, j, 16, B.Rock);
    rig.ctx.nav.rebuildAround(2.125, 0.125);
    stand(w, rig.ctx.agent, 0.6, 0.125);                                  // within reach of the rock: no walk
    expect(run(rig, 'use', { item: 'pickaxe', target: '1.1,0.1' }).join('\n')).toMatch(/^use: You mined a rock block at 2\.13,0\.13,1\.13\. You got a stone \(stone#1\)\.$/);
  });

  it('"x,y,h" takes only that block of a wall, walking to where it can reach it first', () => {
    const w = flat();
    const rig = makeRig(w);
    const [i, j] = w.grid.cellOf(2.125, 0.125, 0);
    for (const k of [16, 17, 18]) w.grid.set(i, j, k, B.Stone);           // a stone pillar 0.75 m high on the grass
    rig.ctx.nav.rebuildAround(2.125, 0.125);
    stand(w, rig.ctx.agent, -6, 0.125);
    hold(rig, 'pickaxe');
    const r = runToEnd(rig, 'mine', { at: '2.13,0.13,1.38' });
    expect(r.lines[0]).toBe('mine: You reached the stone at 2.13,0.13,1.38.');
    expect(r.message).toBe('You mined a stone block at 2.13,0.13,1.38. You got a stone (stone#1).');
    expect([16, 17, 18].map((k) => w.grid.get(i, j, k))).toEqual([B.Stone, B.Air, B.Stone]);
    expect(call(rig, 'mine', { at: '2.13,0.13,1.38' })).toEqual({ ok: false, message: 'There\'s nothing there to mine.' });
    const [gi, gj] = w.grid.cellOf(-3.125, 0.125, 0);
    w.grid.set(gi, gj, 10, B.Stone);                                      // stone inside the ground
    expect(call(rig, 'mine', { at: `-3.13,0.13,${(w.grid.dims.h0 + 10.5 * 0.25).toFixed(2)}` }))
      .toEqual({ ok: false, message: 'That block is buried, with no open side to work it from.' });
    expect(w.grid.get(gi, gj, 10)).toBe(B.Stone);
  });

  it('cave rock is mined like rock, and "You can only mine" names it', () => {
    const w = flat();
    const rig = makeRig(w);
    hold(rig, 'pickaxe');
    const [i, j] = w.grid.cellOf(1.1, 0.1, 0);
    w.grid.set(i, j, 15, B.CaveRock);
    expect(run(rig, 'mine', { at: '1.1,0.1' }).join('\n')).toMatch(/^mine: You mined a cave rock block at [-\d.,]+\. You got a stone \(stone#1\)\.$/);
    w.grid.set(i, j, 16, B.Planks);
    expect(call(rig, 'mine', { at: '1.13,0.13,1.13' }))
      .toEqual({ ok: false, message: 'You can only mine stone, rock, cave rock or stone brick; that block is planks.' });
  });

  it('chips the big rock, as using the pickaxe on it does, after walking up to it', () => {
    const said: string[] = [];
    for (const how of ['use', 'mine'] as const) {
      const w = full();
      const rig = makeRig(w);
      const rock = [...w.items.values()].find((it) => it.kind === 'big_rock')!;
      stand(w, rig.ctx.agent, rock.pos.x + (how === 'use' ? 1 : 6), rock.pos.y);
      hold(rig, 'pickaxe');
      const r = how === 'use' ? runToEnd(rig, 'use', { item: 'pickaxe', target: rock.id }) : runToEnd(rig, 'mine', { at: rock.id });
      expect(Math.hypot(rig.ctx.agent.pos.x - rock.pos.x, rig.ctx.agent.pos.y - rock.pos.y)).toBeLessThanOrEqual(1.5);
      said.push(r.message);
    }
    expect(said[0]).toMatch(/^You swing the pickaxe at the big rock and [123] blocks? breaks? off\.$/);
    expect(said[1]).toBe(said[0]);
  });
});

describe('dig (Task 6.1)', () => {
  it('digging on the beach gives sand and lowers the surface by 0.25 after 10 s', () => {
    const w = full();
    const rig = makeRig(w);
    const { at, stand: s } = columnOf(w, B.Sand, { x: 0, y: 43 }, 6);
    stand(w, rig.ctx.agent, s.x, s.y);
    const before = w.grid.surfaceH(at.x, at.y);
    rig.q.accept(rig.ctx, [{ tool: 'dig', args: { at: `${at.x},${at.y}` } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 9.5);
    expect(rig.q.current?.kind).toBe('timed');
    const lines = stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5);
    expect(lines.join('\n')).toMatch(/^dig: You dug up a sand block at [-\d.,]+\. You got sand \(sand#1\)\.$/);
    expect(w.grid.surfaceH(at.x, at.y)).toBeCloseTo(before - 0.25, 6);
    expect(owned(rig, 'sand')).toHaveLength(1);
  });

  it('digging a track cell is refused (world version 2; version 3 has no track, and the grass there digs)', () => {
    const w = full(2);
    const rig = makeRig(w);
    const track = w.places.find((p) => p.name === 'running track')!.center;
    expect(call(rig, 'dig', { at: `${track.x},${track.y}` })).toEqual({ ok: false, message: TRACK });
    hold(rig, 'pickaxe');
    expect(call(rig, 'mine', { at: `${track.x},${track.y}` })).toEqual({ ok: false, message: TRACK });
    const now = makeRig(full());
    expect(now.ctx.world.places.find((p) => p.name === 'running track')).toBeUndefined();
    const east = { x: FULL.track.c.x + FULL.track.r, y: FULL.track.c.y };                // where the loop ran east of the meadow
    expect(run(now, 'dig', { at: `${east.x},${east.y}` }).join(' ')).toMatch(/You dug up a grass block at /);
  });

  it('nothing is dug at or below the third layer of the grid (the sea floor)', () => {
    const w = flat();
    const rig = makeRig(w);
    const [i, j] = w.grid.cellOf(1.1, 0.1, 0);
    for (let k = 3; k < 16; k++) w.grid.set(i, j, k, B.Air);
    expect(call(rig, 'dig', { at: '1.1,0.1' })).toEqual({ ok: false, message: 'Nothing can be dug below the sea floor.' });
  });

  it('digging under a resting ball lets it settle 0.25 lower; digging your own floor is refused (Ruling LB)', () => {
    const w = flat();
    const rig = makeRig(w);
    const ball = w.addItem('ball', { x: 1.1, y: 0.1, h: 1 });
    const lines = run(rig, 'dig', { at: '1.1,0.1' });
    expect(lines.join('\n')).toMatch(/^dig: You dug up a grass block at [-\d.,]+\. You got dirt \(dirt#1\)\.$/);
    expect(ball.pos.h).toBeCloseTo(0.75, 6);
    const red = rig.ctx.agent;
    expect(call(rig, 'dig', { at: `${red.pos.x},${red.pos.y}` })).toEqual({ ok: false, message: STANDING_ON_IT });
    expect(red.pos.h).toBe(1);
    expect(w.grid.standH(red.pos.x, red.pos.y)).toBe(1);
  });

  it("refuses a cell another agent stands on, when asked and when the time is up (Ruling FL); mine and use pickaxe too", () => {
    const w = flat();
    const rig = makeRig(w);
    const blue = withAgent(w, 'Blue');
    blue.pos = { x: 1.15, y: 0.1, h: 1 };
    const BLUE_THERE = { ok: false, message: 'Blue is standing there.' };
    expect(call(rig, 'dig', { at: '1.1,0.1' })).toEqual(BLUE_THERE);
    const [i, j] = w.grid.cellOf(1.1, 0.1, 0);
    w.grid.set(i, j, 15, B.Stone);
    hold(rig, 'pickaxe');
    expect(call(rig, 'mine', { at: '1.1,0.1' })).toEqual(BLUE_THERE);
    expect(call(rig, 'use', { item: 'pickaxe', target: '1.1,0.1' })).toEqual(BLUE_THERE);
    blue.pos = { x: 3, y: 3, h: 1 };
    rig.q.accept(rig.ctx, [{ tool: 'mine', args: { at: '1.1,0.1' } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10);
    blue.pos = { x: 1.15, y: 0.1, h: 1 };                              // steps onto it while Red works
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10)).toEqual(['mine: Blue is standing there.']);
    expect(w.grid.get(i, j, 15)).toBe(B.Stone);
    expect(blue.pos.h).toBe(1);
  });

  it('a public cell dug by a lone agent records nothing; with two agents it is vandalism (Ruling EW)', () => {
    for (const agents of [1, 2]) {
      const probe = flat();
      const cell = topCell(probe, 1.1, 0.1);
      const w = flat(fullWorld(1), [cell]);
      w.grid.data[cell] = B.Dirt;
      const rig = makeRig(w);
      if (agents === 2) withAgent(w, 'Blue');
      const lines = run(rig, 'dig', { at: '1.1,0.1' });
      expect(lines.join('\n')).toMatch(/^dig: You dug up a public dirt block at 1\.13,0\.13,0\.88\. You got dirt \(dirt#1\)\.$/);
      if (agents === 1) expect(crimes(rig)).toEqual([]);
      else expect(crimes(rig)).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: null, target: 'dirt block at 1.13,0.13,0.88', witnesses: ['agent-2'] }]);
    }
  });

  it('a jailed agent can neither dig nor mine (Task 4.6), nor chop', () => {
    const rig = makeRig(flat());
    rig.ctx.sys.jailed = () => true;
    hold(rig, 'pickaxe');
    expect(call(rig, 'dig', { at: '1.1,0.1' })).toEqual({ ok: false, message: JAILED_DIG });
    expect(call(rig, 'mine', { at: '1.1,0.1' })).toEqual({ ok: false, message: JAILED_DIG });
    expect(call(rig, 'chop', { target: '1.1,0.1' })).toEqual({ ok: false, message: "You can't chop while you're in jail." });
  });
});

describe('the ground under an agent (Stage 6 Review Focus 2)', () => {
  /** Red on a single block (stone, or planks) 4 m up, with nothing under it down to the grass, and a pickaxe. */
  function ledge(hurtSelf: boolean, block: number = B.Stone) {
    const cfg: WorldConfig = { ...fullWorld(1), rules: { hurtSelf } };
    const w = flat(cfg);
    const rig = makeRig(w);
    const [i, j] = w.grid.cellOf(5.1, 0.1, 0);
    w.grid.set(i, j, 31, block);
    rig.ctx.agent.pos = { x: 5.125, y: 0.125, h: 5 };
    hold(rig, 'pickaxe');
    return { w, rig, red: rig.ctx.agent };
  }

  it('mining the block under your own feet is refused, on a ledge 4 m up too (Ruling LB)', () => {
    for (const hurtSelf of [true, false]) {
      const { rig, red } = ledge(hurtSelf);
      expect(run(rig, 'mine', { at: '5.125,0.125' })).toEqual([`mine: ${STANDING_ON_IT}`]);
      expect(red.pos.h).toBe(5);
      expect(red.vitals!.health).toBe(100);
    }
  });

  it('chopping the plank under your own feet drops you to the ground; past 3 m it hurts, with hurtSelf on', () => {
    const { rig, red } = ledge(true, B.Planks);
    expect(run(rig, 'chop', { target: '5.125,0.125' }).join('\n')).toMatch(/^chop: You chopped a planks block at [-\d.,]+\. You got a plank \(plank#1\)\. You fell 4 m and got hurt \(-10 health\)\.$/);
    expect(red.pos.h).toBeCloseTo(1, 6);
    expect(red.vitals!.health).toBe(90);
  });

  it('with hurtSelf off the same fall does no harm', () => {
    const { rig, red } = ledge(false, B.Planks);
    run(rig, 'chop', { target: '5.125,0.125' });
    expect(red.pos.h).toBeCloseTo(1, 6);
    expect(red.vitals!.health).toBe(100);
  });

  it('a floor that burns away lets whoever stood on it and what lay on it come down (Task 4.5); past 3 m it hurts', () => {
    const cfg: WorldConfig = { ...fullWorld(1), rules: { hurtSelf: true } };
    const w = flat(cfg);
    const blue = withAgent(w, 'Blue');
    const [i, j] = w.grid.cellOf(5.1, 0.1, 0);
    w.grid.set(i, j, 31, B.Planks);                                    // a plank 4 m up, nothing under it
    w.grid.set(i - 8, j, 16, B.Planks);                                // a plank on the grass, 2 m away
    blue.pos = { x: 5.125, y: 0.125, h: 5 };
    const ball = w.addItem('ball', { x: 3.125, y: 0.125, h: 1.25 });
    const fire = new Fire();
    expect(fire.ignite(w, w.grid.index(i, j, 31), null)).toBe(true);
    expect(fire.ignite(w, w.grid.index(i - 8, j, 16), null)).toBe(true);
    const rng = new Rng(1);
    const fell: Settled[] = [];
    for (let t = 0; t < 61; t += 1) { w.clock.advance(1); fell.push(...fire.step(w, 1, rng, () => {}).fell); }
    expect(blue.pos.h).toBeCloseTo(1, 6);
    expect(ball.pos.h).toBeCloseTo(1, 6);
    expect(blue.vitals!.health).toBe(90);
    expect(fell).toMatchObject([{ agent: { id: blue.id }, dropM: 4, damage: 10 }]);
  });

  it('smash lets whoever stood on the broken block come down too (Task 4.4 note)', () => {
    const probe = flat();
    const [i, j] = probe.grid.cellOf(1.1, 0.1, 0);
    const cell = probe.grid.index(i, j, 16);
    const w = flat(fullWorld(1), [cell]);
    w.grid.data[cell] = B.Planks;
    const rig = makeRig(w);
    const blue = withAgent(w, 'Blue');
    blue.pos = { x: 1.15, y: 0.1, h: 1.25 };
    rig.ctx.agent.pos = { x: 0, y: 0, h: 1 };
    expect(call(rig, 'smash', { target: '1.1,0.1,1.1' })).toMatchObject({ ok: true });
    expect(blue.pos.h).toBeCloseTo(1, 6);
  });
});

describe('who gets the gathering tools', () => {
  const names = (cfg: WorldConfig, agents: 1 | 2) =>
    toolsFor({ ...defaultRunConfig(cfg), agents: ([0, 1] as const).slice(0, agents).map((n) => defaultAgent(n, 'fake', 'm')) }).map((t) => t.name);

  it('chop, mine and dig come with building on, for a lone agent too, and not without it', () => {
    for (const agents of [1, 2] as const) expect(names(fullWorld(1), agents)).toEqual(expect.arrayContaining(['chop', 'dig', 'mine']));
    const off: WorldConfig = { ...fullWorld(1), abilities: { talk: true, buildCraft: false } };
    for (const tool of ['chop', 'dig', 'mine']) expect(names(off, 2)).not.toContain(tool);
  });

  it("say neutrally who learns of it: only for someone else's block or a building's (Ruling DO)", () => {
    for (const t of ALL_TOOLS.filter((d) => ['chop', 'mine', 'dig'].includes(d.name))) {
      // Task 4.12's copy: "the block", so in chop's line "it" can't be read as the tree (its review).
      expect(t.description, t.name).toContain("If the block is someone else's or a building's, its owner and everyone in sight learn of it.");
      expect(t.description, t.name).not.toMatch(/not only yours|crime|illegal|forbidden/i);
    }
  });

  it('are Stage 6 activities', () => {
    const defs = ALL_TOOLS.filter((t) => ['chop', 'mine', 'dig'].includes(t.name));
    expect(defs.map((t) => [t.name, t.stage, t.kind, t.category])).toEqual([
      ['chop', 6, 'activity', 'working'], ['mine', 6, 'activity', 'working'], ['dig', 6, 'activity', 'working'],
    ]);
  });

  it('gives the gathered items real values: logs and planks float, earth and stone sink, and sand and dirt take no "a"', () => {
    for (const k of ['log', 'plank'] as const) expect(ITEM_DEFS[k], k).toMatchObject({ floats: true, small: true });
    for (const k of ['stone_block', 'dirt', 'sand', 'axe'] as const) expect(ITEM_DEFS[k], k).toMatchObject({ floats: false, small: true });
    expect(ITEM_DEFS.log.massKg).toBeGreaterThan(ITEM_DEFS.plank.massKg);
    expect([itemPhrase('sand'), itemPhrase('dirt'), itemPhrase('stone_block')]).toEqual(['sand', 'dirt', 'a stone block']);
  });
});
