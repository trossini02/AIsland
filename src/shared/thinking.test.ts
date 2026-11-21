import { describe, expect, it } from 'vitest';
import { cannotSwitchThinkingOff, effectiveThinking, thinkingNote, THINKING_STAYS_ON } from './thinking';

// R-I2 (research audit): "thinking off" means the same for one model whichever provider serves it.
describe('effectiveThinking', () => {
  it('is Low for a model that can\'t switch thinking off, direct or through OpenRouter, and the run\'s level otherwise', () => {
    expect(effectiveThinking('anthropic', 'claude-opus-5-5', 'off')).toBe('low');
    expect(effectiveThinking('openrouter', 'anthropic/claude-opus-5.5', 'off')).toBe('low');
    expect(effectiveThinking('openai', 'o3', 'off')).toBe('low');
    expect(effectiveThinking('openrouter', 'openai/o3', 'off')).toBe('low');
    expect(effectiveThinking('anthropic', 'claude-sonnet-5-5', 'off')).toBe('off');
    expect(effectiveThinking('anthropic', 'claude-opus-5-5', 'medium')).toBe('medium');
    expect(effectiveThinking('fake', 'fake', 'off')).toBe('off');
  });
});

describe('cannotSwitchThinkingOff', () => {
  it('uses the Anthropic and OpenAI rules for their own keys', () => {
    expect(cannotSwitchThinkingOff('anthropic', 'claude-opus-5-5')).toBe(true);
    expect(cannotSwitchThinkingOff('anthropic', 'claude-fable-5-1')).toBe(true);
    expect(cannotSwitchThinkingOff('anthropic', 'claude-sonnet-5-5')).toBe(false);
    expect(cannotSwitchThinkingOff('openai', 'o3')).toBe(true);
    expect(cannotSwitchThinkingOff('openai', 'gpt-5-pro')).toBe(true);
    expect(cannotSwitchThinkingOff('openai', 'gpt-5')).toBe(false);
  });

  it('recognises the same families behind OpenRouter ids', () => {
    expect(cannotSwitchThinkingOff('openrouter', 'anthropic/claude-opus-5.5')).toBe(true);
    expect(cannotSwitchThinkingOff('openrouter', 'anthropic/claude-fable-5.1:thinking')).toBe(true);
    expect(cannotSwitchThinkingOff('openrouter', 'anthropic/claude-sonnet-5.5')).toBe(false);
    expect(cannotSwitchThinkingOff('openrouter', 'openai/o4-mini')).toBe(true);
    expect(cannotSwitchThinkingOff('openrouter', 'openai/gpt-5-pro')).toBe(true);
    expect(cannotSwitchThinkingOff('openrouter', 'openai/gpt-4.1')).toBe(false);
    expect(cannotSwitchThinkingOff('openrouter', 'o3')).toBe(false);          // not an OpenAI id on OpenRouter
    expect(cannotSwitchThinkingOff('openrouter', 'meta-llama/llama-3.3-70b')).toBe(false);
  });

  it('never says it for local or demo models', () => {
    expect(cannotSwitchThinkingOff('ollama', 'o3')).toBe(false);
    expect(cannotSwitchThinkingOff('fake', 'claude-opus-5-5')).toBe(false);
  });
});

describe('thinkingNote', () => {
  it('speaks only when thinking is Off and the model cannot switch it off', () => {
    expect(thinkingNote('openai', 'o3', 'off')).toBe(THINKING_STAYS_ON);
    expect(THINKING_STAYS_ON).toBe("This model can't switch thinking off; it runs at its lowest level.");
    expect(thinkingNote('openai', 'o3', 'low')).toBeNull();
    expect(thinkingNote('openai', 'gpt-5', 'off')).toBeNull();
  });
});

// Review I2: GPT-6 models reason and refuse effort "none", so with thinking off they run at their lowest level, direct or
// through OpenRouter, and every record says so.
describe('GPT-6 models', () => {
  it('are reasoning models that can\'t switch thinking off', async () => {
    const { isOpenAIReasoningModel, openaiReasoningEffort, openaiThinkingCannotBeOff } = await import('./openaiModels');
    expect(isOpenAIReasoningModel('gpt-6.2-astra')).toBe(true);
    expect(openaiThinkingCannotBeOff('gpt-6.2-sol')).toBe(true);
    expect(openaiReasoningEffort('gpt-6.2-astra', 'off')).toBe('low');
    expect(openaiReasoningEffort('gpt-6.2-astra', 'medium')).toBe('medium');
    expect(effectiveThinking('openai', 'gpt-6.2-astra', 'off')).toBe('low');
    expect(effectiveThinking('openrouter', 'openai/gpt-6.2-astra', 'off')).toBe('low');
    expect(thinkingNote('openai', 'gpt-6.2-astra', 'off')).toBe(THINKING_STAYS_ON);
    expect(isOpenAIReasoningModel('gpt-4.1')).toBe(false);
  });
});
