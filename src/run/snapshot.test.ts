import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { bigWorld, defaultRunConfig, fullWorld } from '../shared/config';
import type { WorldObject } from '../shared/entities';
import { Notebook } from '../agents/notebook';
import { Rng } from '../sim/rng';
import { makeWorld, withAgent } from '../sim/testing';
import { ALL_TOOLS } from '../sim/tools';
import { makeRig, stepUntilIdle } from '../sim/tools/testkit';
import { World } from '../sim/world';
import { generateWorld } from '../sim/worldgen';
import { restoreWorld, takeSnapshot } from './snapshot';
import type { Snapshot } from './snapshot';

const isTree = (o: WorldObject): boolean => o.kind === 'tree' || o.kind === 'palm';
const snapOf = (w: World): Snapshot =>
  JSON.parse(JSON.stringify(takeSnapshot({ world: w, notebooks: new Map(), minds: new Map(), life: 1, rng: new Rng(1), nextDecisionT: 0 }))) as Snapshot;

describe('snapshot', () => {
  it('keeps what an agent wears', () => {
    const cfg = defaultRunConfig(fullWorld(1));
    const w = makeWorld('full', cfg.dayLengthMinutes * 60);
    const agent = withAgent(w, 'Red');
    const shoes = w.addItem('running_shoes', { x: 1, y: 1, h: 1 });
    shoes.heldBy = agent.id;
    agent.wearing.push(shoes.id);
    const snap = takeSnapshot({ world: w, notebooks: new Map([[agent.id, new Notebook('')]]), minds: new Map(), life: 1, rng: new Rng(1), nextDecisionT: 0 });
    const r = restoreWorld(cfg, JSON.parse(JSON.stringify(snap)) as Snapshot);
    expect(r.agents.get(agent.id)?.wearing).toEqual([shoes.id]);
  });

  it('round-trips edits, items, objects, agents, counters and the clock', () => {
    const cfg = defaultRunConfig(fullWorld(1));
    const w = makeWorld('full', cfg.dayLengthMinutes * 60);
    const agent = withAgent(w, 'Red');
    w.setBlock(10, 10, 10, 3);
    w.setBlock(11, 10, 10, 4);
    const stick = w.addItem('stick', { x: 1, y: 1, h: 1 });
    stick.heldBy = agent.id;
    stick.owner = agent.id;
    agent.inventory.push(stick.id);
    w.addObject('sign', 'sign', { x: 2, y: 2, h: 1 }, 0.5, { text: 'hello' });
    w.clock.t = 1234;

    const notebooks = new Map([[agent.id, new Notebook('my secret')]]);
    const snap = takeSnapshot({ world: w, notebooks, minds: new Map(), life: 2, rng: new Rng(7), nextDecisionT: 1260 });
    const back: Snapshot = JSON.parse(JSON.stringify(snap));
    const r = restoreWorld(cfg, back);

    expect([...r.edits]).toEqual([...w.edits]);
    expect([...r.items]).toEqual([...w.items]);
    expect([...r.objects]).toEqual([...w.objects]);
    expect([...r.agents]).toEqual([...w.agents]);
    expect(r.idCounters).toEqual(w.idCounters);
    expect(r.t).toBe(1234);
    expect(r.clock.dayLengthSec).toBe(3600);
    expect(r.grid.get(10, 10, 10)).toBe(3);
    expect(back.notebooks[agent.id]).toBe('my secret');
    expect(back.life).toBe(2);
    expect(back.rngState).toBe(7);
    expect(back.nextDecisionT).toBe(1260);
  });

  it("keeps whose each built block is (World.cellOwner, Ruling AV); a snapshot from before Task 6.3 has nobody's", () => {
    const cfg = defaultRunConfig(fullWorld(1));
    const w = makeWorld('full', cfg.dayLengthMinutes * 60);
    w.setBlock(10, 10, 40, B.Planks, 'agent-2');
    w.setBlock(11, 10, 40, B.Dirt);
    const cell = w.grid.index(10, 10, 40);
    const snap = snapOf(w);
    expect(snap.cellOwner).toEqual([[cell, 'agent-2']]);
    const r = restoreWorld(cfg, snap);
    expect([...r.cellOwner]).toEqual([[cell, 'agent-2']]);
    expect(r.grid.data[cell]).toBe(B.Planks);
    delete snap.cellOwner;
    expect(restoreWorld(cfg, snap).cellOwner.size).toBe(0);
  });

  it("keeps no tree's cells (Ruling FI): a Big snapshot's objects are back near their old size", () => {
    const cfg = bigWorld(1);
    const w = new World(cfg, generateWorld(cfg), 3600);
    const snap = snapOf(w);
    expect(snap.objects.filter(isTree).length).toBeGreaterThan(250);
    for (const o of snap.objects.filter(isTree)) expect(o.state.cells, o.id).toBeUndefined();
    expect(snap.objects.filter((o) => o.kind === 'bed').every((o) => Array.isArray(o.state.cells))).toBe(true);   // other objects keep theirs
    expect(JSON.stringify(snap.objects).length).toBeLessThan(150_000);
    expect(w.objects.get('tree#1')!.state.cells).toBeDefined();                // the live world keeps them
  }, 30_000);

  it('rebuilds tree cells from the island on restore, without what was chopped or burned (Ruling FI)', () => {
    const cfg = defaultRunConfig(fullWorld(1));
    const w = makeWorld('full', cfg.dayLengthMinutes * 60);
    const rig = makeRig(w);
    const [chopped, burned, kept] = [...w.objects.values()].filter((o) => o.kind === 'tree' && !w.isWater(o.pos.x + 1, o.pos.y));
    const burnedCells = [...(burned.state.cells as number[])];
    const keptCells = [...(kept.state.cells as number[])];
    rig.ctx.agent.pos = { x: chopped.pos.x + 1, y: chopped.pos.y, h: w.grid.standH(chopped.pos.x + 1, chopped.pos.y) };
    rig.q.accept(rig.ctx, [{ tool: 'chop', args: { target: chopped.id } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 70);
    expect(w.objects.has(chopped.id)).toBe(false);
    const leaves = burnedCells.filter((c) => w.grid.data[c] !== B.Log).slice(0, 20);
    for (const c of leaves) w.setBlock(...w.grid.fromIndex(c), B.Air);   // what a fire's burn-out does
    const r = restoreWorld(cfg, snapOf(w));
    expect(r.objects.has(chopped.id)).toBe(false);
    expect(r.objects.get(burned.id)!.state.cells).toEqual(burnedCells.filter((c) => !leaves.includes(c)));
    expect(r.objects.get(kept.id)!.state.cells).toEqual(keptCells);
    const wood = (c: number) => [B.Log, B.Cloth, B.Leaves, B.Bush, B.PalmLeaves].includes(w.grid.data[c] as never);
    for (const o of [...r.objects.values()].filter(isTree)) expect(o.state.cells, o.id).toEqual((w.objects.get(o.id)!.state.cells as number[]).filter(wood));
  });

  it('gives trees saved before Task 6.1 their cells back from the island they grew on', () => {
    const cfg = defaultRunConfig(fullWorld(1));
    const w = makeWorld('full', cfg.dayLengthMinutes * 60);
    const snap: Snapshot = JSON.parse(JSON.stringify(takeSnapshot({ world: w, notebooks: new Map(), minds: new Map(), life: 1, rng: new Rng(1), nextDecisionT: 0 })));
    for (const o of snap.objects) if (o.kind === 'tree' || o.kind === 'palm') delete o.state.cells;
    const r = restoreWorld(cfg, snap);
    const trees = [...r.objects.values()].filter((o) => o.kind === 'tree' || o.kind === 'palm');
    expect(trees.length).toBeGreaterThan(70);
    for (const t of trees) expect(t.state.cells, t.id).toEqual(w.objects.get(t.id)!.state.cells);
  });
});
