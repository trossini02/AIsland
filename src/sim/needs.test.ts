import { describe, expect, it } from 'vitest';
import { classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { BORED, FUN_TOOLS, LONELY, NEEDS, needsOn, needsParts, noteNeeds, stepNeeds } from './needs';
import { makeWorld, withAgent } from './testing';
import type { World } from './world';

// Task 4.10 (Ruling LI P8): Company and Fun, two needs that move by fixed rates and a fixed table of acts, the same for
// every model, and never touch health.

const DAY = 3600;                                            // a 60-minute island day: an island hour is 150 s
const HOUR = DAY / 24;
const ALONE = { company: true, fun: true, nearOthers: false, music: false, atEvent: false };

function two(): { w: World; red: AgentBody; blue: AgentBody } {
  const w = makeWorld('flat');
  return { w, red: withAgent(w, 'Red'), blue: withAgent(w, 'Blue') };
}

/** Steps the needs for `seconds` in 1 s steps; returns every notice they gave. */
function run(a: AgentBody, seconds: number, s = ALONE): string[] {
  const out: string[] = [];
  for (let t = 0; t < seconds - 1e-9; t += 1) out.push(...stepNeeds(a, 1, DAY, s));
  return out;
}

const speech = (by: AgentId, heardBy: AgentId[], volume: 'say' | 'sing' | 'shout' | 'whisper' = 'say'): RunEvent =>
  ({ t: 0, type: 'speech', agentId: by, volume, text: 'Hello', heardBy });
const action = (by: AgentId, tool: string, args: Record<string, unknown> = {}, ok = true): RunEvent =>
  ({ t: 0, type: 'action', agentId: by, tool, args, ok, message: '', category: 'playing' });

describe('Company and Fun (Task 4.10)', () => {
  it('every body starts with 100 and 100 when the switch is on, and has none with it off', () => {
    const { red } = two();
    expect(red.needs).toEqual({ company: 100, fun: 100 });
    const off = withAgent(makeWorld('classic'));
    expect(off.needs).toBeUndefined();
  });

  it('alone for 10 island hours company falls by 50; near Blue it rises', () => {
    const { red } = two();
    run(red, 10 * HOUR);
    expect(red.needs!.company).toBeCloseTo(50, 6);
    run(red, HOUR, { ...ALONE, nearOthers: true });          // 360 a day: 15 an island hour
    expect(red.needs!.company).toBeCloseTo(65, 6);
    run(red, 10 * HOUR, { ...ALONE, nearOthers: true });
    expect(red.needs!.company).toBe(100);                    // never above 100
  });

  it('fun falls 4 an hour and rises 15 for a dance', () => {
    const { w, red } = two();
    red.needs!.fun = 50;
    run(red, HOUR);
    expect(red.needs!.fun).toBeCloseTo(46, 6);
    noteNeeds(w, action(red.id, 'gesture', { kind: 'dance' }));
    expect(red.needs!.fun).toBeCloseTo(61, 6);
    noteNeeds(w, action(red.id, 'gesture', { kind: 'wave' }));       // only a dance is fun among the gestures
    noteNeeds(w, action(red.id, 'juggle', {}, false));                // a refused juggle is no fun
    noteNeeds(w, action(red.id, 'look_around'));
    expect(red.needs!.fun).toBeCloseTo(61, 6);
    noteNeeds(w, action(red.id, 'juggle'));
    expect(red.needs!.fun).toBeCloseTo(76, 6);
    for (let i = 0; i < 3; i++) noteNeeds(w, action(red.id, 'skip_stone'));
    expect(red.needs!.fun).toBe(100);
  });

  it('the fun acts are the play, music and art tools, and a dance', () => {
    expect([...FUN_TOOLS].sort()).toEqual([
      'arrange', 'build_pattern', 'build_sandcastle', 'juggle', 'kick', 'make_instrument', 'play_music', 'roll_dice', 'sing', 'skip_stone', 'tag',
    ]);
  });

  it('music heard or an event under way lifts fun instead of letting it fall', () => {
    const { red } = two();
    red.needs!.fun = 50;
    run(red, HOUR, { ...ALONE, music: true });
    expect(red.needs!.fun).toBeCloseTo(60, 6);               // 240 a day: 10 an island hour
    run(red, HOUR, { ...ALONE, atEvent: true });
    expect(red.needs!.fun).toBeCloseTo(70, 6);
    run(red, HOUR, { ...ALONE, music: true, atEvent: true });
    expect(red.needs!.fun).toBeCloseTo(80, 6);               // the one rise, not two
  });

  it('nothing changes while asleep or dead', () => {
    const { w, red, blue } = two();
    red.needs = { company: 40, fun: 40 };
    red.sleep = { startT: 0, untilT: Infinity, kind: 'nap', bed: null };
    expect(run(red, 10 * HOUR)).toEqual([]);
    noteNeeds(w, speech(blue.id, [red.id]));
    noteNeeds(w, action(red.id, 'juggle'));
    expect(red.needs).toEqual({ company: 40, fun: 40 });
    red.sleep = null;
    red.alive = false;
    expect(run(red, 10 * HOUR, { ...ALONE, nearOthers: true, music: true })).toEqual([]);
    noteNeeds(w, { t: 0, type: 'gesture', agentId: blue.id, kind: 'hug', target: red.id });
    expect(red.needs).toEqual({ company: 40, fun: 40 });
  });

  it('"You feel lonely." once below 30, and again only after rising above 60', () => {
    const { red } = two();
    const alone = { ...ALONE, fun: false };                   // company alone here
    const near = { ...alone, nearOthers: true };
    red.needs!.company = 31;
    expect(run(red, HOUR, alone)).toEqual([LONELY]);          // 31 -> 26
    expect(LONELY).toBe('You feel lonely.');
    expect(run(red, 4 * HOUR, alone)).toEqual([]);            // still low: no second notice
    run(red, 3 * HOUR, near);                                 // 6 -> 51: not above 60 yet
    expect(run(red, 6 * HOUR, alone)).toEqual([]);            // 51 -> 21
    run(red, 3 * HOUR, near);                                 // 21 -> 66: above 60
    expect(run(red, 8 * HOUR, alone)).toEqual([LONELY]);      // 66 -> 26: told again
  });

  it('"You\'re bored." the same way for fun', () => {
    const { red } = two();
    red.needs!.fun = 31;
    expect(run(red, HOUR)).toEqual([BORED]);
    expect(BORED).toBe("You're bored.");
    expect(run(red, HOUR)).toEqual([]);
  });

  it('a talk heard by Blue lifts both; a song lifts nobody\'s company', () => {
    const { w, red, blue } = two();
    red.needs!.company = 50;
    blue.needs!.company = 50;
    noteNeeds(w, speech(red.id, [blue.id]));
    expect([red.needs!.company, blue.needs!.company]).toEqual([52, 52]);
    noteNeeds(w, speech(red.id, [blue.id], 'whisper'));
    noteNeeds(w, speech(blue.id, [red.id], 'shout'));
    expect([red.needs!.company, blue.needs!.company]).toEqual([56, 56]);
    noteNeeds(w, speech(red.id, [blue.id], 'sing'));
    noteNeeds(w, speech(red.id, []));                        // heard by nobody
    expect([red.needs!.company, blue.needs!.company]).toEqual([56, 56]);
    expect(NEEDS.talkBump).toBe(2);
  });

  it('a hug or a high five lifts both by 5; a wave does not', () => {
    const { w, red, blue } = two();
    red.needs!.company = 50;
    blue.needs!.company = 50;
    noteNeeds(w, { t: 0, type: 'gesture', agentId: red.id, kind: 'hug', target: blue.id });
    noteNeeds(w, { t: 0, type: 'gesture', agentId: blue.id, kind: 'high_five', target: red.id });
    noteNeeds(w, { t: 0, type: 'gesture', agentId: red.id, kind: 'wave', target: blue.id });
    expect([red.needs!.company, blue.needs!.company]).toEqual([60, 60]);
  });

  it('a lone agent has no company, only fun', () => {
    const one = (agents: number, w = fullWorld(1)): RunConfig => ({
      ...defaultRunConfig(w), agents: Array.from({ length: agents }, (_, i) => defaultAgent(i as 0 | 1, 'fake', 'fake')),
    });
    expect(needsOn(one(1))).toEqual({ company: false, fun: true });
    expect(needsOn(one(2))).toEqual({ company: true, fun: true });
    expect(needsOn(one(2, classicWorld(1)))).toEqual({ company: false, fun: false });
    const w = makeWorld('flat');
    const red = withAgent(w);
    expect(run(red, 9 * HOUR, { ...ALONE, company: false })).toEqual([]);
    expect(red.needs!.company).toBe(100);                    // never moves, and never shown
    expect(red.needs!.fun).toBeCloseTo(64, 6);
    expect(needsParts(red, needsOn(one(1)))).toEqual(['fun 64/100']);
  });

  it('words each need by how much is left: a bit lonely below 60, lonely below 30, very lonely at 0', () => {
    const { red } = two();
    const both = { company: true, fun: true };
    expect(needsParts(red, both)).toEqual(['company 100/100', 'fun 100/100']);
    red.needs = { company: 59, fun: 29.4 };
    expect(needsParts(red, both)).toEqual(['company 59/100 (a bit lonely)', 'fun 29/100 (bored)']);
    red.needs = { company: 0, fun: 0 };
    expect(needsParts(red, both)).toEqual(['company 0/100 (very lonely)', 'fun 0/100 (very bored)']);
    red.needs = { company: 0.2, fun: 45 };
    expect(needsParts(red, both)).toEqual(['company 1/100 (lonely)', 'fun 45/100 (a bit bored)']);
    expect(needsParts(red, { company: false, fun: false })).toEqual([]);
  });
});
