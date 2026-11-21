import { describe, expect, it } from 'vitest';
import { checkModelsAgain, modelListTry, onCheckAgain, checkedAgainNote } from './modelLists';

describe('Check again, shared by every model list of one provider (review M8)', () => {
  it('counts the presses per provider and tells every list that is listening', () => {
    const heard: number[] = [];
    const stop = onCheckAgain(() => heard.push(modelListTry('ollama')));
    const before = modelListTry('ollama');
    const other = modelListTry('openrouter');
    checkModelsAgain('ollama');
    expect(modelListTry('ollama')).toBe(before + 1);
    expect(modelListTry('openrouter')).toBe(other);
    expect(heard).toEqual([before + 1]);
    stop();
    checkModelsAgain('ollama');
    expect(heard).toEqual([before + 1]);
  });
});

describe('what Check again says once the list answers (review I2)', () => {
  it('says Ollama is still not running, or the list still did not load, or that it loaded', () => {
    expect(checkedAgainNote("Ollama isn't running at http://127.0.0.1:11434.")).toBe("Checked again: Ollama still isn't running.");
    expect(checkedAgainNote('The model list could not be read.')).toBe("Checked again: the list still didn't load.");
    expect(checkedAgainNote(null)).toBe('The models loaded.');
  });
});
