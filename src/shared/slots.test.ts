import { describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from './config';
import { PROVIDER_DEFAULTS } from './sampling';
import { shuffledSlots, unshuffledSlots } from './slots';

// R-I9 (research audit): a slot (name, colour, home, start spot) must not be tied to a model. "Shuffle agent slots" moves
// the models between the slots, drawn from the island seed, and the run keeps where each model was set up.
const MODELS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
const setup = (seed: number, shuffle = true): RunConfig => ({
  ...defaultRunConfig(fullWorld(seed)),
  agents: MODELS.map((m, i) => ({ ...defaultAgent(i as 0, 'ollama', m), prompt: `prompt ${i + 1}` })),
  research: {
    sampling: PROVIDER_DEFAULTS, agents: { 'agent-1': { ...PROVIDER_DEFAULTS, temperature: 0.1 } }, shuffleSlots: shuffle, formatTrial: true,
  },
});
const models = (c: RunConfig): string[] => c.agents.map((a) => a.model);

describe('shuffledSlots', () => {
  it('moves only the models (and their own sampling), from the island seed, and records where each came from', () => {
    const c = shuffledSlots(setup(7));
    expect([...models(c)].sort()).toEqual([...MODELS].sort());
    expect(models(c)).not.toEqual(MODELS);
    expect(c.agents.map((a) => [a.id, a.name, a.prompt])).toEqual(setup(7).agents.map((a) => [a.id, a.name, a.prompt]));
    const slots = c.research!.slots!;
    for (const a of c.agents) expect(a.model).toBe(MODELS[Number(slots[a.id]!.slice(6)) - 1]);
    // agent-1's own temperature went with alpha's model, to the slot alpha now has.
    const alphaSlot = c.agents.find((a) => a.model === 'alpha')!.id;
    expect(c.research!.agents).toEqual({ [alphaSlot]: { ...PROVIDER_DEFAULTS, temperature: 0.1 } });
  });

  it('is the same for the same seed, differs for others, and leaves a setup without the switch alone', () => {
    expect(shuffledSlots(setup(7))).toEqual(shuffledSlots(setup(7)));
    const orders = new Set([1, 2, 3, 4, 5, 6].map((s) => models(shuffledSlots(setup(s))).join()));
    expect(orders.size).toBeGreaterThan(3);
    expect(shuffledSlots(setup(7, false))).toEqual(setup(7, false));
  });

  it('never shuffles twice: a setup already shuffled stays as it is', () => {
    const once = shuffledSlots(setup(7));
    expect(shuffledSlots(once)).toEqual(once);
  });
});

describe('unshuffledSlots', () => {
  it('gives back the setup as it was set up, so "Run again" shuffles it the same way from the same seed', () => {
    const once = shuffledSlots(setup(7));
    expect(unshuffledSlots(once)).toEqual(setup(7));
    expect(shuffledSlots(unshuffledSlots(once))).toEqual(once);
    expect(unshuffledSlots(setup(7, false))).toEqual(setup(7, false));
  });
});
