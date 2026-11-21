import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentBody, WorldObject } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { surfaceBelow } from '../movement';
import { makeWorld } from '../testing';
import { stepVitals } from '../vitals';
import type { World } from '../world';
import { ALL_TOOLS } from './index';
import { executeCall } from './registry';
import { vitalMods } from './survival';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const tools = ALL_TOOLS;
const DT = 0.1;
const SOAK = 'You soak in the hot water.';
const OFF = { hunger: false, thirst: false, sleep: false, health: false };

let rig: Rig;
let w: World;
let red: AgentBody;

/** A Full island (every place on) whose vitals are `vitals`, with Red on it. */
function setUp(vitals = { hunger: true, thirst: true, sleep: true, health: true }, dayLengthSec = 3600): void {
  w = makeWorld('full', dayLengthSec);
  w.cfg.vitals = vitals;
  rig = makeRig(w);
  red = rig.ctx.agent;
}

const pool = (): WorldObject => [...w.objects.values()].find((o) => o.kind === 'onsen_pool')!;
/** Puts Red in the middle of the pool, on the water. */
function inPool(): void {
  const p = pool();
  red.pos = { x: p.pos.x, y: p.pos.y, h: surfaceBelow(w, p.pos.x, p.pos.y, p.pos.h + 1) };
}

/** Steps Red's queue, the clock and Red's vitals as the run does, until it is idle. Its result lines, and what the vitals said. */
function soak(maxSeconds = 400): { lines: string[]; notices: string[] } {
  const lines: string[] = [];
  const notices: string[] = [];
  for (let s = 0; s < maxSeconds && (rig.q.current || rig.q.pending.length); s += DT) {
    lines.push(...rig.q.step(rig.ctx, DT, tools));
    w.clock.advance(DT);
    w.clock.t = Math.round(w.clock.t * 1000) / 1000;
    notices.push(...stepVitals(red, DT, w.clock.dayLengthSec, w.cfg.vitals, vitalMods(w, red), w.t).notices);
  }
  return { lines, notices };
}
const bathe = (args: Record<string, unknown> = {}): string[] => rig.q.accept(rig.ctx, [{ tool: 'bathe', args }], tools);
const bathActions = (): Of<'action'>[] => rig.events.filter((e): e is Of<'action'> => e.type === 'action' && e.tool === 'bathe');

describe('bathe', () => {
  beforeEach(() => setUp());

  it('30 minutes while sick from bad food, at health 40: health rises by 15 ± 1 and the sickness is gone (Ruling AN)', () => {
    inPool();
    const v = red.vitals!;
    v.health = 40;
    v.illUntil = w.t + 0.25 * w.clock.dayLengthSec;
    v.sick = true;
    bathe({ minutes: 30 });
    const { lines, notices } = soak();
    expect(v.health - 40).toBeGreaterThanOrEqual(14);
    expect(v.health - 40).toBeLessThanOrEqual(16);
    expect(v.illUntil).toBeNull();
    expect(v.sick).toBe(false);
    expect(notices).toContain('You feel better.');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^bathe: You soaked in the hot water for 30 minutes: health \+1[45] \(now 5[45]\/100\), energy \+0 \(now 100\/100\)\. The food poisoning is gone\.$/);
    expect(bathActions()[0]).toMatchObject({ ok: true, category: 'resting' });
  });

  it('is cured once 10 bath minutes have passed, not before', () => {
    inPool();
    const v = red.vitals!;
    const sickUntil = w.t + 0.25 * w.clock.dayLengthSec;
    v.illUntil = sickUntil;
    bathe({ minutes: 30 });
    const hour = w.clock.dayLengthSec / 24;
    const run = (seconds: number) => {
      for (let s = 0; s < seconds; s += DT) {
        rig.q.step(rig.ctx, DT, tools);
        w.clock.advance(DT);
      }
    };
    run((9.5 / 60) * hour);
    expect(v.illUntil).toBe(sickUntil);
    run((1 / 60) * hour);
    expect(v.illUntil).toBeNull();
  });

  it('5 minutes is too short to cure, and the report says nothing about it', () => {
    inPool();
    const v = red.vitals!;
    const sickUntil = w.t + 0.25 * w.clock.dayLengthSec;
    v.illUntil = sickUntil;
    bathe({ minutes: 5 });
    const { lines } = soak();
    expect(v.illUntil).toBe(sickUntil);
    expect(v.sick).toBe(true);
    expect(lines[0]).not.toContain('poisoning');
  });

  it('cures only food poisoning: an agent sick because its water is empty stays sick', () => {
    inPool();
    const v = red.vitals!;
    v.thirst = 0;
    bathe({ minutes: 30 });
    soak();
    expect(v.illUntil).toBeNull();
    expect(v.sick).toBe(true);
  });

  it('gives back 60 energy an hour: 30 minutes from 50 ends near 78 (the hour of being awake still costs a little)', () => {
    inPool();
    red.vitals!.energy = 50;
    bathe();
    soak();
    expect(red.vitals!.energy).toBeGreaterThan(77);
    expect(red.vitals!.energy).toBeLessThan(79);
  });

  it('reports only the vitals that are on, in its own words', () => {
    setUp({ ...OFF, health: true });
    inPool();
    red.vitals!.health = 50;
    bathe({ minutes: 30 });
    const { lines } = soak();
    expect(lines).toEqual(['bathe: You soaked in the hot water for 30 minutes: health +16 (now 66/100).']);
  });

  it('walks to the pool first, then soaks in it (anim swim)', () => {
    expect(dist2(red.pos, pool().pos)).toBeGreaterThan(10);
    const first = bathe();
    expect(first).toEqual([]);
    const lines: string[] = [];
    for (let s = 0; s < 120 && rig.q.current?.kind !== 'timed'; s += DT) {
      lines.push(...rig.q.step(rig.ctx, DT, tools));
      w.clock.advance(DT);
    }
    expect(lines).toEqual(['bathe: You reached the onsen pool.']);
    expect(rig.q.doing()).toBe('bathing');
    rig.q.step(rig.ctx, DT, tools);
    expect(red.anim).toBe('swim');
    expect(dist2(red.pos, pool().pos)).toBeLessThan(pool().radius);
    lines.push(...stepUntilIdle(rig.q, rig.ctx, tools, 200));
    expect(lines.at(-1)).toMatch(/^bathe: You soaked in the hot water for 30 minutes/);
    expect(bathActions()).toHaveLength(1);
  });

  it('lasts island minutes (Ruling I): 30 minutes on a 30-minute day is 37.5 s', () => {
    setUp(undefined, 1800);
    inPool();
    bathe({ minutes: 30 });
    soak();
    const [done] = bathActions();
    expect(Math.abs(done.t - done.startT! - 37.5)).toBeLessThanOrEqual(0.1 + 1e-9);   // reported at the start of its last 0.1 s step
  });

  it('refuses a jailed agent, an island without the pool (a run saved before the onsen was built) and minutes out of range, plainly', () => {
    inPool();
    const call = (args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool: 'bathe', args }, tools);
    expect(call({ minutes: 2 })).toEqual({ ok: false, message: 'minutes must be between 5 and 60.' });
    expect(call({ minutes: 61 })).toEqual({ ok: false, message: 'minutes must be between 5 and 60.' });
    rig.ctx.sys.jailed = () => true;
    expect(call()).toEqual({ ok: false, message: "You can't bathe while you're in jail." });
    rig.ctx.sys.jailed = () => false;
    w.removeObject(pool().id);
    expect(call()).toEqual({ ok: false, message: "There's no onsen pool on this island." });
  });
});

describe('bathe with the vitals off (Review Focus 4)', () => {
  it('still works, changes nothing and reports the soak', () => {
    setUp(OFF);
    expect(red.vitals).toBeUndefined();
    inPool();
    bathe({ minutes: 30 });
    const { lines } = soak();
    expect(lines).toEqual([`bathe: ${SOAK}`]);
    expect(red.vitals).toBeUndefined();
    expect(bathActions()[0]).toMatchObject({ ok: true, message: SOAK });
  });

  it('with only hunger on, the bath changes nothing it could report, so it reports the soak', () => {
    setUp({ ...OFF, hunger: true });
    inPool();
    const before = { ...red.vitals! };
    bathe({ minutes: 30 });
    const { lines } = soak();
    expect(lines).toEqual([`bathe: ${SOAK}`]);
    expect(red.vitals!.health).toBe(before.health);
    expect(red.vitals!.energy).toBe(before.energy);
  });
});
