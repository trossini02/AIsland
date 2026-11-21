import { describe, expect, it } from 'vitest';
import { shadowMapSize, skyAt } from './sky';

// Task 8.0e (spec §14.4): the light and its shadows follow the time of day. The shadows fade out as the sun sets and
// the moon takes over, so they never jump from one side to the other.

const lum = (hex: number): number => 0.2126 * ((hex >> 16) & 255) + 0.7152 * ((hex >> 8) & 255) + 0.0722 * (hex & 255);

describe('skyAt (Task 8.0e)', () => {
  it('casts clear shadows by day and faint ones by moonlight', () => {
    expect(skyAt(12).shadow).toBeGreaterThan(0.5);
    expect(skyAt(0).shadow).toBeGreaterThan(0.1);
    expect(skyAt(0).shadow).toBeLessThan(skyAt(12).shadow);
  });

  it('fades the shadows to nothing where the sun hands over to the moon, at dawn and at dusk', () => {
    for (const [from, to] of [[5, 7.5], [16.5, 19.5]]) {
      let prev = skyAt(from);
      let lowest = Infinity;
      for (let h = from; h <= to; h += 0.01) {
        const s = skyAt(h);
        const flipped = Math.sign(s.lightDir[0]) !== Math.sign(prev.lightDir[0]) || Math.abs(s.lightDir[1] - prev.lightDir[1]) > 0.05;
        if (flipped) expect(Math.max(s.shadow, prev.shadow), `the light jumps at ${h.toFixed(2)}`).toBeLessThan(0.02);
        expect(Math.abs(s.shadow - prev.shadow)).toBeLessThan(0.02);           // no step anywhere
        lowest = Math.min(lowest, s.shadow);
        prev = s;
      }
      expect(lowest).toBeLessThan(0.02);
    }
  });

  it('keeps the light above the horizon, so shadows never stretch to the edge of the world', () => {
    for (let h = 0; h < 24; h += 0.25) expect(skyAt(h).lightDir[1]).toBeGreaterThanOrEqual(0.2);
  });

  it('darkens the sky towards the top by day and by night, with the horizon the fog colour', () => {
    for (const h of [10, 23]) {
      const s = skyAt(h);
      expect(s.zenith).toBeTypeOf('number');
      expect(lum(s.zenith)).toBeLessThan(lum(s.sky));
    }
  });
});

describe('shadowMapSize (Task 8.0e fix round 1)', () => {
  it('sizes the map to the island, capped by what the graphics card can hold', () => {
    expect(shadowMapSize(256, 16384)).toBe(4096);                  // Big
    expect(shadowMapSize(128, 16384)).toBe(2048);                  // Full and Classic
    expect(shadowMapSize(256, 4096)).toBe(4096);
    expect(shadowMapSize(256, 2048)).toBe(2048);
    expect(shadowMapSize(256, 3000)).toBe(2048);                   // a power of two within the limit
    expect(shadowMapSize(128, 1024)).toBe(1024);
  });

  it('falls back to 2048 (what WebGL 2 always allows) when the limit is unknown', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined]) expect(shadowMapSize(256, bad as number)).toBe(2048);
  });
});
