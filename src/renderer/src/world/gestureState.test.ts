import { describe, expect, it } from 'vitest';
import { GESTURE_SECONDS, GESTURE_WAIT, GestureState } from './gestureState';

describe('GestureState', () => {
  it('a gesture requested while still drawn walking starts once the body stands', () => {
    const g = new GestureState();
    g.request('hug');
    expect(g.update('walk', 0.1)).toBeNull();
    expect(g.update('walk', 0.1)).toBeNull();
    expect(g.update('idle', 0.1)?.kind).toBe('hug');
    expect(g.update('idle', 0.5)?.kind).toBe('hug');
  });

  it('a queued gesture expires if the body never stands', () => {
    const g = new GestureState();
    g.request('high_five');
    expect(g.update('walk', GESTURE_WAIT + 0.1)).toBeNull();
    expect(g.update('idle', 0.1)).toBeNull();
  });

  it('plays for its length, and walking away ends it', () => {
    const g = new GestureState();
    g.request('wave');
    expect(g.update('idle', 0.1)).not.toBeNull();
    expect(g.update('idle', GESTURE_SECONDS)).toBeNull();
    g.request('bow');
    expect(g.update('carry', 0.1)?.kind).toBe('bow');
    expect(g.update('run', 0.1)).toBeNull();
  });
});

describe('GestureState: holding hands (Task 7.7) and a kiss', () => {
  it('a hold_hands item plays nothing here: the sim says how long the two hold hands (Task 8.0c, Ruling IT); a kiss is as short as any gesture', () => {
    const g = new GestureState();
    g.request('hold_hands');
    expect(g.update('idle', 0.1)).toBeNull();
    g.request('wave');
    expect(g.update('idle', 0.1)?.kind).toBe('wave');
    g.request('hold_hands');                                       // and it never cuts the gesture that is playing
    expect(g.update('idle', 0.1)?.kind).toBe('wave');
    g.request('kiss');
    expect(g.update('idle', 0.1)?.kind).toBe('kiss');
    expect(g.update('idle', GESTURE_SECONDS)).toBeNull();
  });

  it('a gesture plays while the body works (Task 5.2)', () => {
    const g = new GestureState();
    g.request('wave');
    expect(g.update('chop', 0.1)?.kind).toBe('wave');
    expect(g.update('walk', 0.1)).toBeNull();
  });
});
