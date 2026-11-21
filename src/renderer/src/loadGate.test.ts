import { describe, expect, it } from 'vitest';
import { loadGate } from './loadGate';

describe('loadGate: the Live screen’s pushes while the island loads (renderer M3)', () => {
  it('holds jobs until the island is ready, then runs them in order, and later ones at once', () => {
    const gate = loadGate();
    const ran: number[] = [];
    gate.whenReady(() => ran.push(1));
    gate.whenReady(() => ran.push(2));
    expect(ran).toEqual([]);
    expect(gate.ready).toBe(false);
    gate.open();
    expect(ran).toEqual([1, 2]);
    expect(gate.ready).toBe(true);
    gate.whenReady(() => ran.push(3));
    expect(ran).toEqual([1, 2, 3]);
  });

  it('after a failed load, lets go of what it held and keeps nothing more', () => {
    const gate = loadGate();
    const ran: number[] = [];
    gate.whenReady(() => ran.push(1));
    gate.fail();
    expect(gate.waiting).toBe(0);
    for (let i = 0; i < 1000; i++) gate.whenReady(() => ran.push(i));
    expect(gate.waiting).toBe(0);
    expect(ran).toEqual([]);
  });
});
