import { describe, expect, it } from 'vitest';
import { lerpBearing } from './bearing';

describe('lerpBearing', () => {
  it('turns the shortest way between two compass bearings, across north', () => {
    expect(lerpBearing(350, 10, 0.5)).toBeCloseTo(360, 9);
    expect(lerpBearing(10, 350, 0.5)).toBeCloseTo(0, 9);
    expect(lerpBearing(90, 180, 0.5)).toBeCloseTo(135, 9);
    expect(lerpBearing(270, 90, 0)).toBe(270);
    expect((lerpBearing(-82, 180, 1) + 360) % 360).toBeCloseTo(180, 9);     // any turn of the compass is the same bearing
  });
});
