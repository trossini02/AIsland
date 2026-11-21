import { describe, expect, it } from 'vitest';
import { bearingDeg, compass8, describeOffset, dist2, dist3 } from './geometry';

describe('geometry', () => {
  it('bearing: 0 north, 90 east, 180 south, 270 west', () => {
    expect(bearingDeg({ x: 0, y: 0 }, { x: 0, y: -1 })).toBe(0);
    expect(bearingDeg({ x: 0, y: 0 }, { x: 1, y: 0 })).toBe(90);
    expect(bearingDeg({ x: 0, y: 0 }, { x: 0, y: 1 })).toBe(180);
    expect(bearingDeg({ x: 0, y: 0 }, { x: -1, y: 0 })).toBe(270);
  });
  it('describeOffset', () => {
    expect(describeOffset({ x: 0, y: 0 }, { x: 8.6, y: -8.6 })).toBe('12 m north-east');
    expect(describeOffset({ x: 0, y: 0 }, { x: 0.3, y: 0 })).toBe('right here');
  });
  it('compass8 covers all directions', () => {
    expect(compass8(0)).toBe('north');
    expect(compass8(359)).toBe('north');
    expect(compass8(135)).toBe('south-east');
    expect(compass8(225)).toBe('south-west');
    expect(compass8(315)).toBe('north-west');
  });
  it('distances', () => {
    expect(dist2({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(dist3({ x: 0, y: 0, h: 0 }, { x: 2, y: 3, h: 6 })).toBe(7);
  });
});
