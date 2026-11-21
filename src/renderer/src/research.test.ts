import { describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../../shared/config';
import { PROVIDER_DEFAULTS } from '../../shared/sampling';
import { agentNotes, dropAgentSampling, setAgentSampling, setFormatTrial, setSampling } from './research';
import { removeAgent } from './screens/setupModel';

const setup = (): RunConfig => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'openai', 'o3'), defaultAgent(1, 'ollama', 'qwen3')] });

// R-C1: New run's Research settings change the setup's research block only, and leave a setup with none as it was.
describe('the research settings of a new setup', () => {
  it('a setup with none gets the block once one is set, and loses it once all are back to their defaults', () => {
    const one = setSampling(setup(), 'temperature', 0.5);
    expect(one.research?.sampling).toEqual({ ...PROVIDER_DEFAULTS, temperature: 0.5 });
    expect(setSampling(one, 'temperature', null)).not.toHaveProperty('research');
  });

  it('an agent gets its own settings from the run\'s, and goes back to the run\'s', () => {
    const run = setSampling(setup(), 'seed', 9);
    const own = setAgentSampling(run, 'agent-2', 'temperature', 1.1);
    expect(own.research?.agents['agent-2']).toEqual({ ...PROVIDER_DEFAULTS, seed: 9, temperature: 1.1 });
    expect(dropAgentSampling(own, 'agent-2').research?.agents).toEqual({});
  });

  it('an agent taken out takes its own settings with it', () => {
    const own = setAgentSampling(setup(), 'agent-2', 'temperature', 1.1);
    expect(removeAgent(own, 'agent-2')).not.toHaveProperty('research');
  });

  it('the answer format trial is on unless switched off (R-I1)', () => {
    expect(setFormatTrial(setup(), false).research?.formatTrial).toBe(false);
    expect(setFormatTrial(setFormatTrial(setup(), false), true)).not.toHaveProperty('research');
  });

  it('says for each agent what its model will not take, before the run starts', () => {
    const notes = agentNotes(setSampling(setSampling(setup(), 'temperature', 0.5), 'seed', 3));
    expect(notes['agent-1'].map((n) => n.setting)).toEqual(['temperature', 'seed', 'thinking']);
    expect(notes['agent-2']).toEqual([]);
  });
});

// R-I9, R-I10: the island seed is the owner's to see, copy, set and draw anew; the slot shuffle is one switch.
describe('seeds and slots in a new setup', () => {
  it('sets the island seed, and a new seed is a whole number in range', async () => {
    const { newSeed, setWorldSeed } = await import('./research');
    expect(setWorldSeed(setup(), 12345).world.seed).toBe(12345);
    for (let i = 0; i < 20; i++) {
      const s = newSeed();
      expect(Number.isInteger(s) && s >= 0 && s < 1e9).toBe(true);
    }
  });

  it('the run seed is the island seed until set, and then its own (review I4)', async () => {
    const { setRunSeed, setWorldSeed } = await import('./research');
    const { runSeedOf } = await import('../../shared/config');
    expect(runSeedOf(setWorldSeed(setup(), 12))).toBe(12);
    expect(runSeedOf(setWorldSeed(setRunSeed(setup(), 99), 12))).toBe(99);
  });

  it('the slot shuffle is off unless switched on, and on it keeps the block', async () => {
    const { setShuffleSlots } = await import('./research');
    expect(setShuffleSlots(setup(), true).research?.shuffleSlots).toBe(true);
    expect(setShuffleSlots(setShuffleSlots(setup(), true), false)).not.toHaveProperty('research');
  });
});
