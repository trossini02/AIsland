import { beforeAll, describe, expect, it } from 'vitest';
import { nearPlaceIn } from '../run/interview';
import { bigWorld, defaultRunConfig, fullWorld } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { XY } from '../shared/geometry';
import { buildObservation, historyForm, type ObservationInput } from './observe';
import { makeWorld, withAgent } from './testing';
import { executeCall } from './tools/registry';
import { ALL_TOOLS } from './tools/index';
import { makeRig } from './tools/testkit';
import { generateWorld } from './worldgen';
import { BIG } from './worldgen/bigLayout';
import { FULL } from './worldgen/layout';
import { World } from './world';

// Task PV: agents see the island's paths (the mountain trail above all), how high they stand and which way doors face.

/** A point on the trail's centreline, `phi` radians up its spiral from the foot (the spiral terrain.ts draws). */
function trailAt(M: { c: XY; trailStart: XY }, phi: number): XY {
  const t0 = Math.atan2(M.trailStart.y - M.c.y, M.trailStart.x - M.c.x);
  const r0 = Math.hypot(M.trailStart.x - M.c.x, M.trailStart.y - M.c.y);
  const r = r0 - ((r0 - 2.25) * phi) / (4 * Math.PI);
  return { x: M.c.x + r * Math.cos(t0 - phi), y: M.c.y + r * Math.sin(t0 - phi) };
}

/** The agent's observation standing on the ground at `at`; `rulesVersion` as a run passes it (none: as before Task PV). */
function seenAt(w: World, a: AgentBody, at: XY, rulesVersion?: number, more: Partial<ObservationInput> = {}): string {
  a.pos = { x: at.x, y: at.y, h: w.grid.surfaceH(at.x, at.y) };
  return buildObservation({ world: w, agent: a, results: [], heard: [], events: [], nudge: false, notebookLength: 0, ...(rulesVersion === undefined ? {} : { rulesVersion }), ...more });
}

/** The YOU SEE bullets of an observation. */
function seeLines(obs: string): string[] {
  const lines = obs.split('\n');
  const from = lines.findIndex((l) => l.startsWith('YOU SEE ('));
  const out: string[] = [];
  for (const l of lines.slice(from + 1)) {
    if (!l.startsWith('- ')) break;
    out.push(l.slice(2));
  }
  return out;
}
const youLine = (obs: string): string => obs.split('\n').find((l) => l.startsWith('YOU: '))!;

const TRAIL_LINE = /^mountain trail: a gravel path winding up to the lookout, nearest \d+ m [a-z-]+$/;
const ON_TRAIL_LINE = /^mountain trail: a gravel path winding up to the lookout, right here \((uphill [a-z-]+)?(, )?(downhill [a-z-]+)?\)$/;

let full: World;
let big: World;
let red: AgentBody;
let bigRed: AgentBody;
beforeAll(() => {
  full = makeWorld('full');
  red = withAgent(full, 'Red');
  const cfg = bigWorld(1);
  big = new World(cfg, generateWorld(cfg), 3600);
  bigRed = withAgent(big, 'Red');
});

describe('the mountain trail in YOU SEE (Task PV)', () => {
  it('shows one line at the trail foot that names the lookout, in place of the trail\'s place line', () => {
    const seen = seeLines(seenAt(full, red, { x: -0.5, y: -4.5 }, 4));
    expect(seen.filter((l) => l.startsWith('mountain trail'))).toHaveLength(1);
    expect(seen).toContainEqual(expect.stringMatching(TRAIL_LINE));
    expect(seen.some((l) => l.startsWith('mountain trail (place)'))).toBe(false);
  });

  it('on the trail, says so in YOU and which way the trail goes up and down', () => {
    for (const [w, a, M] of [[full, red, FULL.mountain], [big, bigRed, BIG.mountain]] as const) {
      const obs = seenAt(w, a, trailAt(M, 2 * Math.PI), 4);
      expect(youLine(obs)).toMatch(/standing on the mountain trail[ .]/);
      const line = seeLines(obs).find((l) => l.startsWith('mountain trail'));
      expect(line).toMatch(ON_TRAIL_LINE);
      expect(line).toMatch(/uphill [a-z-]+, downhill [a-z-]+/);
    }
  });

  it('at the trail\'s start, YOU says it is on the trail, and still near the trail\'s place, which the report reads', () => {
    const obs = seenAt(full, red, FULL.mountain.trailStart, 4);
    expect(youLine(obs)).toMatch(/standing on the mountain trail near the mountain trail\. Holding/);
    expect(nearPlaceIn(obs)?.name).toBe('mountain trail');
  });

  it('beside the trail, off it, is not on it', () => {
    const you = youLine(seenAt(full, red, { x: -0.5, y: -4.5 }, 4));
    expect(you).not.toMatch(/on the mountain trail/);
  });
});

describe('dirt paths in YOU SEE (Task PV)', () => {
  it('names a path by its two ends with its nearest point', () => {
    const seen = seeLines(seenAt(full, red, { x: 5, y: 4.5 }, 4));
    expect(seen).toContain('path: house to the pond, nearest 2 m north');
  });

  it('names the Big island\'s lanes too, and never a door\'s short stub', () => {
    expect(seeLines(seenAt(big, bigRed, { x: -7, y: -12 }, 4))).toContain('path: lake to the mountain trail, right here');
    expect(seeLines(seenAt(big, bigRed, { x: -10, y: -12 }, 4))).toContainEqual(expect.stringMatching(/^path: lake to the mountain trail, nearest 3 m east$/));
    const square = seeLines(seenAt(big, bigRed, { x: 28, y: 29 }, 4));
    expect(square.filter((l) => l.startsWith('path: ')).every((l) => !/door/.test(l))).toBe(true);
  });

  it('keeps to the 15 lines: path lines count, and at most three show', () => {
    for (const at of [{ x: 28, y: 29 }, { x: 15.75, y: 44 }, { x: 12, y: 8 }]) {
      const w = at.x === 12 ? full : big;
      const seen = seeLines(seenAt(w, w === full ? red : bigRed, at, 4));
      expect(seen.length).toBeLessThanOrEqual(15);
      expect(seen.filter((l) => l.startsWith('path: ') || l.startsWith('mountain trail:')).length).toBeLessThanOrEqual(3);
    }
  });
});

describe('people never push out a place or a path (Task PV; final tools review M3)', () => {
  it('with ten agents round the trail foot, every place and path line an agent alone sees still shows', () => {
    const w = makeWorld('full');
    const names = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink', 'Teal', 'Brown', 'Grey'];
    const [me, ...others] = names.map((n) => withAgent(w, n));
    const foot = { x: -0.5, y: -4.5 };
    const alone = seeLines(seenAt(w, me, foot, 4));
    others.forEach((a, k) => { const at = { x: foot.x + 2 + (k % 3) * 1.5, y: foot.y + 1 + Math.floor(k / 3) * 1.5 }; a.pos = { ...at, h: w.grid.surfaceH(at.x, at.y) }; });
    const crowd = seeLines(seenAt(w, me, foot, 4));
    expect(crowd.filter((l) => / \(agent[,;)]/.test(l))).toHaveLength(9);
    const kept = alone.filter((l) => / \(place\)/.test(l) || /^(path|mountain trail): /.test(l));
    expect(kept.length).toBeGreaterThan(3);
    expect(crowd).toEqual(expect.arrayContaining(kept));
    expect(crowd).toContainEqual(expect.stringMatching(TRAIL_LINE));
  });

  it('with older rules, people push out the farthest lines as before', () => {
    const w = makeWorld('full');
    const [me, ...others] = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink', 'Teal', 'Brown', 'Grey'].map((n) => withAgent(w, n));
    const foot = { x: -0.5, y: -4.5 };
    others.forEach((a, k) => { const at = { x: foot.x + 2 + (k % 3) * 1.5, y: foot.y + 1 + Math.floor(k / 3) * 1.5 }; a.pos = { ...at, h: w.grid.surfaceH(at.x, at.y) }; });
    expect(seeLines(seenAt(w, me, foot))).toHaveLength(15);
  });
});

describe('height in YOU (Task PV)', () => {
  it('gives the height above the sea in whole metres above 2 m, and nothing lower', () => {
    expect(youLine(seenAt(full, red, FULL.mountain.c, 4))).toMatch(/^YOU: at \(3\.0, -18\.0\), \d+ m up, standing on snow/);
    expect(youLine(seenAt(full, red, { x: 0, y: 45.5 }, 4))).not.toMatch(/ m up/);
    expect(youLine(seenAt(full, red, { x: 3.5, y: 15 }, 4))).not.toMatch(/ m up/);
    const at = (h: number) => youLine(buildObservation({ world: full, agent: { ...red, pos: { ...red.pos, h } }, results: [], heard: [], events: [], nudge: false, notebookLength: 0, rulesVersion: 4 }));
    expect(at(2.4)).not.toMatch(/ m up/);
    expect(at(2.6)).toMatch(/, 3 m up, /);
  });
});

describe('which way a building\'s door faces (Task PV)', () => {
  it('says it on the building\'s line, for each side', () => {
    const cases: [XY, RegExp][] = [
      [{ x: 28, y: 14 }, /^town hall \(place\) \d+ m [a-z-]+, door on the south side$/],
      [{ x: 40, y: 21 }, /^police station \(place\) \d+ m [a-z-]+, door on the west side$/],
      [{ x: 16, y: 21 }, /^library \(place\) \d+ m [a-z-]+, door on the east side$/],
      [{ x: 28, y: 31 }, /^shop \(place\) \d+ m [a-z-]+, door on the north side$/],
      [{ x: 1.5, y: 44 }, /^home 1 \(place\) \d+ m [a-z-]+, door on the north side$/],
    ];
    for (const [at, line] of cases) expect(seeLines(seenAt(big, bigRed, at, 4))).toContainEqual(expect.stringMatching(line));
    expect(seeLines(seenAt(full, red, { x: 14, y: 7.5 }, 4))).toContainEqual(expect.stringMatching(/^house \(place\) \d+ m north, door on the south side$/));
  });
});

describe('older rules see as before (R-OF8, Task PV)', () => {
  it('without the run\'s rules, or with rules before 4, nothing new shows', () => {
    const spots: [World, AgentBody, XY][] = [
      [full, red, { x: -0.5, y: -4.5 }], [full, red, trailAt(FULL.mountain, 2 * Math.PI)], [full, red, { x: 5, y: 4.5 }], [big, bigRed, { x: 28, y: 14 }],
    ];
    for (const [w, a, at] of spots) {
      const before = seenAt(w, a, at);
      expect(seenAt(w, a, at, 3)).toBe(before);
      expect(before).not.toMatch(/ m up|path: |mountain trail: |door on the|on the mountain trail/);
    }
    // The history's short form keeps the old YOU line too.
    const short = historyForm({ world: full, agent: red, results: [], heard: [], events: [], nudge: false, notebookLength: 0 });
    expect(short).not.toMatch(/ m up|on the mountain trail/);
  });

  it('check_map and examine say how the lookout is reached only from rules 4 on', () => {
    const rig = makeRig();
    const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, ALL_TOOLS).message;
    const map = call('check_map');
    expect(map).toMatch(/^- mountain trail: \d+ m [a-z-]+ \(a gravel path winding up to the lookout\)$/m);
    expect(map).toMatch(/^- lookout: \d+ m [a-z-]+ \(reached by the mountain trail\)$/m);
    rig.ctx.agent.pos = { x: 3, y: -14, h: rig.ctx.world.grid.surfaceH(3, -14) };
    expect(call('examine', { target: 'lookout' })).toMatch(/It is reached by the mountain trail\.$/);
    rig.ctx.run = { ...defaultRunConfig(fullWorld(1)), rulesVersion: 3 };
    expect(call('examine', { target: 'lookout' })).not.toMatch(/reached by/);
    expect(call('check_map')).not.toMatch(/winding up|reached by/);
  });
});
