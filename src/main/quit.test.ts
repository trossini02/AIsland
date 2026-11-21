import { afterEach, describe, expect, it, vi } from 'vitest';
import { gracefulQuit } from './quit';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('gracefulQuit', () => {
  it('stops the run, then quits', async () => {
    const order: string[] = [];
    await gracefulQuit(async () => { order.push('stop'); }, () => order.push('quit'), 5000)();
    expect(order).toEqual(['stop', 'quit']);
  });

  it('quits and logs when stopping fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const quit = vi.fn();
    await gracefulQuit(() => Promise.reject(new Error('disk full')), quit, 5000)();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalled();
  });

  it('quits after the timeout when stopping hangs', async () => {
    vi.useFakeTimers();
    const quit = vi.fn();
    const done = gracefulQuit(() => new Promise<void>(() => {}), quit, 5000)();
    await vi.advanceTimersByTimeAsync(4999);
    expect(quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    await done;
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('runs only once', async () => {
    const stop = vi.fn(async () => {});
    const quit = vi.fn();
    const go = gracefulQuit(stop, quit, 5000);
    await Promise.all([go(), go()]);
    await go();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('logs instead of throwing when quit itself throws', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(gracefulQuit(async () => {}, () => { throw new Error('nope'); }, 5000)()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
  });
});
