import { describe, expect, it } from 'vitest';
import type { RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { PROVIDER_DEFAULTS } from '../shared/sampling';
import { aggregateModels } from './models';
import { buildSummary, setupOf, STATS_VERSION } from './summary';
import { decision, testConfig, testMeta } from './testEvents';

/**
 * R-I8 (research audit): the setup that keeps unlike runs apart ("Split by setup", runs.csv setup_key) has the app version,
 * the rules version, the instructions the agents were really sent and the research settings in it, but no seed: replicates
 * that differ only in their seeds pool.
 */
const prompt = (system: string): RunEvent[] => [
  { t: 0, type: 'prompt', agentId: 'agent-1', system, toolNames: ['wait'] },
  { t: 0, type: 'prompt', agentId: 'agent-2', system: `${system} (2)`, toolNames: ['wait'] },
];
const research = (over: Partial<NonNullable<RunConfig['research']>> = {}): NonNullable<RunConfig['research']> => ({
  sampling: { ...PROVIDER_DEFAULTS }, agents: {}, shuffleSlots: false, formatTrial: true, ...over,
});

describe('the setup key (R-I8)', () => {
  const base = setupOf(testConfig(), { appVersion: '0.1.0', events: prompt('You are Red.') });

  it('has the app version, the rules version, the instructions sent and the research settings', () => {
    expect(base).toMatchObject({ appVersion: '0.1.0', rulesVersion: testConfig().rulesVersion });
    expect(base.instructions).toMatch(/^[0-9a-f]{8}$/);
    expect(base.research).toMatch(/^[0-9a-f]{8}$/);
    expect(setupOf(testConfig(), { appVersion: '0.2.0', events: prompt('You are Red.') }).appVersion).toBe('0.2.0');
    expect(setupOf({ ...testConfig(), rulesVersion: 3 }, { appVersion: '0.1.0', events: prompt('You are Red.') }).rulesVersion).toBe(3);
    expect(setupOf(testConfig(), { appVersion: '0.1.0', events: prompt('You are Red, newer words.') }).instructions).not.toBe(base.instructions);
    const sampled = { ...testConfig(), research: research({ sampling: { ...PROVIDER_DEFAULTS, temperature: 0.5 } }) };
    expect(setupOf(sampled, { appVersion: '0.1.0', events: prompt('You are Red.') }).research).not.toBe(base.research);
  });

  it('leaves the seeds out: another island seed or model seed value is the same setup, a model seed sent or not is not', () => {
    const seeded = (seed: number): RunConfig => ({ ...testConfig(), research: research({ sampling: { ...PROVIDER_DEFAULTS, seed } }) });
    const at = (c: RunConfig) => setupOf(c, { appVersion: '0.1.0', events: prompt('You are Red.') });
    expect(at(seeded(1))).toEqual(at(seeded(2)));
    expect(at(seeded(1)).research).not.toBe(base.research);
    expect(at({ ...testConfig(), world: { ...testConfig().world, seed: 999 } })).toEqual(base);
  });

  it('a run without prompt events or provenance has them as unknown (null), never a guess', () => {
    expect(setupOf(testConfig())).toMatchObject({ appVersion: null, instructions: null });
  });

  it('"Split by setup" keeps runs of two app versions apart, and saved summaries without it are rebuilt', () => {
    const events = [...prompt('You are Red.'), decision(0, 'agent-1')];
    const a = buildSummary(testMeta(), testConfig(), events, '0.1.0');
    const b = buildSummary({ ...testMeta(), id: 'run-2' }, testConfig(), events, '0.2.0');
    expect(aggregateModels([a, b], { bySetup: true }).filter((r) => r.model === 'x/y')).toHaveLength(2);
    expect(aggregateModels([a, b], {}).find((r) => r.model === 'x/y')?.mixed).toContain('app version');
    expect(STATS_VERSION).toBeGreaterThanOrEqual(4);
  });
});

// Review: the instructions fingerprint pools replicates only if what agents are sent never depends on the island seed.
describe('the system prompts do not depend on the island seed', () => {
  it('on the Classic, Full and Big islands, with a home per agent', async () => {
    const { systemPromptFor } = await import('../agents/prompt');
    const { toolsFor } = await import('../sim/tools');
    const { bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, withCurrentVersions } = await import('../shared/config');
    for (const world of [classicWorld, fullWorld, bigWorld]) {
      const at = (seed: number): string[] => {
        const cfg = withCurrentVersions({ ...defaultRunConfig(world(seed)), agents: [0, 1, 2].map((i) => defaultAgent(i as 0, 'fake', 'fake')) });
        return cfg.agents.map((a) => systemPromptFor(cfg, a, toolsFor(cfg, a.id)));
      };
      expect(at(1)).toEqual(at(987654));
    }
  });
});

describe('an agent\'s own sampling equal to the run\'s is no own sampling (review M7)', () => {
  it('leaves the research fingerprint as it is', () => {
    const run = { ...PROVIDER_DEFAULTS, temperature: 0.5 };
    const at = (agents: NonNullable<RunConfig['research']>['agents']) => setupOf({ ...testConfig(), research: research({ sampling: run, agents }) }).research;
    expect(at({ 'agent-1': run })).toBe(at({}));
    expect(at({ 'agent-1': { ...run, temperature: 0.7 } })).not.toBe(at({}));
  });
});
