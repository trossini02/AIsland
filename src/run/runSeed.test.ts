import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { RUN_SEED_PROBLEM, defaultAgent, defaultRunConfig, fullWorld, runSeedOf, validateRunConfig, type RunConfig } from '../shared/config';
import { PROVIDER_DEFAULTS } from '../shared/sampling';
import { shuffledSlots } from '../shared/slots';
import { RunController, runFor, type Driver } from './controller';
import { readProvenance } from './provenance';
import { RunStore } from './store';

/**
 * Review I4 (research audit R-I10): two seeds. The island seed builds the island only; the run seed draws the order of
 * turns, chance events (fire, zombies, daily events, tools' chance) and the slot shuffle. A run that sets none, as every run
 * saved before it, has the island seed as its run seed, so it runs exactly as before.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-runseed-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const setup = (runSeed?: number): RunConfig => ({
  ...defaultRunConfig(fullWorld(5)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake'), defaultAgent(2, 'fake', 'fake')],
  dayLengthMinutes: 30, spendingLimitUsd: null, interview: { atEnd: false, custom: [] }, ...(runSeed === undefined ? {} : { runSeed }),
});

/** The run's events (without wall-clock times) after 400 run-seconds. */
async function eventsOf(cfg: RunConfig): Promise<string> {
  const store = RunStore.create(root, cfg);
  const c = new RunController(store.config, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider() });
  c.start();
  await runFor(c, 400, 60_000);
  await c.stop();
  // The first event holds the setup itself, which names a run seed set equal to the island's: everything after it is compared.
  return store.readEvents().map((e) => JSON.stringify(e.type === 'run_started' ? { ...e, config: null } : e)).join('\n');
}

describe('the run seed (review I4)', () => {
  it('is the island seed unless set', () => {
    expect(runSeedOf(setup())).toBe(5);
    expect(runSeedOf(setup(77))).toBe(77);
  });

  it('a run that sets none runs exactly as one whose run seed is its island seed; another run seed, another run', { timeout: 120_000 }, async () => {
    const plain = await eventsOf(setup());
    expect(await eventsOf(setup(5))).toBe(plain);
    expect(await eventsOf(setup(6))).not.toBe(plain);
  });

  it('is recorded in provenance.json, and must be a whole number', () => {
    const store = RunStore.create(root, setup(77));
    expect(readProvenance(store.dir)).toMatchObject({ worldSeed: 5, runSeed: 77 });
    expect(validateRunConfig({ ...setup(), runSeed: 1.5 })).toContain(RUN_SEED_PROBLEM);
    expect(validateRunConfig(setup(77))).not.toContain(RUN_SEED_PROBLEM);
  });

  it('draws the slot shuffle: another run seed on the same island, another draw; another island, the same draw', () => {
    const shuffling = (world: number, runSeed?: number): string[] => shuffledSlots({
      ...setup(runSeed), world: fullWorld(world),
      agents: ['fake', 'fake-market', 'fake-villager', 'fake-builder', 'fake-owner'].map((m, i) => defaultAgent(i as 0, 'fake', m)),
      research: { sampling: PROVIDER_DEFAULTS, agents: {}, shuffleSlots: true, formatTrial: true },
    }).agents.map((a) => a.model);
    expect(shuffling(5, 1)).toEqual(shuffling(9, 1));
    expect(new Set([1, 2, 3, 4, 5].map((s) => shuffling(5, s).join())).size).toBeGreaterThan(2);
    expect(shuffling(5)).toEqual(shuffling(9, 5));             // none set: the island seed's draw, as before
  });
});

describe('runs.csv run_seed (review I4)', () => {
  it('is the run seed, the island seed when none was set', async () => {
    const { exportForAnalysis } = await import('./export');
    const a = RunStore.create(root, { ...setup(), name: 'A' });
    const b = RunStore.create(root, { ...setup(77), name: 'B' });
    for (const s of [a, b]) s.updateMeta({ status: 'stopped', simSeconds: 10 });
    const out = path.join(root, 'out');
    exportForAnalysis([a, b], out);
    const [head, ...rows] = fs.readFileSync(path.join(out, 'runs.csv'), 'utf8').slice(1).split('\r\n').filter(Boolean);
    const col = (r: string, name: string): string => r.split(',')[head.split(',').indexOf(name)];
    expect(rows.map((r) => [col(r, 'world_seed'), col(r, 'run_seed')]).sort()).toEqual([['5', '5'], ['5', '77']]);
  });
});
