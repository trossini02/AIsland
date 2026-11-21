import { describe, expect, it } from 'vitest';
import { activeAfter, typedName } from './homeModel';

describe('the open run, as the run list follows its live pushes (review M1)', () => {
  it('is the run that pushes while it runs or is paused', () => {
    expect(activeAfter(null, { runId: 'a', status: 'running' })).toBe('a');
    expect(activeAfter('a', { runId: 'a', status: 'paused' })).toBe('a');
  });

  it('is no run once that run has stopped or finished, so its row gets Rename and Delete at once', () => {
    expect(activeAfter('a', { runId: 'a', status: 'stopped' })).toBeNull();
    expect(activeAfter('a', { runId: 'a', status: 'finished' })).toBeNull();
  });

  it('keeps another open run when an old one sends its last push', () => {
    expect(activeAfter('b', { runId: 'a', status: 'finished' })).toBe('b');
  });
});

describe('a run name as it is typed or pasted in Rename (review M4)', () => {
  it('turns a tab or a line break into one space', () => {
    expect(typedName('Tab\there')).toBe('Tab here');
    expect(typedName('two\r\nlines')).toBe('two lines');
    expect(typedName('a\u0000\u0007b')).toBe('a b');
  });

  it('leaves ordinary words alone, spaces and all', () => {
    expect(typedName('  Trust on the beach ')).toBe('  Trust on the beach ');
    expect(typedName('Île d’été 🌴')).toBe('Île d’été 🌴');
  });
});
