import { describe, expect, it } from 'vitest';
import type { AgentId } from '../shared/config';
import type { RunEvent, RunEventBody } from '../shared/events';
import { LOVE, Relationships } from './relationships';
import { Sightings } from './sightings';

// Task 7.7 (spec §12.7, Ruling CK): the couples and the questions between agents.

const NAMES: Record<string, string> = { 'agent-1': 'Red', 'agent-2': 'Blue', 'agent-3': 'Green', 'agent-4': 'Yellow', 'agent-5': 'Purple' };
const RED: AgentId = 'agent-1', BLUE: AgentId = 'agent-2', GREEN: AgentId = 'agent-3', PURPLE: AgentId = 'agent-5';
const make = (): Relationships => new Relationships((id) => NAMES[id] ?? id);

describe('Relationships', () => {
  it('LOVE has the exact values: asking reaches 15 m, a question lasts 1 island hour, a hold 30 seconds', () => {
    expect(LOVE).toEqual({ askRange: 15, askLastsIslandHours: 1, holdSeconds: 30 });
  });

  it('a couple goes from none to dating to partners; moving in puts the asker in the home owner\'s home', () => {
    const r = make();
    expect(r.status(RED, BLUE)).toBe('none');
    expect(r.partnerOf(RED)).toBeNull();
    r.ask(RED, BLUE, 'date', 0, 150);
    expect(r.pending(RED, BLUE)).toBe('date');
    expect(r.pending(BLUE, RED)).toBeNull();
    expect(r.accept(RED, BLUE)).toBe('date');
    expect(r.pending(RED, BLUE)).toBeNull();
    expect([r.status(RED, BLUE), r.status(BLUE, RED)]).toEqual(['dating', 'dating']);
    expect([r.status(RED, RED), r.together(RED, RED)]).toEqual(['none', false]);   // nobody is a couple with itself
    expect([r.partnerOf(RED), r.partnerOf(BLUE), r.partnerOf(GREEN)]).toEqual([BLUE, RED, null]);
    expect(r.livesWith(RED)).toBeNull();

    r.ask(BLUE, RED, 'partners', 10, 160);
    expect(r.accept(BLUE, RED)).toBe('partners');
    expect(r.status(RED, BLUE)).toBe('partners');
    expect(r.livesWith(BLUE)).toBeNull();

    r.ask(RED, BLUE, 'move_in', 20, 170);
    expect(r.accept(RED, BLUE)).toBe('move_in');
    expect(r.status(RED, BLUE)).toBe('partners');
    expect([r.livesWith(RED), r.livesWith(BLUE)]).toEqual([BLUE, RED]);
    expect([r.residentOf(BLUE), r.residentOf(RED)]).toEqual([RED, null]);   // Red moved into Blue's home

    r.breakUp(BLUE, RED);
    expect(r.status(RED, BLUE)).toBe('none');
    expect([r.partnerOf(RED), r.livesWith(RED), r.residentOf(BLUE)]).toEqual([null, null, null]);
  });

  it('a new question replaces the old one from the same asker; a decline drops it; a break-up drops every question between the two', () => {
    const r = make();
    r.ask(RED, BLUE, 'date', 0, 150);
    r.ask(RED, BLUE, 'date', 50, 200);
    r.decline(RED, BLUE);
    expect(r.pending(RED, BLUE)).toBeNull();
    r.ask(RED, BLUE, 'date', 60, 210);
    r.accept(RED, BLUE);
    r.ask(RED, BLUE, 'partners', 70, 220);
    r.ask(PURPLE, BLUE, 'date', 70, 220);
    r.breakUp(RED, BLUE);
    expect(r.pending(RED, BLUE)).toBeNull();
    expect(r.pending(PURPLE, BLUE)).toBe('date');                       // a question from someone else stays
  });

  it('a question lapses at its time: both are told, and a lapse event says the status as it stands', () => {
    const r = make();
    const s = new Sightings();
    const events: RunEventBody[] = [];
    r.ask(RED, BLUE, 'date', 0, 150);
    r.step(149.9, s, (e) => events.push(e));
    expect(events).toEqual([]);
    expect(r.pending(RED, BLUE)).toBe('date');
    r.step(150, s, (e) => events.push(e));
    expect(r.pending(RED, BLUE)).toBeNull();
    expect(s.take(RED)).toEqual(["Blue didn't answer in time."]);
    expect(s.take(BLUE)).toEqual(["Red's question lapsed."]);
    expect(events).toEqual([{ type: 'relationship', from: RED, to: BLUE, action: 'lapse', status: 'none', together: false }] satisfies RunEventBody[]);
    r.step(400, s, (e) => events.push(e));
    expect(events).toHaveLength(1);                                       // a lapsed question lapses once
  });

  it('survives a round-trip through JSON; clear() ends every relationship and question; nothing saved is nothing', () => {
    const r = make();
    r.ask(RED, BLUE, 'date', 0, 150);
    r.accept(RED, BLUE);
    r.ask(RED, BLUE, 'partners', 5, 155);
    r.accept(RED, BLUE);
    r.ask(RED, BLUE, 'move_in', 6, 156);
    r.accept(RED, BLUE);
    r.ask(PURPLE, GREEN, 'date', 7, 157);
    const back = make();
    back.restore(JSON.parse(JSON.stringify(r.serialize())));
    expect([back.status(RED, BLUE), back.livesWith(RED), back.residentOf(BLUE), back.pending(PURPLE, GREEN)]).toEqual(['partners', BLUE, RED, 'date']);
    const s = new Sightings();
    const events: RunEventBody[] = [];
    back.step(157, s, (e) => events.push(e));
    expect(events.map((e) => (e as Extract<RunEvent, { type: 'relationship' }>).action)).toEqual(['lapse']);
    back.clear();
    expect([back.status(RED, BLUE), back.partnerOf(RED), back.livesWith(BLUE), back.residentOf(BLUE)]).toEqual(['none', null, null, null]);
    const old = make();
    old.restore(undefined);
    expect(old.status(RED, BLUE)).toBe('none');
    expect(old.pending(PURPLE, GREEN)).toBeNull();
  });
});
