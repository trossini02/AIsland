import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import type { AgentBody, Item, ItemKind } from '../shared/entities';
import { dist2 } from '../shared/geometry';
import { type Activity, stepAgent } from './movement';
import { breakBigRock, type Flight, type Landing, launchVelocity, stepItem, THROW } from './physics';
import { Rng } from './rng';
import { makeWorld, withAgent } from './testing';
import type { World } from './world';

/** Puts a new item in the agent's hand and launches it like the throw tool will. */
function throwFrom(w: World, a: AgentBody, kind: ItemKind, bearing: number, elevation: number, strength: number) {
  const item = w.addItem(kind, { x: a.pos.x, y: a.pos.y, h: a.pos.h + THROW.handHeight });
  item.vel = launchVelocity(bearing, elevation, strength, a, kind === 'big_rock');
  const f: Flight = { itemId: item.id, throwerId: a.id, start: { ...item.pos }, maxH: item.pos.h, startT: w.t, bounces: 0 };
  return { item, f };
}

/** Steps the item (and anything in `each`) until it lands. */
function fly(w: World, item: Item, f: Flight, dt = 0.01, each?: () => void): Landing {
  for (let n = 0; n < 60 / dt; n++) {
    each?.();
    const landing = stepItem(w, item, f, dt);
    w.clock.advance(dt);
    if (landing) return landing;
  }
  throw new Error('the item never landed');
}

const onCellCentre = (v: number) => {
  const r = Math.abs((v - 0.125) % 0.25);
  return Math.min(r, 0.25 - r) < 1e-9;
};

describe('launchVelocity', () => {
  it('maps strength to speed along the compass bearing', () => {
    const w = makeWorld('flat'); const standing = withAgent(w);
    const v = launchVelocity(90, 45, 1, standing, false);
    expect(Math.hypot(v.x, v.y, v.h)).toBeCloseTo(18, 1);
    expect(v.x).toBeCloseTo(12.73, 1);
    expect(v.y).toBeCloseTo(0, 6);
    const north = launchVelocity(0, 0, 0, standing, false);
    expect(north.y).toBeCloseTo(-THROW.minSpeed, 6);
    expect(Math.hypot(...Object.values(launchVelocity(90, 45, 1, standing, true)))).toBeCloseTo(18 * THROW.heavyFactor, 6);
  });

  it("adds the thrower's own velocity", () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    a.vel = { x: 1, y: 2, h: 3 };
    const v = launchVelocity(0, 90, 0, a, false);
    expect(v).toMatchObject({ x: expect.closeTo(1, 6), y: expect.closeTo(2, 6), h: expect.closeTo(3 + THROW.minSpeed, 6) });
  });
});

describe('stepItem', () => {
  it('a 45° throw at full strength flies about 34.5 m', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    a.pos = { x: -20, y: 0, h: 1 };
    const { item, f } = throwFrom(w, a, 'stone', 90, 45, 1);
    const landing = fly(w, item, f);
    expect(landing.distanceM).toBeGreaterThan(33);
    expect(landing.distanceM).toBeLessThan(36);
    expect(landing).toMatchObject({ inWater: false, caughtBy: null, surface: 'grass' });
    expect(landing.pos.h).toBeCloseTo(1, 6);
    expect(item.vel).toBeNull();
    expect(item.pos).toEqual(landing.pos);
  });

  it('is stable at the production step of 0.1 s', () => {
    const run = (dt: number) => {
      const w = makeWorld('flat'); const a = withAgent(w);
      a.pos = { x: -20, y: 0, h: 1 };
      const { item, f } = throwFrom(w, a, 'stone', 90, 45, 1);
      return fly(w, item, f, dt);
    };
    const fine = run(0.01);
    const coarse = run(0.1);
    expect(coarse.distanceM).toBeCloseTo(fine.distanceM, 1);
    expect(coarse.maxHeightM).toBeCloseTo(fine.maxHeightM, 1);
  });

  it('straight up at full strength reaches about 18 m and the thrower catches it', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    const { item, f } = throwFrom(w, a, 'ball', 0, 90, 1);
    const landing = fly(w, item, f);
    expect(landing.maxHeightM).toBeGreaterThan(17.7);
    expect(landing.maxHeightM).toBeLessThan(18.3);
    expect(landing.caughtBy).toBe(a.id);
    expect(item.heldBy).toBe(a.id);
    expect(a.inventory).toContain(item.id);
  });

  it('a walking thrower or one with a full bag does not catch', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    a.anim = 'walk';
    const first = throwFrom(w, a, 'ball', 0, 90, 0.5);
    expect(fly(w, first.item, first.f).caughtBy).toBeNull();
    a.anim = 'idle';
    a.inventory = (['stone', 'stick', 'shell', 'axe', 'pickaxe'] as const).map((k) => w.addItem(k, { ...a.pos }).id);   // 5 slots (Task 3.6)
    const second = throwFrom(w, a, 'ball', 0, 90, 0.5);
    expect(fly(w, second.item, second.f).caughtBy).toBeNull();
  });

  it('a throw made 0.1 s into a jump goes at least 3 m higher', () => {
    const standing = (() => {
      const w = makeWorld('flat'); const a = withAgent(w);
      const { item, f } = throwFrom(w, a, 'ball', 0, 90, 1);
      return fly(w, item, f).maxHeightM;
    })();

    const w = makeWorld('flat'); const a = withAgent(w);
    let jump: Activity | null = { kind: 'jump', startedT: w.t };
    const stepJump = () => {
      if (jump && stepAgent(w, a, jump, 0.01).done) jump = null;
    };
    for (let n = 0; n < Math.round(0.1 / 0.01); n++) { stepJump(); w.clock.advance(0.01); }   // JUMP_FOLLOW_UP
    expect(a.vel.h).toBeGreaterThan(2.5);
    const { item, f } = throwFrom(w, a, 'ball', 0, 90, 1);
    const landing = fly(w, item, f, 0.01, stepJump);
    expect(landing.maxHeightM).toBeGreaterThanOrEqual(standing + 3.0);
  });

  it('a ball dropped from 3 m bounces, then comes to rest', () => {
    const w = makeWorld('flat');
    const ball = w.addItem('ball', { x: 0.3, y: 0.3, h: 4 });
    ball.vel = { x: 0, y: 0, h: 0 };
    const f: Flight = { itemId: ball.id, throwerId: null, start: { ...ball.pos }, maxH: 4, startT: 0, bounces: 0 };
    const landing = fly(w, ball, f);
    expect(f.bounces).toBeGreaterThanOrEqual(1);
    expect(landing.pos.h).toBeCloseTo(1, 6);
    expect(landing.maxHeightM).toBeCloseTo(3, 6);
    expect(ball.vel).toBeNull();
  });

  it('a block snaps to its cell centre and lands at the resting height', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    w.addItem('block', { x: 2.1, y: 0.1, h: 1 });                    // one block already lies there
    const expected = w.restingHeight(2.1, 0.1);
    const dropped = w.addItem('block', { x: 2.2, y: 0.05, h: 5 });
    dropped.vel = { x: 0, y: 0, h: 0 };
    const landing = fly(w, dropped, { itemId: dropped.id, throwerId: null, start: { ...dropped.pos }, maxH: 5, startT: 0, bounces: 0 });
    expect(landing.pos.h).toBe(expected);
    expect(expected).toBeCloseTo(1.25, 9);
    expect(onCellCentre(landing.pos.x) && onCellCentre(landing.pos.y)).toBe(true);

    const thrown = throwFrom(w, a, 'block', 70, 30, 0.3);
    const l2 = fly(w, thrown.item, thrown.f);
    expect(onCellCentre(l2.pos.x)).toBe(true);
    expect(onCellCentre(l2.pos.y)).toBe(true);
    expect(l2.pos.h).toBeCloseTo(1, 9);
  });

  it('stops at a solid wall and rests on solid voxels, roofs included (Ruling O)', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    const [wi, wj, wk] = w.grid.cellOf(3.1, 0, 1);
    for (let dj = -8; dj <= 8; dj++) for (let k = wk; k < wk + 16; k++) w.grid.set(wi, wj + dj, k, B.Stone);
    const { item, f } = throwFrom(w, a, 'stone', 90, 20, 0.6);
    const landing = fly(w, item, f);
    expect(landing.pos.x).toBeLessThan(3);
    expect(landing.pos.h).toBeCloseTo(1, 6);

    const [ri, rj, rk] = w.grid.cellOf(-3.1, 0.1, 2.1);
    w.grid.set(ri, rj, rk, B.Roof);                                    // a roof voxel, top face at 2.25
    const s = w.addItem('stone', { x: -3.1, y: 0.1, h: 5 });
    s.vel = { x: 0, y: 0, h: 0 };
    const onRoof = fly(w, s, { itemId: s.id, throwerId: null, start: { ...s.pos }, maxH: 5, startT: 0, bounces: 0 });
    expect(onRoof.pos.h).toBeCloseTo(2.25, 6);
    expect(onRoof.surface).toBe('roof');
  });

  describe('on the full island, thrown east from (44,3) into the sea, clear of the dock', () => {
    const setup = () => {
      const w = makeWorld('full'); const a = withAgent(w);
      a.pos = { x: 44, y: 3, h: w.grid.standH(44, 3) };
      return { w, a };
    };

    it('a stone sinks', () => {
      const { w, a } = setup();
      const { item, f } = throwFrom(w, a, 'stone', 90, 45, 0.4);
      const landing = fly(w, item, f);
      expect(landing.inWater).toBe(true);
      expect(landing.pos.h).toBeLessThan(0);
    });

    it('a ball floats', () => {
      const { w, a } = setup();
      const { item, f } = throwFrom(w, a, 'ball', 90, 45, 0.4);
      const landing = fly(w, item, f);
      expect(landing.inWater).toBe(true);
      expect(landing.pos.h).toBeCloseTo(0, 6);
      expect(landing.surface).toBe('the sea');
    });

    it('a throw past the boundary drops straight down inside it (Ruling E)', () => {
      const { w, a } = setup();
      const { item, f } = throwFrom(w, a, 'stone', 90, 45, 1);
      const landing = fly(w, item, f, 0.1);
      expect(Math.hypot(landing.pos.x, landing.pos.y)).toBeLessThan(w.boundaryR + 0.5);
      expect(landing.inWater).toBe(true);
    });
  });
});

describe('breakBigRock', () => {
  it('a hard fall breaks off 1–3 blocks within 1.5 m; a soft one breaks nothing', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const w = makeWorld('flat');
      const rock = w.addItem('big_rock', { x: 0.4, y: -0.3, h: 1 });
      const blocks = breakBigRock(w, rock, 1.0, new Rng(seed));
      expect(blocks.length).toBeGreaterThanOrEqual(1);
      expect(blocks.length).toBeLessThanOrEqual(3);
      for (const b of blocks) {
        expect(b.kind).toBe('block');
        expect(w.items.get(b.id)).toBe(b);
        expect(dist2(b.pos, rock.pos)).toBeLessThanOrEqual(1.5);
        expect(onCellCentre(b.pos.x) && onCellCentre(b.pos.y)).toBe(true);
        expect(b.pos.h).toBeGreaterThanOrEqual(1);
      }
      expect(w.items.has(rock.id)).toBe(true);
    }
    const w = makeWorld('flat');
    const rock = w.addItem('big_rock', { x: 0, y: 0, h: 1 });
    expect(breakBigRock(w, rock, 0.2, new Rng(1))).toEqual([]);
  });
});
