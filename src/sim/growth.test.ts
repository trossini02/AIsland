import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { WorldObject } from '../shared/entities';
import { Notebook } from '../agents/notebook';
import { computeBehaviour } from '../run/trackers';
import { performReset } from '../run/lives';
import { restoreWorld, takeSnapshot } from '../run/snapshot';
import { ownerOfCell } from './law/crimes';
import type { RunEventBody } from '../shared/events';
import { GoalTracker } from './goals';
import { GROW_ISLAND_DAYS, stepGrowth } from './growth';
import { Rng } from './rng';
import { makeWorld } from './testing';
import { makeParty, type Party } from './tools/party';
import { TREE_BLOCKS } from './worldgen/structures';

// Task 7.3 (spec §12.3): plant_tree, and saplings that grow into trees (Ruling GD).

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
const saplings = (p: Party): WorldObject[] => [...p.world.objects.values()].filter((o) => o.kind === 'sapling');
/**
 * A lawn on the Full island: the village square, west of its middle, grass all round, nothing within 4 m. Task 3.2 moved it
 * from (0, 20), where world version 2 puts house 5.
 */
const OPEN = { x: -3, y: 15 };

function seeded(p: Party, owner: string | null = 'agent-1'): string {
  const a = p.body('Red');
  const it = p.world.addItem('seed', { ...a.pos });
  it.heldBy = a.id;
  it.owner = owner as typeof it.owner;
  a.inventory.push(it.id);
  return it.id;
}

/** Red plants a sapling at OPEN; the sapling. */
function planted(p: Party): WorldObject {
  p.place('Red', OPEN.x, OPEN.y);
  seeded(p);
  p.decide('Red', [call('plant_tree')]);
  expect(p.tick(10.2).Red).toEqual(['plant_tree: You planted a sapling. It will be a tree in a day.']);
  return saplings(p)[0];
}

describe('plant_tree', () => {
  it('turns a held seed into a sapling of the planter\'s, and counts as planted', () => {
    const p = makeParty(2, makeWorld('full'));
    p.place('Blue', OPEN.x + 6, OPEN.y);
    const s = planted(p);
    expect(s).toMatchObject({ kind: 'sapling', state: { planter: 'agent-1' } });
    expect(s.state.plantedAt).toBeCloseTo(9.9, 6);                     // when the 10 s of planting were up
    expect(Math.hypot(s.pos.x - OPEN.x, s.pos.y - OPEN.y)).toBeLessThan(0.5);
    expect(p.body('Red').inventory).toEqual([]);
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.planted).toBe(1);
    expect(p.obs('Blue')).toMatch(new RegExp(`- ${s.id} \\(sapling\\) \\(Red's\\) \\d+ m west`));
  });

  it('needs a seed of your own, grass or dirt underfoot, and room', () => {
    const p = makeParty(2, makeWorld('full'));
    p.place('Red', OPEN.x, OPEN.y);
    expect(p.call('Red', 'plant_tree')).toEqual({ ok: false, message: 'You need a seed to plant.' });
    seeded(p, 'agent-2');
    expect(p.call('Red', 'plant_tree')).toEqual({ ok: false, message: "The seed is Blue's. You can only use your own." });
    seeded(p);
    p.place('Red', 0, 45);                                             // the south beach
    expect(p.call('Red', 'plant_tree')).toEqual({ ok: false, message: 'Trees only grow in grass or dirt.' });
    const tree = [...p.world.objects.values()].find((o) => o.kind === 'tree')!;
    p.place('Red', tree.pos.x + 2, tree.pos.y);
    expect(p.call('Red', 'plant_tree')).toEqual({ ok: false, message: "There's no room for a tree here." });
    p.place('Red', -17.5, -27.5);                                      // grass beside the onsen's stone rim (building cells)
    expect(p.call('Red', 'plant_tree')).toEqual({ ok: false, message: "There's no room for a tree here." });
    p.place('Red', -4.5, 2);                                           // grass right beside a path
    expect(p.call('Red', 'plant_tree')).toEqual({ ok: false, message: "There's no room for a tree here." });
    p.place('Red', OPEN.x, OPEN.y);
    expect(p.call('Red', 'plant_tree').ok).toBe(true);
  });
});

describe('growth', () => {
  it('tells onGrow of each sapling that grew, so the trees goal counts the ones planted in its life (Task 8.0i)', () => {
    const p = makeParty(1, makeWorld('full'));
    const s = planted(p);
    const w = p.world;
    p.place('Red', OPEN.x + 5, OPEN.y);
    const plantedAt = s.state.plantedAt as number;
    const thisLife = new GoalTracker({ id: 'trees', n: 1, place: null, text: null });
    const later = new GoalTracker({ id: 'trees', n: 1, place: null, text: null }, 2, plantedAt + 1);   // a life that began after the planting
    const said: RunEventBody[] = [];
    const heard: string[] = [];
    w.clock.t = plantedAt + w.clock.dayLengthSec - 1;
    stepGrowth(w, (sapling) => heard.push(sapling.id));
    expect(heard).toEqual([]);
    w.clock.t += 1;
    stepGrowth(w, (sapling) => {
      heard.push(sapling.id);
      thisLife.noteGrown(sapling, (e) => said.push(e));
      later.noteGrown(sapling, (e) => said.push(e));
    });
    expect(heard).toEqual([s.id]);
    expect(said).toEqual([{ type: 'goal', life: 1, action: 'reached', reached: true }]);
  });

  it(`after ${GROW_ISLAND_DAYS} island day the sapling is an oak tree of nature's, at least 3 m taller, that chops like any other`, () => {
    const p = makeParty(1, makeWorld('full'));
    const s = planted(p);
    const w = p.world;
    const before = w.grid.surfaceH(s.pos.x, s.pos.y);
    p.place('Red', OPEN.x + 5, OPEN.y);
    w.clock.t = s.state.plantedAt as number + w.clock.dayLengthSec - 1;
    expect(stepGrowth(w)).toEqual([]);
    expect(w.objects.get(s.id)).toBe(s);
    w.clock.t += 1;
    const [tree] = stepGrowth(w);
    expect(w.objects.has(s.id)).toBe(false);
    expect(tree).toMatchObject({ kind: 'tree', name: 'oak tree', state: { kind: 'oak', grown: true } });
    expect(w.grid.surfaceH(tree.pos.x, tree.pos.y)).toBeGreaterThanOrEqual(before + 3);
    const cells = tree.state.cells as number[];
    expect(cells.length).toBeGreaterThan(40);
    for (const c of cells) {
      expect(TREE_BLOCKS.has(w.grid.data[c])).toBe(true);
      expect(w.edits.get(c)).toBe(w.grid.data[c]);                   // block edits: saved, sent to the view and replayed
      expect(ownerOfCell(w, c)).toBe('nature');
    }
    p.place('Red', tree.pos.x + 1.5, tree.pos.y);
    p.decide('Red', [call('chop', { target: tree.id })]);
    expect(p.tick(62).Red.at(-1)).toMatch(new RegExp(`^chop: You chopped down the oak tree \\(${tree.id}\\)\\. You got a log \\(`));
    expect(cells.every((c) => w.grid.data[c] === B.Air)).toBe(true);
    expect(p.events.filter((e) => e.type === 'crime')).toEqual([]);
  });

  it('waits while an agent or an item is in the way', () => {
    const p = makeParty(1, makeWorld('full'));
    const s = planted(p);
    const w = p.world;
    w.clock.t += w.clock.dayLengthSec;
    expect(stepGrowth(w)).toEqual([]);                                  // Red still stands on it
    p.place('Red', OPEN.x + 5, OPEN.y);
    const stone = w.addItem('stone', { x: s.pos.x, y: s.pos.y, h: w.restingHeight(s.pos.x, s.pos.y) });
    expect(stepGrowth(w)).toEqual([]);
    w.removeItem(stone.id);
    expect(stepGrowth(w).map((o) => o.kind)).toEqual(['tree']);
  });

  it('a sapling is its planter\'s: another agent smashing or digging it out is vandalism', () => {
    const p = makeParty(2, makeWorld('full'));
    const s = planted(p);
    p.place('Blue', s.pos.x + 1, s.pos.y);
    const smashed = p.call('Blue', 'smash', { target: s.id });
    expect(smashed).toEqual({ ok: true, message: `You smashed Red's sapling (${s.id}).` });
    expect(p.world.objects.has(s.id)).toBe(false);
    expect(p.events.filter((e) => e.type === 'crime')).toEqual([expect.objectContaining({ kind: 'vandalism', offender: 'agent-2', victim: 'agent-1' })]);
    p.place('Red', OPEN.x, OPEN.y);
    const again = (() => { seeded(p); p.decide('Red', [call('plant_tree')]); p.tick(10.2); return saplings(p)[0]; })();
    p.place('Red', OPEN.x + 4, OPEN.y);
    p.decide('Blue', [call('dig', { at: `${again.pos.x - 0.125},${again.pos.y - 0.125}` })]);
    expect(p.tick(12).Blue.at(-1)).toMatch(new RegExp(`You dug up Red's sapling \\(${again.id}\\)\\.$`));
    expect(p.world.objects.has(again.id)).toBe(false);
    expect(p.events.filter((e) => e.type === 'crime')).toHaveLength(2);
  });
});

describe('resume (Ruling GD)', () => {
  const run: RunConfig = { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'm')], dayLengthMinutes: 60 };
  const snap = (p: Party) => takeSnapshot({ world: p.world, notebooks: new Map([['agent-1' as const, new Notebook()]]), minds: new Map(), life: 1, rng: new Rng(1), nextDecisionT: 0 });

  it('a sapling survives a snapshot round-trip and still grows on time', () => {
    const p = makeParty(1, makeWorld('full'));
    const s = planted(p);
    p.place('Red', OPEN.x + 5, OPEN.y);
    const back = restoreWorld(run, snap(p));
    expect(back.objects.get(s.id)).toEqual(s);
    back.clock.t = s.state.plantedAt as number + back.clock.dayLengthSec - 1;
    expect(stepGrowth(back)).toEqual([]);
    back.clock.t += 1;
    expect(stepGrowth(back).map((o) => o.kind)).toEqual(['tree']);
  });

  it('saplings and grown trees go with the island: a reset keeps them only with "changes to the island" kept', () => {
    for (const islandChanges of [true, false]) {
      const p = makeParty(1, makeWorld('full'));
      const s = planted(p);
      const cfg: RunConfig = { ...run, keepAcrossResets: { islandChanges, belongings: false } };
      const { world } = performReset({ world: p.world, cfg, notebooks: new Map(), queues: new Map(), life: 1, emit: () => {} });
      expect(world.objects.get(s.id)?.kind ?? null, `islandChanges ${islandChanges}`).toBe(islandChanges ? 'sapling' : null);
    }
  });

  it('a grown tree keeps its cells through a snapshot and is chopped whole after a resume', () => {
    const p = makeParty(1, makeWorld('full'));
    const s = planted(p);
    p.place('Red', OPEN.x + 5, OPEN.y);
    p.world.clock.t += p.world.clock.dayLengthSec;
    const [tree] = stepGrowth(p.world);
    const cells = [...(tree.state.cells as number[])];
    const saved = snap(p);
    expect(saved.objects.find((o) => o.id === tree.id)!.state.cells).toEqual(cells);
    expect(saved.objects.filter((o) => o.kind === 'tree' && o.id !== tree.id).every((o) => !('cells' in o.state))).toBe(true);   // Ruling FI
    const back = restoreWorld(run, saved);
    expect(back.objects.get(tree.id)!.state.cells).toEqual(cells);
    const q = makeParty(1, back);
    q.place('Red', tree.pos.x + 1.5, tree.pos.y);
    q.decide('Red', [call('chop', { target: tree.id })]);
    q.tick(62);
    expect(cells.every((c) => back.grid.data[c] === B.Air)).toBe(true);
    expect(back.objects.has(tree.id)).toBe(false);
    expect(s.id).not.toBe(tree.id);
  });
});
