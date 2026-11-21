import { describe, expect, it } from 'vitest';
import { makeWorld, withAgent } from './testing';
import { ownerMark } from './text';

describe('ownerMark', () => {
  it("says whose a thing is as the viewer is told it: (yours), the owner's name on one line, or nothing for nobody's", () => {
    const world = makeWorld('flat');
    const red = withAgent(world, 'Red');
    const blue = withAgent(world, 'Blue');
    blue.name = 'Big\n  Blue';
    expect(ownerMark(world, red.id, red.id)).toBe(' (yours)');
    expect(ownerMark(world, blue.id, red.id)).toBe(" (Big Blue's)");
    expect(ownerMark(world, null, red.id)).toBe('');
    expect(ownerMark(world, 'agent-5', red.id)).toBe(" (someone else's)");
  });
});
