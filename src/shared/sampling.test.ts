import { describe, expect, it } from 'vitest';
import {
  PROVIDER_DEFAULTS, notesText, researchOf, researchSaved, samplingFor, samplingPlan, validateResearch, type SamplingSettings,
} from './sampling';
import { THINKING_STAYS_ON } from './thinking';

const ask = (over: Partial<SamplingSettings> = {}): SamplingSettings => ({ ...PROVIDER_DEFAULTS, ...over });
const ALL = ask({ temperature: 0.7, topP: 0.9, seed: 42 });

// R-C1 (research audit): every model can be asked for the same sampling settings; each request sends what its provider and
// model take, and says of every other one that it was not sent, and why, so nothing is dropped without a word.
describe('samplingPlan', () => {
  it('sends nothing and notes nothing when nothing is asked (provider defaults, as before)', () => {
    for (const [p, m] of [['openai', 'gpt-4.1'], ['anthropic', 'claude-sonnet-4-6'], ['ollama', 'qwen3'], ['openrouter', 'google/gemini-3-pro'], ['fake', 'fake']] as const) {
      expect(samplingPlan(p, m, 'off', PROVIDER_DEFAULTS)).toEqual({ send: {}, notes: [] });
    }
  });

  it('Anthropic: its API version (2026-10-21) refuses temperature and top_p on every model, and it has no seed', () => {
    const plan = samplingPlan('anthropic', 'claude-sonnet-4-6', 'off', ALL);
    expect(plan.send).toEqual({});
    expect(plan.notes.map((n) => [n.setting, n.applied])).toEqual([['temperature', false], ['top_p', false], ['seed', false]]);
    expect(plan.notes[0].reason).toMatch(/2026-10-21/);
    expect(plan.notes[2].reason).toMatch(/no seed/);
  });

  it('OpenAI: a non-reasoning model takes all three; the seed is best effort', () => {
    const plan = samplingPlan('openai', 'gpt-4.1-mini', 'off', ALL);
    expect(plan.send).toEqual({ temperature: 0.7, topP: 0.9, seed: 42 });
    expect(plan.notes).toEqual([expect.objectContaining({ setting: 'seed', applied: 'unconfirmed' })]);
  });

  it('OpenAI: reasoning models refuse temperature and top_p, except GPT-5.2 and later with thinking off', () => {
    for (const m of ['o3', 'o4-mini', 'gpt-5-mini', 'gpt-5.1', 'gpt-6.2-astra']) {
      const plan = samplingPlan('openai', m, 'off', ALL);
      expect(plan.send, m).toEqual({ seed: 42 });
      expect(plan.notes.filter((n) => n.applied === false && n.setting !== 'thinking').map((n) => n.setting), m).toEqual(['temperature', 'top_p']);
    }
    expect(samplingPlan('openai', 'gpt-5.2', 'off', ALL).send).toEqual({ temperature: 0.7, topP: 0.9, seed: 42 });
    expect(samplingPlan('openai', 'gpt-5.2', 'low', ALL).send).toEqual({ seed: 42 });
    expect(samplingPlan('openai', 'gpt-5.2-pro', 'off', ALL).send).toEqual({ seed: 42 });   // can't switch thinking off
  });

  it('OpenRouter: sends what the vendor takes, and never claims it was used (a host may ignore it)', () => {
    const other = samplingPlan('openrouter', 'meta-llama/llama-3.3-70b-instruct', 'off', ALL);
    expect(other.send).toEqual({ temperature: 0.7, topP: 0.9, seed: 42 });
    expect(other.notes.map((n) => n.applied)).toEqual(['unconfirmed', 'unconfirmed', 'unconfirmed']);
    // Claude 4.7 and later take only the defaults; Claude has no seed; older Claude models get the settings sent.
    const opus = samplingPlan('openrouter', 'anthropic/claude-opus-5.5', 'off', ALL);
    expect(opus.send).toEqual({});
    expect(opus.notes.every((n) => n.applied === false)).toBe(true);
    // Never both to a Claude model (review I1): Claude 4 refuses temperature and top_p together.
    expect(samplingPlan('openrouter', 'anthropic/claude-sonnet-4.6', 'off', ALL).send).toEqual({ temperature: 0.7 });
    expect(samplingPlan('openrouter', 'anthropic/claude-3.5-haiku', 'off', ALL).send).toEqual({ temperature: 0.7 });
    expect(samplingPlan('openrouter', 'anthropic/claude-opus-4.7', 'off', ALL).send).toEqual({});
    // OpenAI's own rule behind its prefix.
    expect(samplingPlan('openrouter', 'openai/o3', 'off', ALL).send).toEqual({ seed: 42 });
    expect(samplingPlan('openrouter', 'openai/gpt-4.1', 'off', ALL).send).toEqual({ temperature: 0.7, topP: 0.9, seed: 42 });
  });

  it('Ollama sends all three in its options, and they hold over the Modelfile', () => {
    expect(samplingPlan('ollama', 'qwen3:8b', 'off', ALL)).toEqual({ send: { temperature: 0.7, topP: 0.9, seed: 42 }, notes: [] });
  });

  it('the Demo explorer honours the seed; it has no temperature or top_p, and its scripted policies ignore the seed', () => {
    const plan = samplingPlan('fake', 'fake', 'off', ALL);
    expect(plan.send).toEqual({ seed: 42 });
    expect(plan.notes.map((n) => n.setting)).toEqual(['temperature', 'top_p']);
    expect(samplingPlan('fake', 'fake-society', 'off', ask({ seed: 3 })).notes).toEqual([expect.objectContaining({ setting: 'seed', applied: false })]);
  });

  it('says when thinking stays on although the run says off (R-I2: the same meaning of Off everywhere)', () => {
    expect(samplingPlan('anthropic', 'claude-opus-5-5', 'off', PROVIDER_DEFAULTS).notes)
      .toEqual([{ setting: 'thinking', asked: 'off', applied: false, reason: THINKING_STAYS_ON }]);
    expect(samplingPlan('anthropic', 'claude-opus-5-5', 'low', PROVIDER_DEFAULTS).notes).toEqual([]);
  });
});

describe('the research settings in a setup', () => {
  it('are provider defaults, no shuffle and the format trial when a setup has none (every run saved before them)', () => {
    expect(researchOf({})).toEqual({ sampling: PROVIDER_DEFAULTS, agents: {}, shuffleSlots: false, formatTrial: true });
    expect(researchSaved(undefined)).toBeUndefined();
  });

  it('an agent has its own settings where the setup gives them, else the run\'s', () => {
    const research = { sampling: ask({ temperature: 0.5 }), agents: { 'agent-2': ask({ temperature: 1 }) }, shuffleSlots: false, formatTrial: true };
    expect(samplingFor({ research }, 'agent-1').temperature).toBe(0.5);
    expect(samplingFor({ research }, 'agent-2').temperature).toBe(1);
  });

  it('a saved one is cleaned: odd values become the default, never an error at open', () => {
    const saved = researchSaved({ sampling: { temperature: 'hot', topP: 0.5, seed: 1.5, maxReplyTokens: 900 }, agents: { 'agent-1': { temperature: 2 }, nobody: {} }, shuffleSlots: 'yes' });
    expect(saved).toEqual({
      sampling: { temperature: null, topP: 0.5, seed: null, maxReplyTokens: 900 }, agents: { 'agent-1': ask({ temperature: 2 }) },
      shuffleSlots: false, formatTrial: true,
    });
  });

  it('refuses values out of range, in plain words', () => {
    expect(validateResearch(undefined)).toEqual([]);
    const bad = { sampling: ask({ temperature: 3, topP: 0, seed: -1, maxReplyTokens: 10 }), agents: {}, shuffleSlots: false, formatTrial: true };
    expect(validateResearch(bad)).toEqual([
      'Temperature must be between 0 and 2.', 'Top-p must be more than 0 and at most 1.',
      'The sampling seed must be a whole number from 0 to 2147483647.', 'The reply limit must be a whole number of tokens from 100 to 32000.',
    ]);
  });

  it('notes read as one line each', () => {
    expect(notesText([{ setting: 'temperature', asked: 0.7, applied: false, reason: 'No.' }, { setting: 'seed', asked: 4, applied: 'unconfirmed', reason: 'Maybe.' }]))
      .toBe('temperature 0.7 not sent: No.; seed 4 sent, not confirmed: Maybe.');
  });
});

// Review: older Claude models through OpenRouter take temperature and top_p only with thinking off (Anthropic refuses
// sampling changes while extended thinking is on).
describe('older Claude through OpenRouter with thinking on', () => {
  it('sends no temperature or top_p, and says why', () => {
    const plan = samplingPlan('openrouter', 'anthropic/claude-sonnet-4.6', 'low', ALL);
    expect(plan.send).toEqual({});
    expect(plan.notes.filter((n) => n.applied === false).map((n) => n.setting)).toEqual(['temperature', 'top_p', 'seed']);
    expect(plan.notes[0].reason).toMatch(/thinking/);
    expect(samplingPlan('openrouter', 'anthropic/claude-sonnet-4.6', 'off', ALL).send).toEqual({ temperature: 0.7 });
  });
});

// Review I1: a Claude model gets temperature or top_p, never both, and a temperature only from 0 to 1.
describe('Claude takes one of temperature and top_p', () => {
  it('both set: temperature is sent, top_p is noted "not applied", with why', () => {
    const plan = samplingPlan('openrouter', 'anthropic/claude-sonnet-4.6', 'off', ALL);
    expect(plan.send).toEqual({ temperature: 0.7 });
    expect(plan.notes.find((n) => n.setting === 'top_p')).toEqual({ setting: 'top_p', asked: 0.9, applied: false, reason: expect.stringMatching(/one of the two/) });
    // Group 1 housekeeping N4: Claude 3.x takes both; AIsland sends one to every Claude, and the note says it is its choice.
    expect(plan.notes.find((n) => n.setting === 'top_p')?.reason).toBe('AIsland sends Claude only one of the two, temperature or top_p, as Claude 4 and later refuse both together: temperature was sent.');
  });

  it('one set: it is sent; a temperature over 1 is not, and then top_p is', () => {
    expect(samplingPlan('openrouter', 'anthropic/claude-sonnet-4.6', 'off', ask({ topP: 0.9 })).send).toEqual({ topP: 0.9 });
    const hot = samplingPlan('openrouter', 'anthropic/claude-sonnet-4.6', 'off', ask({ temperature: 1.5, topP: 0.9 }));
    expect(hot.send).toEqual({ topP: 0.9 });
    expect(hot.notes.find((n) => n.setting === 'temperature')?.reason).toMatch(/0 to 1/);
  });

  it('a dated Claude id is read by its version, not its date (review M1)', () => {
    expect(samplingPlan('openrouter', 'anthropic/claude-opus-4-20250514', 'off', ask({ temperature: 0.5 })).send).toEqual({ temperature: 0.5 });
  });
});
