import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import type { DailyEventKind } from '../shared/config';
import type { RunEvent, RunEventBody } from '../shared/events';
import { dist2 } from '../shared/geometry';
import { DailyEvents, EVENTS } from './dailyEvents';
import { Rng } from './rng';
import { makeWorld } from './testing';

const KINDS: DailyEventKind[] = ['storm', 'crate', 'heatwave', 'fog', 'fish_run', 'shooting_stars'];

function rig(only: DailyEventKind[], kind: 'flat' | 'full' = 'full', seed = 5) {
  const world = makeWorld(kind);
  for (const k of KINDS) world.cfg.events.daily[k] = only.includes(k);
  const dir = new DailyEvents(new Rng(seed));
  const events: RunEvent[] = [];
  const lines: string[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const run = (seconds: number, dt = 1) => {
    for (let n = 0; n < Math.round(seconds / dt); n++) {
      world.clock.advance(dt);
      lines.push(...dir.step(world, world.cfg, dt, emit));
    }
  };
  const started = () => events.filter((e): e is Extract<RunEvent, { type: 'world_event' }> => e.type === 'world_event');
  return { world, dir, events, lines, run, emit, started };
}

function runUntilActive(r: ReturnType<typeof rig>, kind: DailyEventKind, maxSeconds = 4000): void {
  for (let s = 0; s < maxSeconds && !r.dir.active().some((e) => e.kind === kind); s++) r.run(1);
}

/** Island day (1-based) of island second t, for a clock that starts at 08:00 and a 3600 s day. */
const dayAt = (t: number): number => Math.floor((8 + (t / 3600) * 24) / 24) + 1;

describe('daily events', () => {
  it('over 10 days exactly one event starts per day, always an enabled kind', () => {
    const enabled: DailyEventKind[] = ['storm', 'crate', 'fog', 'shooting_stars'];
    const r = rig(enabled);
    r.run(10 * 3600, 10);
    const days: Record<number, string[]> = {};
    for (const e of r.started()) (days[dayAt(e.t)] ??= []).push(e.kind);
    for (let d = 1; d <= 10; d++) expect(days[d], `day ${d}`).toHaveLength(1);
    for (const e of r.started()) expect(enabled).toContain(e.kind);
  });

  it('day 1 is scheduled at the run start, after now and by 20:00; shooting stars start at 21:00', () => {
    const r = rig(['storm'], 'flat');
    r.run(3600);
    const e = r.started()[0];
    expect(e.kind).toBe('storm');
    expect(e.t).toBeGreaterThan(0);
    expect(e.t).toBeLessThanOrEqual(1800 + 1);                // 20:00 is 1800 s in
    const s = rig(['shooting_stars']);
    s.run(2100);
    const star = s.started()[0];
    expect(star.text).toBe('Shooting stars cross the night sky.');
    expect(Math.abs(star.t - 1950)).toBeLessThanOrEqual(1);   // 21:00 is 1950 s in
  });

  it('a storm puts out the campfire, keeps the house fireplace lit, moves a light item and ends after 2 island hours', () => {
    const r = rig(['storm']);
    const w = r.world;
    const fire = [...w.objects.values()].find((o) => o.kind === 'campfire')!;
    const hearth = [...w.objects.values()].find((o) => o.kind === 'fireplace')!;
    hearth.state.lit = true;
    expect(fire.state.lit).toBe(true);
    // On the village square: (0, 20), where it lay before, is inside home 5 since world version 2, out of the wind (Task 3.5).
    const ball = w.addItem('ball', { x: 0, y: 16, h: w.grid.standH(0, 16) });
    const from = { ...ball.pos };
    runUntilActive(r, 'storm');
    expect(fire.state.lit).toBe(false);
    expect(hearth.state.lit).toBe(true);
    expect(r.dir.mods().sightRange).toBe(10);
    expect(r.dir.mods().firesOut).toBe(true);
    r.run(30);
    expect(dist2(ball.pos, from)).toBeGreaterThan(0.4);
    expect(dist2(ball.pos, from)).toBeLessThanOrEqual(3.01);
    r.run((2 / 24) * 3600 + 5);
    expect(r.dir.active()).toHaveLength(0);
    expect(r.dir.mods().sightRange).toBeNull();
    expect(r.lines.at(-1)).toMatch(/storm/i);
  });

  it('a storm leaves held items, items in the house and heavy ones alone, and puts a relit fire out again', () => {
    const r = rig(['storm']);
    const w = r.world;
    const held = w.addItem('ball', { x: 0, y: 20, h: w.grid.standH(0, 20) });
    held.heldBy = 'agent-1';
    const inside = w.addItem('stick', { x: 14, y: 3, h: w.grid.standH(14, 3) });
    const rock = w.addItem('stone', { x: 2, y: 20, h: w.grid.standH(2, 20) });
    const spots = [held, inside, rock].map((i) => ({ ...i.pos }));
    runUntilActive(r, 'storm');
    const fire = [...w.objects.values()].find((o) => o.kind === 'campfire')!;
    fire.state.lit = true;
    r.run(120);
    [held, inside, rock].forEach((it, i) => expect(it.pos, it.id).toEqual(spots[i]));
    expect(fire.state.lit).toBe(false);
  });

  it('rain reaches nothing indoors: a campfire and a stick in a house stay as they were, one by its door outside does not (Task 3.5)', () => {
    const r = rig(['storm']);
    const w = r.world;
    const door = [...w.objects.values()].find((o) => o.kind === 'door' && o.state.slot === 1)!;
    const n = door.state.side === 'south' ? -1 : 1;                 // home 1's door is in its south wall: in is north
    const at = (dy: number) => ({ x: door.pos.x + 1, y: door.pos.y + n * dy, h: w.grid.standH(door.pos.x + 1, door.pos.y + n * dy) });
    const fireIn = w.addObject('campfire', 'campfire', at(2), 1.5, { lit: true });
    const fireOut = w.addObject('campfire', 'campfire', at(-2), 1.5, { lit: true });
    const stick = w.addItem('stick', at(1.5));                         // light: the wind moves one outdoors
    const from = { ...stick.pos };
    runUntilActive(r, 'storm');
    r.run(120);
    expect(fireIn.state.lit).toBe(true);
    expect(fireOut.state.lit).toBe(false);
    expect(stick.pos).toEqual(from);
  });

  it('a pushed item never leaves the boundary', () => {
    const r = rig(['storm'], 'flat');
    const w = r.world;
    const ball = w.addItem('ball', { x: w.boundaryR - 0.2, y: 0, h: 1 });
    runUntilActive(r, 'storm');
    r.run(300);
    expect(Math.hypot(ball.pos.x, ball.pos.y)).toBeLessThanOrEqual(w.boundaryR + 1e-6);
  });

  it('a crate adds a crate object and 3 items on sand and says where', () => {
    const r = rig(['crate']);
    const w = r.world;
    const items0 = w.items.size;
    runUntilActive(r, 'crate');
    r.run(2);
    const crate = [...w.objects.values()].find((o) => o.kind === 'crate');
    expect(crate?.name).toBe('crate');
    expect(w.items.size).toBe(items0 + 3);
    const onSand = (p: { x: number; y: number }) => {
      const [i, j] = w.grid.cellOf(p.x, p.y, 0);
      return w.grid.get(i, j, w.grid.topSolid(i, j)) === B.Sand;
    };
    expect(onSand(crate!.pos)).toBe(true);
    for (const it of [...w.items.values()].slice(items0)) expect(onSand(it.pos), it.id).toBe(true);
    expect(r.lines.some((l) => /^Something washed ashore on the (south|north|east|west) beach\.$/.test(l))).toBe(true);
    expect(r.started()[0].kind).toBe('crate');
  });

  it('a crate stays among the events that are on for 3 island hours, for the live badge, and changes nothing (Task 3.8)', () => {
    const r = rig(['crate']);
    runUntilActive(r, 'crate');
    const e = r.dir.active().find((x) => x.kind === 'crate')!;
    expect(e).toBeDefined();
    expect(e.endT - e.startT).toBeCloseTo((EVENTS.crateBadgeHours * 3600) / 24);
    expect(EVENTS.crateBadgeHours).toBe(3);
    expect(r.dir.mods()).toEqual({ sightRange: null, thirstMult: 1, fishMult: 1, firesOut: false });
    const lines = r.lines.length;
    r.run(3 * 150 + 5);
    expect(r.dir.active().some((x) => x.kind === 'crate')).toBe(false);
    expect(r.lines).toHaveLength(lines);                     // it ends without a line: nothing changed on the island
  });

  it('a heatwave doubles thirst, fog and fish run set their own numbers', () => {
    const r = rig([]);
    r.dir.force(r.world, 'heatwave', r.emit);
    expect(r.dir.mods()).toMatchObject({ thirstMult: 2, sightRange: null, fishMult: 1, firesOut: false });
    r.dir.force(r.world, 'fog', r.emit);
    r.dir.force(r.world, 'fish_run', r.emit);
    expect(r.dir.mods()).toMatchObject({ sightRange: 6, fishMult: 2 });
    expect(r.dir.active().map((e) => e.kind)).toEqual(['heatwave', 'fog', 'fish_run']);
  });

  it('fog together with a storm gives sight 6; a heatwave with a storm gives thirst x2', () => {
    const r = rig([]);
    r.dir.force(r.world, 'storm', r.emit);
    expect(r.dir.mods().sightRange).toBe(10);
    r.dir.force(r.world, 'fog', r.emit);
    expect(r.dir.mods().sightRange).toBe(6);
    r.dir.force(r.world, 'heatwave', r.emit);
    expect(r.dir.mods().thirstMult).toBe(2);
  });

  it('two thirst multipliers multiply, they are not maxed', () => {
    const r = rig([]);
    r.dir.force(r.world, 'heatwave', r.emit);                          // x2
    r.dir.force(r.world, 'fog', r.emit, { thirstMult: 3 });            // a test-only extra x3
    expect(r.dir.mods().thirstMult).toBe(6);
  });

  it('the combined sight range reaches the clock, which every sight check reads', () => {
    const w = makeWorld('flat');
    expect(w.clock.sightRange()).toBe(15);
    w.clock.eventSight = 6;
    expect(w.clock.sightRange()).toBe(6);
    w.clock.eventSight = 10;
    expect(w.clock.sightRange()).toBe(10);
    w.clock.t = 1800;                                                  // night: 8 m beats a storm's 10
    expect(w.clock.sightRange()).toBe(8);
    w.clock.eventSight = 6;
    expect(w.clock.sightRange()).toBe(6);
    expect(w.clock.sightRange(4)).toBe(4);
  });

  it('with every kind disabled nothing happens', () => {
    const r = rig([]);
    const before = r.world.items.size;
    r.run(3 * 3600, 10);
    expect(r.events).toHaveLength(0);
    expect(r.lines).toHaveLength(0);
    expect(r.dir.active()).toHaveLength(0);
    expect(r.world.items.size).toBe(before);
  });

  it('a kind that cannot happen here (a fish run without a pier) is never picked', () => {
    const r = rig(['fish_run'], 'flat');
    r.run(3 * 3600, 10);
    expect(r.events).toHaveLength(0);
  });

  it('the same seed gives the same schedule', () => {
    const a = rig(KINDS, 'full', 11);
    const b = rig(KINDS, 'full', 11);
    a.run(5 * 3600, 10);
    b.run(5 * 3600, 10);
    const key = (e: RunEvent) => [e.t, e.type === 'world_event' ? e.kind : e.type];
    expect(a.events.map(key)).toEqual(b.events.map(key));
    expect(a.events.length).toBeGreaterThan(0);
  });

  it('survives a snapshot in the middle of a storm and finishes it on time', () => {
    const r = rig(['storm']);
    runUntilActive(r, 'storm');
    r.run(40);
    const saved = JSON.parse(JSON.stringify(r.dir.serialize())) as unknown;
    const endT = r.dir.active()[0].endT;
    const again = new DailyEvents(new Rng(999));
    again.restore(saved);
    expect(again.active()).toEqual(r.dir.active());
    expect(again.mods().sightRange).toBe(10);
    const lines: string[] = [];
    while (r.world.t < endT + 2) {
      r.world.clock.advance(1);
      lines.push(...again.step(r.world, r.world.cfg, 1, () => {}));
    }
    expect(again.active()).toHaveLength(0);
    expect(lines.some((l) => /storm/i.test(l))).toBe(true);
    expect(lines.filter((l) => /breaks over/i.test(l))).toHaveLength(0);     // day 1 is not scheduled again
  });

  it('clear() ends the active events without an end line', () => {
    const r = rig(['fog']);
    runUntilActive(r, 'fog');
    r.dir.clear();
    expect(r.dir.active()).toHaveLength(0);
    expect(r.dir.mods().sightRange).toBeNull();
  });
});
