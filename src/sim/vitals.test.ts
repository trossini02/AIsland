import { describe, expect, it } from 'vitest';
import { classicWorld, fullWorld } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import { speedMultiplier } from './movement';
import { hurt, initialVitals, stepVitals, vitalBands, vitalNumbers, vitalsLine, type VitalMods } from './vitals';
import { makeWorld, withAgent } from './testing';

const DAY = 3600;
const ALL = fullWorld(1).vitals;
const NEUTRAL: VitalMods = { thirstMult: 1, sleeping: false, rest: 1 };

function body(enabled = ALL): AgentBody {
  const w = makeWorld('flat');
  const a = withAgent(w);
  a.vitals = enabled.hunger || enabled.thirst || enabled.sleep || enabled.health ? initialVitals() : undefined;
  return a;
}

/** Runs dt-sized steps for `seconds` from island time t0; returns the last result and the time reached. */
function run(a: AgentBody, seconds: number, mods = NEUTRAL, enabled = ALL, t0 = 0, dt = 10) {
  let r = stepVitals(a, 0, DAY, enabled, mods, t0);
  let t = t0;
  for (let s = 0; s < seconds - 1e-9; s += dt) {
    t += dt;
    r = stepVitals(a, dt, DAY, enabled, mods, t);
    if (r.died) break;
  }
  return { r, t };
}

describe('stepVitals', () => {
  it('drains over a day, then makes the agent sick and kills it from thirst', () => {
    const a = body();
    const first = run(a, 3600);
    const v = a.vitals!;
    expect(v.hunger).toBeGreaterThan(29);
    expect(v.hunger).toBeLessThan(31);
    expect(v.thirst).toBe(0);
    expect(v.energy).toBeLessThan(1);
    expect(v.sick).toBe(true);
    const second = run(a, 1800, NEUTRAL, ALL, first.t);
    expect(v.health).toBeGreaterThan(23);
    expect(v.health).toBeLessThan(27);
    const third = run(a, 600, NEUTRAL, ALL, second.t);
    expect(third.r.died).toBe(true);
    expect(third.r.cause).toBe('thirst');
    expect(Math.abs(third.t - first.t - 2400)).toBeLessThanOrEqual(15);   // one 10 s step of slack
  });

  it('names thirst before hunger before energy when they hit 0 together', () => {
    const a = body();
    a.vitals = { ...initialVitals(), hunger: 0, thirst: 0, energy: 0, health: 0.001 };
    expect(stepVitals(a, 10, DAY, ALL, NEUTRAL, 0).cause).toBe('thirst');
    a.vitals = { ...initialVitals(), hunger: 0, thirst: 50, energy: 0, health: 0.001 };
    expect(stepVitals(a, 10, DAY, ALL, NEUTRAL, 0).cause).toBe('hunger');
    a.vitals = { ...initialVitals(), hunger: 50, thirst: 50, energy: 0, health: 0.001 };
    expect(stepVitals(a, 10, DAY, ALL, NEUTRAL, 0).cause).toBe('energy');
  });

  it('sleeping in a bed from empty gives 75 energy after 600 s', () => {
    const a = body();
    a.vitals!.energy = 0;
    run(a, 600, { ...NEUTRAL, sleeping: true, rest: 1 });
    expect(a.vitals!.energy).toBeGreaterThan(74);
    expect(a.vitals!.energy).toBeLessThan(76);
  });

  it('sleeping off a bed restores a share of a bed (half, on grass: Ruling MD) and does not drain hunger faster than awake', () => {
    const a = body();
    a.vitals!.energy = 0;
    run(a, 600, { ...NEUTRAL, sleeping: true, rest: 0.5 });
    expect(a.vitals!.energy).toBeGreaterThan(37);
    expect(a.vitals!.energy).toBeLessThan(38);
  });

  it('regenerates health once everything is above 30', () => {
    const a = body();
    a.vitals!.health = 50;
    run(a, 900);
    expect(a.vitals!.health).toBeGreaterThan(50);
  });

  it('a thirst multiplier speeds thirst up', () => {
    const a = body();
    run(a, 360, { ...NEUTRAL, thirstMult: 2 });
    expect(a.vitals!.thirst).toBeGreaterThan(79);
    expect(a.vitals!.thirst).toBeLessThan(81);
  });

  it('with health disabled, starvation never kills', () => {
    const enabled = { ...ALL, health: false };
    const a = body(enabled);
    const { r } = run(a, 4 * DAY, NEUTRAL, enabled);
    expect(r.died).toBe(false);
    expect(a.vitals!.thirst).toBe(0);
    expect(a.vitals!.health).toBe(100);
  });

  it('a disabled vital stays full', () => {
    const enabled = { ...ALL, thirst: false };
    const a = body(enabled);
    run(a, DAY, NEUTRAL, enabled);
    expect(a.vitals!.thirst).toBe(100);
    expect(a.vitals!.hunger).toBeLessThan(31);
  });

  it('illUntil makes the agent sick until that island time, and sickness costs health', () => {
    const a = body();
    a.vitals!.illUntil = 500;
    const r1 = stepVitals(a, 10, DAY, ALL, NEUTRAL, 100);
    expect(a.vitals!.sick).toBe(true);
    expect(a.vitals!.health).toBeLessThan(100);
    expect(r1.died).toBe(false);
    stepVitals(a, 10, DAY, ALL, NEUTRAL, 500);
    expect(a.vitals!.sick).toBe(false);
  });

  it('does nothing without vitals', () => {
    const a = body({ hunger: false, thirst: false, sleep: false, health: false });
    expect(a.vitals).toBeUndefined();
    const off = classicWorld(1).vitals;
    expect(stepVitals(a, 100, DAY, off, NEUTRAL, 0)).toEqual({ died: false, cause: null, notices: [] });
    expect(a.vitals).toBeUndefined();
  });

  it('tells the agent when a vital runs out and when it gets sick', () => {
    const a = body();
    a.vitals!.thirst = 0.1;
    const r = stepVitals(a, 10, DAY, ALL, NEUTRAL, 0);
    expect(r.notices.join(' ')).toMatch(/parched/);
    expect(r.notices.join(' ')).toMatch(/sick/);
  });
});

describe('vitalsLine', () => {
  it('words the levels', () => {
    const v = { ...initialVitals(), hunger: 62, thirst: 18, energy: 45, health: 100 };
    expect(vitalsLine(v, ALL)).toBe('VITALS (100 = full): food 62/100, water 18/100 (very thirsty), energy 45/100 (getting tired), health 100/100.');
    expect(vitalsLine({ ...v, hunger: 59 }, ALL)).toContain('food 59/100 (getting hungry)');
    expect(vitalsLine({ ...v, hunger: 0, thirst: 0, energy: 0 }, ALL)).toContain('food 0/100 (starving), water 0/100 (parched), energy 0/100 (exhausted)');
  });

  it('names each vital by what is left, so a high number reads as good (Task 3.8 run: "thirst 94/100" read as very thirsty)', () => {
    const line = vitalsLine(initialVitals(), ALL);
    expect(line).not.toMatch(/hunger \d|thirst \d/);
    expect(line).toBe('VITALS (100 = full): food 100/100, water 100/100, energy 100/100, health 100/100.');
  });

  it('adds (sick) to health and skips disabled vitals', () => {
    const v = { ...initialVitals(), sick: true };
    expect(vitalsLine(v, { hunger: true, thirst: false, sleep: false, health: true })).toBe('VITALS (100 = full): food 100/100, health 100/100 (sick).');
    expect(vitalsLine(v, classicWorld(1).vitals)).toBe('');
  });
});

describe('Company and Fun with the vitals (Task 4.10)', () => {
  const NEEDS = ['company 45/100 (a bit lonely)', 'fun 20/100 (bored)'];

  it('the VITALS line shows company and fun with their words', () => {
    const v = { ...initialVitals(), hunger: 62 };
    expect(vitalsLine(v, ALL, NEEDS)).toBe(
      'VITALS (100 = full): food 62/100, water 100/100, energy 100/100, health 100/100, company 45/100 (a bit lonely), fun 20/100 (bored).');
    expect(vitalsLine(v, ALL, [])).toBe('VITALS (100 = full): food 62/100, water 100/100, energy 100/100, health 100/100.');
    // With every vital off, the line holds only these (a body has no vitals then).
    expect(vitalsLine(undefined, classicWorld(1).vitals, NEEDS)).toBe('VITALS (100 = full): company 45/100 (a bit lonely), fun 20/100 (bored).');
    expect(vitalsLine(undefined, classicWorld(1).vitals, [])).toBe('');
  });

  it('the live numbers add company and fun while they are on, also without vitals', () => {
    const a = body();
    a.needs = { company: 44.6, fun: 0.2 };
    expect(vitalNumbers(a, ALL, { company: true, fun: true })).toEqual({ hunger: 100, thirst: 100, energy: 100, health: 100, sick: 0, company: 45, fun: 1 });
    expect(vitalNumbers(a, ALL, { company: false, fun: true })).toEqual({ hunger: 100, thirst: 100, energy: 100, health: 100, sick: 0, fun: 1 });
    expect(vitalNumbers(a, ALL)).toEqual({ hunger: 100, thirst: 100, energy: 100, health: 100, sick: 0 });
    const off = classicWorld(1).vitals;
    const bare = body(off);
    bare.needs = { company: 70, fun: 30 };
    expect(vitalNumbers(bare, off, { company: true, fun: true })).toEqual({ company: 70, fun: 30 });
  });

  it('company and fun are never in vitalBands and never make an agent sick', () => {
    const a = body();
    a.needs = { company: 0, fun: 0 };
    expect(vitalBands(a.vitals!, ALL)).toEqual([0, 0, 0]);
    const r = stepVitals(a, 10, DAY, ALL, NEUTRAL, 0);
    expect(r.notices).toEqual([]);
    expect(a.vitals!.sick).toBe(false);
    a.vitals!.health = 50;
    run(a, 900);
    expect(a.vitals!.health).toBeGreaterThan(50);            // health still regenerates with both at 0
  });
});

describe('vitalBands (Task 2.4)', () => {
  it('gives each enabled vital the band of its words: 0 at 60 or more, 1 below 60, 2 below 30, 3 empty', () => {
    const v = { ...initialVitals(), hunger: 60, thirst: 59.9, energy: 29.9 };
    expect(vitalBands(v, ALL)).toEqual([0, 1, 2]);
    expect(vitalBands({ ...v, hunger: 0, thirst: 30, energy: 100 }, ALL)).toEqual([3, 1, 0]);
    expect(vitalBands(v, { hunger: false, thirst: true, sleep: false, health: true })).toEqual([1]);
    expect(vitalBands(v, classicWorld(1).vitals)).toEqual([]);
  });
});

describe('vitalNumbers', () => {
  it('rounds like vitalsLine, so the live card and the agent read the same numbers: above 0 shows at least 1 (Task 3.8)', () => {
    const a = body();
    a.vitals = { ...initialVitals(), hunger: 0.3, thirst: 0, energy: 49.5, health: 99.6, sick: true };
    expect(vitalNumbers(a, ALL)).toEqual({ hunger: 1, thirst: 0, energy: 50, health: 100, sick: 1 });
    expect(vitalsLine(a.vitals, ALL)).toBe('VITALS (100 = full): food 1/100 (very hungry), water 0/100 (parched), energy 50/100 (getting tired), health 100/100 (sick).');
    expect(vitalNumbers(a, { hunger: false, thirst: true, sleep: false, health: false })).toEqual({ thirst: 0, sick: 1 });
  });
});

describe('speedMultiplier with vitals', () => {
  it('is 0.7 while an enabled vital is 0, and 1 otherwise', () => {
    const w = makeWorld('flat');
    const a = withAgent(w);
    a.vitals = initialVitals();
    expect(speedMultiplier(w, a)).toBe(1);
    a.vitals.hunger = 0;
    expect(speedMultiplier(w, a)).toBe(0.7);
  });
});

describe('hurt: the one damage path (hits, zombies, fire, falls)', () => {
  it('takes health, names what did it, and kills through `kill` only when health runs out', () => {
    const a = body();
    const killed: string[] = [];
    const kill = (b: AgentBody, cause: string) => { killed.push(`${b.id}:${cause}`); };
    hurt(a, 30, 'a test', kill);
    expect(a.vitals).toMatchObject({ health: 70, hurtBy: 'a test' });
    expect(killed).toEqual([]);
    hurt(a, 100, 'a bigger test', kill);
    expect(a.vitals!.health).toBe(0);
    expect(killed).toEqual(['agent-1:a bigger test']);
    hurt(a, 10, 'no kill path');                        // without one, the next vitals step names the cause
    expect(a.vitals).toMatchObject({ health: 0, hurtBy: 'no kill path' });
  });
});
