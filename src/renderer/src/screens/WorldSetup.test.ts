import { describe, expect, it } from 'vitest';
import { LAWS } from './WorldSetup';

describe('World setup: the laws (Ruling OM)', () => {
  it("each law's label is short, and trespassing's says what it is: going into a home uninvited while its owner is out", () => {
    for (const l of LAWS) expect(l.title.length, l.title).toBeLessThanOrEqual(60);
    expect(LAWS.find((l) => l.kind === 'trespassing')?.title).toBe("Entering homes uninvited while the owner's out (trespassing)");
    expect(LAWS.find((l) => l.kind === 'trespassing')?.help).toContain('staying after its owner asks you to leave');
  });
});
