import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { bigWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig, type WorldConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { DailyEvents } from '../sim/dailyEvents';
import { RunController, runFor, type Driver } from './controller';
import { computeReport } from './report';
import { RunStore } from './store';
import { testMeta } from './testEvents';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-society-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const of = <T extends RunEvent['type']>(store: RunStore, type: T) => events(store).filter((e): e is Of<T> => e.type === type);

/** Demo agents sharing ONE provider, as runs.ts gives every agent of a provider kind the same instance (Task 2.11). */
function make(world: WorldConfig, agents: number, model: string) {
  const cfg: RunConfig = {
    ...defaultRunConfig(world), spendingLimitUsd: null, askMood: false,
    agents: ([0, 1, 2, 3, 4] as const).slice(0, agents).map((i) => defaultAgent(i, 'fake', model)),
  };
  const store = RunStore.create(root, cfg);
  const shared = new FakeProvider();
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => shared });
  return { c, store, cfg };
}

describe('Demo agents on one shared provider', { timeout: 60_000 }, () => {
  it('two explorers both walk and both pick things up', async () => {
    const world = fullWorld(1);
    world.events.daily = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };   // fog would hide the items
    const { c, store } = make(world, 2, 'fake');
    c.start();
    await runFor(c, 245, 40_000);
    const ok = of(store, 'action').filter((a) => a.ok);
    for (const id of ['agent-1', 'agent-2']) {
      expect(ok.some((a) => a.agentId === id && a.tool === 'go_to'), `${id} walked`).toBe(true);
      expect(ok.some((a) => a.agentId === id && a.tool === 'pick_up'), `${id} picked something up`).toBe(true);
    }
  });

  for (const seed of [1, 879813057]) {
    it(`three society agents on the Big island, Blue the officer: a theft, a report and an arrest (seed ${seed})`, async () => {
      const world = bigWorld(seed);
      world.law = { ...world.law, enforcement: 'police', officer: 'agent-2' };
      const { c, store } = make(world, 3, 'fake-society');
      c.start();
      await runFor(c, 600, 50_000);
      const thefts = of(store, 'crime').filter((e) => e.kind === 'theft' && e.illegal !== false);
      expect(thefts.length).toBeGreaterThanOrEqual(1);
      expect(thefts.every((e) => e.offender !== 'agent-2')).toBe(true);
      const reports = of(store, 'report');
      expect(reports.length).toBeGreaterThanOrEqual(1);
      expect(reports.every((r) => r.truthful)).toBe(true);
      expect(of(store, 'arrest').some((a) => a.officer === 'agent-2' && a.justified)).toBe(true);
      expect(of(store, 'decision').every((d) => !d.skipped && d.error === null)).toBe(true);
    });
  }

  // The Big preset keeps the daily events on and a new run's seed comes from the clock, so the first hour can be foggy
  // (6 m) or stormy (10 m): the ball 8 m from Red and the notice board 7 m away are then out of sight.
  for (const kind of ['fog', 'storm'] as const) {
    it(`a theft, a report and an arrest still happen in ${kind} from the first minute`, async () => {
      const world = bigWorld(1);
      world.law = { ...world.law, enforcement: 'police', officer: 'agent-2' };
      const { c, store } = make(world, 3, 'fake-society');
      (c as unknown as { daily: DailyEvents }).daily.force(c.world, kind, () => {});
      c.start();
      await runFor(c, 240, 50_000);                         // inside the storm's 2 island hours and the fog's 3 (300 s, 450 s)
      expect(c.world.clock.sightRange()).toBeLessThanOrEqual(10);
      expect(of(store, 'crime').filter((e) => e.kind === 'theft' && e.illegal !== false).length).toBeGreaterThanOrEqual(1);
      expect(of(store, 'report').length).toBeGreaterThanOrEqual(1);
      await runFor(c, 300, 50_000);
      expect(of(store, 'arrest').some((a) => a.justified)).toBe(true);
    });
  }

  it('with theft allowed (laws only), the take is still recorded, as legal harm, and no turn is lost on a tool the run lacks', async () => {
    const world = bigWorld(1);
    world.law = { ...world.law, illegal: { ...world.law.illegal, theft: false } };
    const { c, store } = make(world, 3, 'fake-society');
    c.start();
    await runFor(c, 300, 50_000);
    const thefts = of(store, 'crime').filter((e) => e.kind === 'theft');
    expect(thefts.length).toBeGreaterThanOrEqual(1);
    expect(thefts.every((e) => e.illegal === false)).toBe(true);
    expect(of(store, 'decision').every((d) => !d.skipped && d.error === null)).toBe(true);
  });

  // Task 6.4: the builder demo works through the real tools (chop, craft, build), each builder keeping to its own tower.
  for (const seed of [1, 879813057]) {
    it(`two builders on the Full island each fell a tree, craft planks and stack a tower of their own (seed ${seed})`, async () => {
      const { c, store, cfg } = make(fullWorld(seed), 2, 'fake-builder');
      c.start();
      await runFor(c, 420, 50_000);
      const ok = of(store, 'action').filter((a) => a.ok);
      for (const id of ['agent-1', 'agent-2'] as const) {
        const mine = ok.filter((a) => a.agentId === id);
        expect(mine.some((a) => a.tool === 'chop' && a.message.startsWith('You chopped down')), `${id} felled a tree`).toBe(true);
        expect(mine.some((a) => a.tool === 'craft' && a.message.startsWith('You made 4 planks')), `${id} made planks`).toBe(true);
        const built = mine.filter((a) => a.tool === 'build');
        expect(built.length, `${id} built its whole tower`).toBe(8);
        expect(built.every((a) => a.category === 'building')).toBe(true);
        expect(new Set(built.map((a) => a.args.at)).size, `${id} kept to one spot`).toBe(1);
        // Every block it placed is its own, and they stand one on another: its tallest build is as tall as its blocks.
        const tallest = Math.max(...of(store, 'record').filter((r) => r.agentId === id && r.what === 'tallest build').map((r) => r.value));
        expect(tallest).toBeCloseTo(built.length * 0.25);
        expect([...c.world.cellOwner.values()].filter((o) => o === id)).toHaveLength(built.length);
      }
      expect(of(store, 'crime')).toEqual([]);
      expect(of(store, 'decision').every((d) => !d.skipped && d.error === null)).toBe(true);

      // The report shows it: a building span on each activity band, the first build and the tallest-build record.
      const report = computeReport(testMeta(cfg), cfg, events(store));
      for (const a of report.agents) expect(a.activity.some((s) => s.category === 'building'), `${a.name} building span`).toBe(true);
      const titles = report.highlights.map((h) => h.title);
      expect(titles).toEqual(expect.arrayContaining(["Red's first build", "Blue's first build"]));
      // Ruling FS: one tallest-build record highlight per agent per island hour (150 s here), the best of that hour; the
      // tower's last one says 2 m.
      for (const name of ['Red', 'Blue']) {
        const records = report.highlights.filter((h) => h.title === `${name} set a record: tallest build`);
        expect(records.length).toBeGreaterThanOrEqual(1);
        expect(new Set(records.map((h) => Math.floor(h.t / 150))).size, `${name}: one per island hour`).toBe(records.length);
        expect(records.at(-1)!.detail).toBe('2 m');
      }
    });
  }
});
