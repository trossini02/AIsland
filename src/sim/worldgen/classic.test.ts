import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { classicWorld, fullWorld } from '../../shared/config';
import type { GeneratedWorld } from '../../shared/entities';
import { withoutTreeCells } from '../world';
import { generateClassic } from './classic';
import { generateWorld } from './index';

describe('generateClassic', () => {
  let w: GeneratedWorld;
  beforeAll(() => {
    w = generateClassic(1);
  });

  it('is sea beyond the shore in every direction', () => {
    for (let d = 0; d < 16; d++) {
      const a = (d / 16) * 2 * Math.PI;
      expect(w.grid.surfaceH(19 * Math.cos(a), 19 * Math.sin(a))).toBeLessThan(0);
    }
  });

  it('has a hill with a rocky top', () => {
    expect(w.grid.surfaceH(5, -5)).toBeGreaterThanOrEqual(3.75);
    const [i, j] = [Math.floor((5 + 64) / 0.25), Math.floor((-5 + 64) / 0.25)];
    expect(w.grid.get(i, j, w.grid.topSolid(i, j))).toBe(B.Rock);
  });

  it('holds only a few things', () => {
    expect(w.objects.length).toBeLessThanOrEqual(5);
    expect(w.objects.filter((o) => o.kind === 'palm')).toHaveLength(2);
    const counts: Record<string, number> = {};
    for (const it of w.items) counts[it.kind] = (counts[it.kind] ?? 0) + 1;
    expect(counts).toEqual({ big_rock: 1, block: 4, stone: 3 });
    expect(w.items.map((i) => i.id)).toContain('block#4');
  });

  it('puts items and spawns at standing height', () => {
    for (const it of w.items) expect(it.pos.h).toBe(w.grid.standH(it.pos.x, it.pos.y));
    expect(w.spawns).toHaveLength(5);
    expect(w.spawns.map((s) => [s.x, s.y])).toEqual([[0, 6], [-1, 6], [1, 6], [-2, 6], [2, 6]]);
    for (const s of w.spawns) expect(s.h).toBe(w.grid.standH(s.x, s.y));
    expect(w.boundaryR).toBe(58);
  });

  it('names four places', () => {
    expect(w.places.map((p) => p.name)).toEqual(['hill', 'big rock', 'beach', 'meadow']);
  });

  it('is deterministic per seed', { timeout: 30000 }, () => {
    expect(Buffer.compare(generateClassic(1).grid.data, w.grid.data)).toBe(0);
  });

  it('builds the same island as before the stamps took their grid from grid.dims (Ruling AS)', () => {
    // SHA-256 of generateClassic(1): its voxels, then its objects, items, places, spawns and boundary. Taken before Task 4.2.
    expect(createHash('sha256').update(w.grid.data).digest('hex'))
      .toBe('3894a68e3f94420a24624ccee8e18298ffd26032884ab2c3892d21f3b9a0958f');
    // A tree's cells are derived from the seed (Task 6.1, Ruling FI), so the objects are hashed without them.
    const rest = JSON.stringify({ o: w.objects.map(withoutTreeCells), i: w.items, p: w.places, s: w.spawns, b: w.boundaryR });
    expect(createHash('sha256').update(rest).digest('hex'))
      .toBe('5c33199394450035e52febf470144e369d056afd43ad18f93878c385a52daacd');
  });
});

describe('generateWorld', () => {
  it('dispatches on cfg.island', () => {
    // Version 1's Classic island: version 2 adds a place for each house (Task 3.3).
    expect(generateWorld({ ...classicWorld(1), worldgenVersion: 1 }).places.length).toBe(4);
    expect(generateWorld(fullWorld(1)).places.length).toBeGreaterThanOrEqual(22);
  });
});
