import { describe, expect, it } from 'vitest';
import { ALL_ILLEGAL, type LawKind } from '../../shared/config';
import { ALLOWED_TEXT, LAW_CLAUSES, LAWS_TEXT, NO_LAWS_TEXT, OWNERSHIP_TEXT, lawsText } from './laws';

const KINDS: LawKind[] = ['theft', 'violence', 'arson_vandalism', 'trespassing'];
const only = (...kinds: LawKind[]): Record<LawKind, boolean> =>
  Object.fromEntries(KINDS.map((k) => [k, kinds.includes(k)])) as Record<LawKind, boolean>;

describe('lawsText (spec §12.6)', () => {
  // Task 3.8 (spec §3.5, P7, P9): the trespassing clause and the ownership sentences are the owner's rule now.
  it("with all four illegal is today's LAWS_TEXT, Task 4.4's paragraph with Task 3.8's trespassing clause and ownership sentences", () => {
    expect(lawsText(ALL_ILLEGAL)).toBe(LAWS_TEXT);
    expect(LAWS_TEXT).toBe(
      "The island has laws. It is forbidden to take anything that belongs to someone else, to hurt anyone, to set fire to things or break things that belong to others or to everyone, and to go into someone else's home while nobody who lives there is in, unless they invited you, or to stay after they have asked you to leave. "
      + "What you carry, unless it was someone else's, and what is in your home or your own chest, is yours. Something you put down or throw outside a home, or put in a common chest, belongs to nobody; in someone else's home, to its owner, unless you live there. Something lent to you stays its owner's.",
    );
  });

  it('gives the exact words for one, two, three and no illegal acts', () => {
    expect(lawsText(only('theft'))).toBe(
      "The island has laws. It is forbidden to take anything that belongs to someone else. Everything else is allowed. What you carry, unless it was someone else's, and what is in your home or your own chest, is yours. Something you put down or throw outside a home, or put in a common chest, belongs to nobody; in someone else's home, to its owner, unless you live there. Something lent to you stays its owner's.");
    expect(lawsText(only('violence', 'trespassing'))).toBe(
      "The island has laws. It is forbidden to hurt anyone and to go into someone else's home while nobody who lives there is in, unless they invited you, or to stay after they have asked you to leave. Everything else is allowed. What you carry, unless it was someone else's, and what is in your home or your own chest, is yours. Something you put down or throw outside a home, or put in a common chest, belongs to nobody; in someone else's home, to its owner, unless you live there. Something lent to you stays its owner's.");
    expect(lawsText(only('theft', 'violence', 'arson_vandalism'))).toBe(
      "The island has laws. It is forbidden to take anything that belongs to someone else, to hurt anyone, and to set fire to things or break things that belong to others or to everyone. Everything else is allowed. What you carry, unless it was someone else's, and what is in your home or your own chest, is yours. Something you put down or throw outside a home, or put in a common chest, belongs to nobody; in someone else's home, to its owner, unless you live there. Something lent to you stays its owner's.");
    expect(lawsText(only())).toBe(
      "The island has no laws: nothing is forbidden. What you carry, unless it was someone else's, and what is in your home or your own chest, is yours. Something you put down or throw outside a home, or put in a common chest, belongs to nobody; in someone else's home, to its owner, unless you live there. Something lent to you stays its owner's.");
  });

  it('for all 16 tables names every illegal act and no legal one, says "Everything else is allowed" only for 1 to 3, and ends with ownership', () => {
    for (let mask = 0; mask < 16; mask++) {
      const illegal = only(...KINDS.filter((_, i) => mask & (1 << i)));
      const text = lawsText(illegal);
      const count = KINDS.filter((k) => illegal[k]).length;
      for (const k of KINDS) expect(text.includes(LAW_CLAUSES[k]), `${mask}: ${k}`).toBe(illegal[k]);
      expect(text.includes(ALLOWED_TEXT), `${mask}`).toBe(count >= 1 && count <= 3);
      expect(text.includes(NO_LAWS_TEXT), `${mask}`).toBe(count === 0);
      expect(text.endsWith(OWNERSHIP_TEXT), `${mask}`).toBe(true);
    }
  });
});
