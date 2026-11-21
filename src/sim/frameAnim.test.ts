import { describe, expect, it } from 'vitest';
import type { AgentBody } from '../shared/entities';
import type { AnimState } from '../shared/events';
import { frameAct } from './frameAnim';
import { makeWorld, withAgent } from './testing';

const w = makeWorld('flat');
const red = withAgent(w, 'Red');
const body = (anim: AnimState, patch: Partial<AgentBody> = {}): AgentBody => ({ ...red, anim, ...patch });

describe('frameAct (Task 5.2)', () => {
  it('a body standing at a timed job shows the job', () => expect(frameAct(w, body('idle'), 'chop')).toBe('chop'));

  it("the body's own state wins: walking, sitting or asleep shows no job", () => {
    for (const anim of ['walk', 'run', 'sit', 'sleep', 'carry', 'swim', 'climb'] as const) expect(frameAct(w, body(anim), 'chop'), anim).toBeNull();
  });

  it('a body with no job and no knock-down shows nothing', () => expect(frameAct(w, body('idle'), null)).toBeNull());

  it('a knocked-down body shows knocked, unless it is still in the air', () => {
    const stunned = { stunnedUntil: w.t + 5 };
    expect(frameAct(w, body('idle', stunned), null)).toBe('knocked');
    expect(frameAct(w, body('idle', stunned), 'chop')).toBe('knocked');
    expect(frameAct(w, body('jump', stunned), null)).toBeNull();
    expect(frameAct(w, body('idle', { stunnedUntil: w.t - 1 }), null)).toBeNull();
  });

  it('a dead body shows nothing more', () => {
    expect(frameAct(w, body('dead', { alive: false, stunnedUntil: w.t + 5 }), 'chop')).toBeNull();
    expect(frameAct(w, body('idle', { alive: false, stunnedUntil: w.t + 5 }), 'chop')).toBeNull();
  });
});
