import { describe, expect, it } from 'vitest';
import type { LiveAgent, LiveState } from '../../shared/live';
import { waitingLine } from './smarter';

// Task 8.0h, review minor 3: the live screen says why island time stopped. Stage 2 Task 2.6: an agent's end-of-day call
// (`thinkingBack`) holds island time only when its answer is due and hasn't come (`waiting`), as any decision does.

const agent = (name: string, o: Partial<LiveAgent> = {}): LiveAgent => ({ name, alive: true, waiting: false, ...o } as LiveAgent);
const live = (agents: LiveAgent[], status: LiveState['status'] = 'running'): Pick<LiveState, 'agents' | 'status'> => ({ agents, status });

describe('the top bar\'s status line', () => {
  it('says island time waits while an agent looks back on its day, before any model still thinking', () => {
    const back = { thinkingBack: true, waiting: true };
    expect(waitingLine(live([agent('Red', back), agent('Blue', { waiting: true })]))).toBe('Island time waits while Red looks back on the day…');
    expect(waitingLine(live([agent('Red', back), agent('Blue', back)]))).toBe('Island time waits while Red and Blue look back on the day…');
    expect(waitingLine(live([agent('Red', { waiting: true }), agent('Blue')]))).toBe('Waiting for Red to think…');
    expect(waitingLine(live([agent('Red', back)], 'paused'))).toBe('');
    expect(waitingLine(live([agent('Red'), agent('Blue', { thinkingBack: false })]))).toBe('');
  });

  it('says nothing for an end-of-day call whose answer island time is not waiting for', () => {
    expect(waitingLine(live([agent('Red', { thinkingBack: true }), agent('Blue')]))).toBe('');
    expect(waitingLine(live([agent('Red', { thinkingBack: true }), agent('Blue', { waiting: true })]))).toBe('Waiting for Blue to think…');
  });
});
