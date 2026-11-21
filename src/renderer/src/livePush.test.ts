import { describe, expect, it } from 'vitest';
import { forRun, listenToRun, whenAnswered } from './livePush';

describe('forRun (final review I2)', () => {
  it('passes on only the pushes of the run the screen shows', () => {
    const got: string[] = [];
    const cb = forRun('run-a', (p: string) => got.push(p));
    cb('mine', 'run-a');
    cb('another run', 'run-b');
    cb('no run said', undefined as unknown as string);
    expect(got).toEqual(['mine']);
  });
});

describe('listenToRun: the Live screen\u2019s four listeners (review N9)', () => {
  it('hears bodies, block changes, feed lines and live state only for its own run', () => {
    const listeners = new Map<string, (payload: unknown, runId: string) => void>();
    const on = ((channel: string, cb: (payload: unknown, runId: string) => void) => { listeners.set(channel, cb); return () => listeners.delete(channel); }) as never;
    const heard: string[] = [];
    const offs = listenToRun(on, 'run-a', {
      live: () => heard.push('live'), frame: () => heard.push('frame'), delta: () => heard.push('delta'), feed: () => heard.push('feed'),
    });
    expect([...listeners.keys()].sort()).toEqual(['delta', 'feed', 'frame', 'live']);
    for (const cb of listeners.values()) cb({}, 'run-b');
    expect(heard).toEqual([]);
    for (const cb of listeners.values()) cb({}, 'run-a');
    expect(heard.sort()).toEqual(['delta', 'feed', 'frame', 'live']);
    for (const off of offs) off();
    expect(listeners.size).toBe(0);
  });
});

describe('whenAnswered: a report opened during the memory check (renderer M2)', () => {
  it('calls back once its run says the agents are done, and never for another run or while they still answer', () => {
    const listeners: ((payload: unknown, runId: string) => void)[] = [];
    const on = ((channel: string, cb: (payload: unknown, runId: string) => void) => {
      if (channel === 'live') listeners.push(cb);
      return () => { listeners.splice(listeners.indexOf(cb), 1); };
    }) as never;
    let done = 0;
    const off = whenAnswered(on, 'run-a', () => { done++; });
    const push = (interviewing: boolean, runId: string) => { for (const cb of [...listeners]) cb({ runId, status: 'stopped', interviewing }, runId); };
    push(true, 'run-a');
    push(false, 'run-b');
    expect(done).toBe(0);
    push(false, 'run-a');
    push(false, 'run-a');
    expect(done).toBe(1);
    expect(listeners).toHaveLength(0);                   // it stops listening once answered
    off();
  });
});
