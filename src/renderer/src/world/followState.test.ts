import { describe, expect, it } from 'vitest';
import { FollowState } from './followState';

const known = (id: string) => id === 'agent-1' || id === 'agent-2';

describe('FollowState', () => {
  it('follows a known agent at once, and never an unknown one', () => {
    const f = new FollowState();
    expect(f.request('agent-1', known)).toBe('agent-1');
    expect(f.id).toBe('agent-1');
    expect(f.request('agent-5', known)).toBeNull();
    expect(f.id).toBeNull();
  });

  it('follows an agent asked for while the island loads once it has loaded (Task 2.11)', () => {
    const f = new FollowState();
    f.loadStarted();
    expect(f.request('agent-1', () => false)).toBeNull();
    expect(f.loadEnded(known)).toBe('agent-1');
    expect(f.id).toBe('agent-1');
  });

  it('stops following when asked to during a load, and stays stopped after it (fix round 1, Minor 1)', () => {
    const f = new FollowState();
    f.request('agent-1', known);
    f.loadStarted();
    f.request(null, known);
    expect(f.id).toBeNull();
    expect(f.loadEnded(known)).toBeNull();
    expect(f.id).toBeNull();
  });

  it('switches to another agent asked for during a load, and keeps following through a load nobody asked about', () => {
    const f = new FollowState();
    f.request('agent-1', known);
    f.loadStarted();
    f.request('agent-2', known);
    expect(f.id).toBeNull();
    expect(f.loadEnded(known)).toBe('agent-2');
    f.loadStarted();
    expect(f.loadEnded(known)).toBeNull();
    expect(f.id).toBe('agent-2');
  });
});
