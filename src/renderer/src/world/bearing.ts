/** Shortest-way interpolation between two compass bearings in degrees (the agents', zombies' and boats' headings). */
export function lerpBearing(a: number, b: number, t: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return a + d * t;
}
