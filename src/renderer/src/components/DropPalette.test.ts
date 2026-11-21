import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DROPPABLE, droppableIn } from '../../../shared/items';
import { DROP_CHOICES, dropChoices, dropHint } from './DropPalette';
import { Icon } from './icons';

// Task 3.10: the owner's drop palette offers walkie-talkies, as a pair. (A .test.ts, not .tsx: vitest runs src/**/*.test.ts.)

describe('the drop palette', () => {
  it('offers a walkie-talkie pair', () => {
    expect(DROP_CHOICES.find((c) => c.kind === 'walkie_talkie')).toEqual({
      kind: 'walkie_talkie', name: 'Walkie-talkie pair',
      effect: 'Dropped as a pair: whoever holds one talks to whoever holds the other, anywhere on the island.',
    });
    expect(dropHint('walkie_talkie')).toBe('Click a spot on the island to drop the walkie-talkie pair.');
    expect(renderToStaticMarkup(createElement(Icon, { name: 'walkie_talkie' }))).toContain('<path d="M');
  });

  it('keeps every other item as it was, in the same order, the pair last', () => {
    expect(DROP_CHOICES.map((c) => c.kind)).toEqual([...DROPPABLE]);
    expect(DROP_CHOICES.at(-1)!.kind).toBe('walkie_talkie');
    expect(DROP_CHOICES.find((c) => c.kind === 'running_shoes')).toEqual({ kind: 'running_shoes', name: 'Running shoes', effect: 'Worn, they make running 50% faster.' });
    expect(dropHint('running_shoes')).toBe('Click a spot on the island to drop the running shoes.');
  });

  // Ruling OO: where the radio can't work (one agent, Talk off, or the radio switched off) the pair isn't offered, so its line never promises talk.
  it("offers only the run's own drops: no pair where nobody can talk", () => {
    const run = (agents: number, talk: boolean, toolsOff: string[] = []) => ({ world: { abilities: { talk }, toolsOff }, agents: Array.from({ length: agents }) });
    expect(dropChoices(droppableIn(run(1, true))).map((c) => c.kind)).toEqual(DROPPABLE.filter((k) => k !== 'walkie_talkie'));
    expect(dropChoices(droppableIn(run(3, false))).some((c) => c.kind === 'walkie_talkie')).toBe(false);
    expect(dropChoices(droppableIn(run(2, true, ['radio']))).some((c) => c.kind === 'walkie_talkie')).toBe(false);
    expect(dropChoices(droppableIn(run(2, true)))).toEqual(DROP_CHOICES);
  });
});
