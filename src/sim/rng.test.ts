import { describe, expect, it } from 'vitest';
import { Rng, fbm2D, makeNoise2D } from './rng';

describe('rng', () => {
  it('is deterministic and in [0,1)', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    for (let i = 0; i < 3; i++) {
      const v = a.next();
      expect(v).toBe(b.next());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
  it('int is inclusive of both ends', () => {
    const r = new Rng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) seen.add(r.int(1, 3));
    expect([...seen].sort()).toEqual([1, 2, 3]);
  });
  it('pick returns an element', () => {
    expect(['a', 'b']).toContain(new Rng(1).pick(['a', 'b']));
  });
  it('noise is smooth and in range; fbm in range', () => {
    const n = makeNoise2D(1);
    expect(Math.abs(n(5, 5) - n(5.01, 5))).toBeLessThan(0.05);
    for (let i = 0; i < 200; i++) {
      const v = n(i * 0.37, i * 0.91);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      const f = fbm2D(n, i * 0.37, i * 0.91, 4);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
    }
  });
});
