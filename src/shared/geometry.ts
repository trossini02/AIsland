/** Metres. x points east, y points south (north is -y), h is height up. */
export interface Pos { x: number; y: number; h: number }
export interface XY { x: number; y: number }

export function dist2(a: XY, b: XY): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function dist3(a: Pos, b: Pos): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.h - b.h);
}

/** Compass bearing from -> to: 0 is north (-y), 90 east, clockwise, in [0, 360). */
export function bearingDeg(from: XY, to: XY): number {
  const deg = (Math.atan2(to.x - from.x, -(to.y - from.y)) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

const COMPASS = [
  'north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west',
] as const;

export function compass8(deg: number): string {
  const d = ((deg % 360) + 360) % 360;
  return COMPASS[Math.round(d / 45) % 8];
}

export function describeOffset(from: XY, to: XY): string {
  const d = dist2(from, to);
  if (d < 1) return 'right here';
  return `${Math.round(d)} m ${compass8(bearingDeg(from, to))}`;
}
