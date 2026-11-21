import { describe, expect, it } from 'vitest';
import { ollamaHelp, savedNote } from './keyNote';

describe("Settings: the note after a Save, from the free key check (audit P1-7)", () => {
  it('says the provider took the key, keeping what the check found out', () => {
    expect(savedNote('OpenRouter', { ok: true, message: 'Key works. Credit used: $0.12. This key has no spending limit.' }))
      .toEqual({ ok: true, text: 'Saved. OpenRouter accepted it. Credit used: $0.12. This key has no spending limit.' });
    // A limit that resets daily, set against today's use (F1).
    expect(savedNote('OpenRouter', { ok: true, message: 'Key works. Today: $0.00 of $5.00 used, $5.00 left (resets daily).' }))
      .toEqual({ ok: true, text: 'Saved. OpenRouter accepted it. Today: $0.00 of $5.00 used, $5.00 left (resets daily).' });
    expect(savedNote('Anthropic', { ok: true, message: 'Key works.' })).toEqual({ ok: true, text: 'Saved. Anthropic accepted it.' });
  });

  it("says it is saved but refused, with the check's own reason, so a bad key shows before a run", () => {
    expect(savedNote('OpenRouter', { ok: false, message: 'OpenRouter did not accept this key.' }))
      .toEqual({ ok: false, text: 'Saved, but OpenRouter did not accept this key.' });
    expect(savedNote('OpenAI', { ok: false, message: 'Could not reach OpenAI. Check your internet connection.' }))
      .toEqual({ ok: false, text: 'Saved, but could not reach OpenAI. Check your internet connection.' });
  });
});

describe('Ollama not running: what to do next (audit P1-3, P2-8)', () => {
  it('adds the way out to the plain error, naming the button to press', () => {
    expect(ollamaHelp("Ollama isn't running at http://127.0.0.1:9.", 'Check'))
      .toBe("Ollama isn't running at http://127.0.0.1:9. Start the Ollama app (from ollama.com), then press Check.");
    expect(ollamaHelp("Ollama isn't running at http://127.0.0.1:11434.", 'Check again')).toMatch(/then press Check again\.$/);
  });

  it('leaves any other error as it is', () => {
    expect(ollamaHelp('Ollama took too long to answer.', 'Check')).toBe('Ollama took too long to answer.');
  });
});
