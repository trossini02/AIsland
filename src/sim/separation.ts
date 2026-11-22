import type { AgentBody } from '../shared/entities';
import { dist2 } from '../shared/geometry';
import { surfaceBelow } from './movement';
import { NavGrid } from './nav';
import type { World } from './world';

/** Metres: no two standing agents end a step closer than this; 0.4 let their drawn heads and bodies overlap (2026-11-22). */
export const MIN_GAP = 0.7;
const SLACK = 0.002;                                   // a little extra so rounding never leaves a pair at 0.3999
const PASSES = 60;
const SAME_FLOOR = 1.0;                                // agents this far apart in height (a floor up) don't crowd each other
const STEP_UP = 1.0;                                   // as in movement.ts: how far above its feet a body follows the floor
const GOLDEN = 137.508 * (Math.PI / 180);
const TURNS = [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2];

/**
 * Bug check 2026-11-14 F4: the bodies whose walk got stuck against someone (the action queue watches for that) and is
 * now going through them; they take no part here until they are past. Not saved: no walk outlives a resume.
 */
const passing = new WeakSet<AgentBody>();
/** Asleep in a bed (Task 2.5): such a body is not pushed. */
const inBed = (a: AgentBody): boolean => !!a.sleep?.bed;
/** Not pushed: asleep in a bed, or lying knocked down (as actionQueue's isStunned; with 0.7 m an attacker would shove it). */
const stays = (w: World, a: AgentBody): boolean => inBed(a) || (typeof a.stunnedUntil === 'number' && w.t < a.stunnedUntil);

/** Lets the agent's walk go through whoever is in its way (true), or ends that (false). */
export function letPass(a: AgentBody, on: boolean): void {
  if (on) passing.add(a);
  else passing.delete(a);
}

/**
 * Moves overlapping agents apart. Only alive agents that are not mid-jump take part, and none whose stuck walk is going
 * through the others (letPass). A push goes only onto ground the agent could step onto (never into a wall, the sea from
 * land, past the island's waters or up a cliff); if it can't, the agent stays put. A sleeper in a bed is never pushed:
 * whoever stands by it gives way, so it stays in its bed and two partners share one (Task 2.5). No randomness: the same
 * crowd always spreads the same way. `nav` is built only if it's needed and not given.
 */
export function separateAgents(w: World, nav?: NavGrid): void {
  const standing = [...w.agents.values()].filter((a) => a.alive && a.anim !== 'jump' && !passing.has(a));
  let grid = nav;
  for (let pass = 0; pass < PASSES; pass++) {
    let moved = false;
    for (let i = 0; i < standing.length; i++) {
      for (let j = i + 1; j < standing.length; j++) {
        const [a, b] = [standing[i], standing[j]];
        if (Math.abs(a.pos.h - b.pos.h) >= SAME_FLOOR) continue;
        const d = dist2(a.pos, b.pos);
        if (d >= MIN_GAP || (stays(w, a) && stays(w, b))) continue;
        grid ??= new NavGrid(w);
        const angle = d > 1e-6 ? Math.atan2(b.pos.y - a.pos.y, b.pos.x - a.pos.x) : (j + 1) * GOLDEN;
        const half = (MIN_GAP + SLACK - d) / 2;
        let gotA = stays(w, a) ? 0 : push(w, grid, a, angle + Math.PI, half);
        let gotB = stays(w, b) ? 0 : push(w, grid, b, angle, half);
        if (gotA === 0 && gotB > 0) gotB += push(w, grid, b, angle, half);      // the other one is stuck: take its share
        else if (gotB === 0 && gotA > 0) gotA += push(w, grid, a, angle + Math.PI, half);
        if (gotA + gotB > 0) moved = true;
      }
    }
    if (!moved) return;
  }
}

/** Shifts the agent `dist` metres towards `angle` (or a nearby angle if that way is shut). Returns how far it went. */
function push(w: World, nav: NavGrid, a: AgentBody, angle: number, dist: number): number {
  for (const turn of TURNS) {
    const [dx, dy] = [Math.cos(angle + turn) * dist, Math.sin(angle + turn) * dist];
    const mid = { x: a.pos.x + dx / 2, y: a.pos.y + dy / 2 };
    const to = { x: a.pos.x + dx, y: a.pos.y + dy };
    if (!w.inBounds(to.x, to.y) || !nav.canShift(a.pos, mid) || !nav.canShift(mid, to)) continue;
    a.pos = { x: to.x, y: to.y, h: surfaceBelow(w, to.x, to.y, a.pos.h + STEP_UP) };
    return dist;
  }
  return 0;
}
