import { describe, expect, it } from 'vitest';
import { Notebook, NOTEBOOK_MAX, THOUGHTS_HEAD, THOUGHTS_MAX } from './notebook';

describe('Notebook', () => {
  it('appends entries on new lines and reports the size', () => {
    const n = new Notebook();
    expect(n.append('first')).toEqual({ ok: true, message: 'Written in your notebook (5/6000 characters).' });
    expect(n.append('second').message).toBe('Written in your notebook (12/6000 characters).');
    expect(n.text).toBe('first\nsecond');
  });
  it('refuses an empty entry', () => {
    const n = new Notebook('keep');
    expect(n.append('  ')).toEqual({ ok: false, message: 'Write something first.' });
    expect(n.replace('')).toEqual({ ok: false, message: 'Write something first.' });
    expect(n.text).toBe('keep');
  });
  it('refuses overflow and leaves the text alone', () => {
    const n = new Notebook('a'.repeat(NOTEBOOK_MAX - 2));
    const r = n.append('bbbb');
    expect(r).toEqual({ ok: false, message: 'Your notebook is full (6000 characters). Rewrite it shorter with mode "replace".' });
    expect(n.text.length).toBe(NOTEBOOK_MAX - 2);
    expect(n.replace('x'.repeat(NOTEBOOK_MAX + 1)).ok).toBe(false);
  });
  it('replace swaps the whole text', () => {
    const n = new Notebook('old');
    expect(n.replace('new').message).toBe('Written in your notebook (3/6000 characters).');
    expect(n.text).toBe('new');
  });
});

describe('the Thoughts page (Task 8.0h)', () => {
  it('is apart from the text: shown after it, never replaced by the agent, never counted in its 6000, the oldest going past THOUGHTS_MAX', () => {
    const nb = new Notebook('My notes.');
    expect(nb.shown()).toBe('My notes.');                         // without thoughts, just the text
    nb.addThoughts(['Day 1: Blue is kind. (memories 3, 4)', '  Day 1:\nRest   more. ']);
    expect(nb.shown()).toBe(`My notes.\n\n${THOUGHTS_HEAD}\n- Day 1: Blue is kind. (memories 3, 4)\n- Day 1: Rest more.`);
    nb.replace('New notes.');
    expect(nb.thoughts).toHaveLength(2);
    expect(new Notebook('', ['Day 2: x']).shown()).toBe(`(empty)\n\n${THOUGHTS_HEAD}\n- Day 2: x`);
    const full = new Notebook();
    for (let i = 0; i < 40; i++) full.addThoughts([`Day ${i}: ${'x'.repeat(90)}`]);
    expect(full.thoughts.join('\n').length).toBeLessThanOrEqual(THOUGHTS_MAX);
    expect(full.thoughts.at(-1)!.startsWith('Day 39:')).toBe(true);
  });
});
