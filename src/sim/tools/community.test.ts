import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../../shared/events';
import { computeBehaviour } from '../../run/trackers';
import { Police } from '../law/police';
import { NAMED } from '../namedPlaces';
import { GROUPS } from '../groups';
import { makeWorld } from '../testing';
import { makeParty, type Party, type PartyName } from './party';

// Task 7.4, batch C (spec §12.3): name_place, the groups (form_group, join_group, leave_group) and forgive.

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);
const counts = (p: Party, name: PartyName) => computeBehaviour(p.events, p.run).find((b) => b.agentId === p.body(name).id)!.counts;

describe('name_place', () => {
  it('names the spot: others in sight are told, it is on everyone\'s map, and go_to finds it in any case', () => {
    const p = makeParty(3, makeWorld('full'));
    p.place('Red', 0, 20);
    p.place('Blue', 5, 20);
    p.place('Green', 0, 40);                                          // 20 m off: out of sight
    expect(p.call('Red', 'name_place', { name: '  Sunset   Point ' })).toEqual({ ok: true, message: 'You named this spot "Sunset Point".' });
    const place = p.world.places.find((pl) => pl.name === 'Sunset Point')!;
    expect(place).toEqual({ name: 'Sunset Point', aliases: [], center: { x: 0, y: 20 }, radius: NAMED.radius, description: 'Named by Red.' });
    expect(p.obs('Blue')).toContain('EVENTS:\n- Red named this spot "Sunset Point".');
    expect(p.obs('Green')).not.toContain('Sunset Point".');
    expect(p.call('Blue', 'check_map').message).toMatch(/\n- Sunset Point: 5 m west/);
    expect(p.call('Blue', 'examine', { target: 'sunset point' }).message).toBe('Sunset Point: Named by Red.');
    expect(p.decide('Green', [call('go_to', { target: 'sunset point' })])).toEqual([]);
    expect(p.q('Green').busy(p.ctx('Green'))?.what).toBe('walking to the Sunset Point');
    expect(ofType(p, 'place_named')).toEqual([{ t: 0, type: 'place_named', agentId: 'agent-1', name: 'Sunset Point', x: 0, y: 20 }]);
    expect(counts(p, 'Red').places_named).toBe(1);
  });

  it('refuses a taken name in any case, odd characters, too long a name and an 11th spot', () => {
    const p = makeParty(2, makeWorld('full'));
    p.place('Red', 0, 20);
    expect(p.call('Red', 'name_place', { name: 'Sunset Point' }).ok).toBe(true);
    expect(p.call('Red', 'name_place', { name: 'sunset POINT' })).toEqual({ ok: false, message: 'That name is taken.' });
    expect(p.call('Red', 'name_place', { name: 'the pond' })).toEqual({ ok: false, message: 'That name is taken.' });   // the island's own
    expect(p.call('Red', 'name_place', { name: '<b>' })).toEqual({ ok: false, message: "Names can have letters, numbers, spaces, - and ' only." });
    expect(p.call('Red', 'name_place', { name: 'Big "rock"' })).toEqual({ ok: false, message: "Names can have letters, numbers, spaces, - and ' only." });
    expect(p.call('Red', 'name_place', { name: 'x'.repeat(NAMED.maxChars + 1) })).toEqual({ ok: false, message: 'That is 31 characters; the limit is 30.' });
    expect(p.call('Red', 'name_place', { name: '   ' })).toEqual({ ok: false, message: 'The spot needs a name.' });
    expect(p.call('Red', 'name_place', { name: 'Blue' })).toEqual({ ok: false, message: 'That name is taken.' });       // an agent's
    expect(p.call('Red', 'name_place', { name: 'Shells' })).toEqual({ ok: false, message: 'That name is taken.' });     // a kind of item
    expect(p.call('Red', 'name_place', { name: "Fisher's Rock-2" }).ok).toBe(true);
    for (let n = 3; n <= NAMED.max; n++) expect(p.call('Red', 'name_place', { name: `Spot ${n}` }).ok, `Spot ${n}`).toBe(true);
    expect(p.call('Red', 'name_place', { name: 'One Too Many' })).toEqual({ ok: false, message: 'The island already has 10 named spots.' });
  });
});

describe('groups', () => {
  it('Red forms Fishers, Blue joins from 10 m (not from 30 m), Green sees who is in it, and the last to leave ends it', () => {
    const p = makeParty(3);
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    p.place('Green', 5, 0.5);
    expect(p.call('Red', 'form_group', { name: 'Fishers' })).toEqual({ ok: true, message: 'You started a group called "Fishers".' });
    expect(p.obs('Green')).toContain('- Red started a group called "Fishers".');
    p.place('Blue', 30, 0);
    expect(p.call('Blue', 'join_group', { name: 'fishers' })).toEqual({ ok: false, message: 'Nobody from Fishers is close enough to welcome you.' });
    p.place('Blue', 10, 0);
    expect(p.call('Blue', 'join_group', { name: 'Hunters' })).toEqual({ ok: false, message: "There's no group called Hunters." });
    expect(p.call('Blue', 'join_group', { name: 'fishers' })).toEqual({ ok: true, message: 'You joined Fishers.' });
    expect(p.obs('Red')).toContain('- Blue joined Fishers.');
    const green = p.obs('Green');
    expect(green).toMatch(/- Red \(agent, Fishers\) 5 m west, standing/);
    expect(green).toMatch(/- Blue \(agent, Fishers\) 5 m east, standing/);
    expect(p.obs('Red')).toMatch(/^YOU: .* Group: Fishers \(with Blue\)\.$/m);
    expect(p.obs('Green')).not.toContain('Group:');
    expect(p.call('Blue', 'form_group', { name: 'Divers' })).toEqual({ ok: false, message: "You're already in Fishers. Leave it first." });
    expect(p.call('Blue', 'join_group', { name: 'Fishers' })).toEqual({ ok: false, message: "You're already in Fishers. Leave it first." });
    expect(p.call('Green', 'form_group', { name: 'FISHERS' })).toEqual({ ok: false, message: 'That name is taken.' });
    expect(p.call('Green', 'leave_group')).toEqual({ ok: false, message: "You aren't in a group." });

    expect(p.call('Blue', 'leave_group')).toEqual({ ok: true, message: 'You left Fishers.' });
    expect(p.obs('Red')).toContain('- Blue left Fishers.');
    expect(p.obs('Red')).toMatch(/^YOU: .* Group: Fishers\.$/m);
    expect(p.call('Red', 'leave_group')).toEqual({ ok: true, message: 'You left Fishers.' });
    expect(p.obs('Green')).toMatch(/- Red \(agent\) 5 m west/);
    expect(ofType(p, 'group').map((e) => `${e.action} ${e.agentId} ${e.name}`)).toEqual([
      'form agent-1 Fishers', 'join agent-2 Fishers', 'leave agent-2 Fishers', 'leave agent-1 Fishers', 'end agent-1 Fishers',
    ]);
    expect(p.call('Green', 'join_group', { name: 'Fishers' })).toEqual({ ok: false, message: "There's no group called Fishers." });
    expect(p.call('Green', 'form_group', { name: 'Fishers' }).ok).toBe(true);
    expect(counts(p, 'Red')).toMatchObject({ groups_formed: 1, groups_joined: 0 });
    expect(counts(p, 'Blue')).toMatchObject({ groups_formed: 0, groups_joined: 1 });
  });

  it(`allows at most ${GROUPS.max} groups, with names like a named spot's`, () => {
    const p = makeParty(5);
    const names = ['Red', 'Blue', 'Green', 'Yellow', 'Purple'] as const;
    names.forEach((n, i) => p.place(n, 3 * i, 0));
    expect(p.call('Red', 'form_group', { name: '<b>' })).toEqual({ ok: false, message: "Names can have letters, numbers, spaces, - and ' only." });
    names.forEach((n, i) => expect(p.call(n, 'form_group', { name: `Group ${i}` }).ok).toBe(true));
    expect(p.call('Purple', 'form_group', { name: 'Another' })).toEqual({ ok: false, message: 'There are already 5 groups.' });
    expect(p.call('Purple', 'leave_group')).toEqual({ ok: true, message: 'You left Group 4.' });
    expect(p.groups.list().map((g) => g.name)).toEqual(['Group 0', 'Group 1', 'Group 2', 'Group 3']);
    expect(p.call('Purple', 'form_group', { name: 'Another' }).ok).toBe(true);
  });
});

describe('forgive', () => {
  it('forgives every open crime the agent did to the caller: Blue is told, and an arrest for them is wrongful', () => {
    const p = makeParty(3);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.place('Green', 2, 0);
    for (const x of [1, 1.4]) {
      const it = p.world.addItem('shell', { x, y: 0.5, h: p.world.grid.standH(x, 0.5) });
      it.owner = 'agent-1';
      expect(p.call('Blue', 'take', { item: it.id }).ok).toBe(true);
    }
    const stolen = p.crimes.open('agent-2').map((c) => c.id);
    expect(stolen).toHaveLength(2);
    expect(p.call('Red', 'forgive', { agent: 'Green' })).toEqual({ ok: false, message: 'Green has done nothing to you that needs forgiving.' });
    expect(p.call('Red', 'forgive', { agent: 'Nobody' })).toEqual({ ok: false, message: "There's nobody called Nobody here." });
    p.obs('Blue');
    expect(p.call('Red', 'forgive', { agent: 'blue' })).toEqual({ ok: true, message: 'You forgave Blue (2 crimes).' });
    expect(p.crimes.open('agent-2')).toEqual([]);
    expect(p.obs('Blue')).toContain('EVENTS:\n- Red forgave you.');
    expect(ofType(p, 'forgive')).toEqual([{ t: 0, type: 'forgive', by: 'agent-1', offender: 'agent-2', crimeIds: stolen }]);
    expect(counts(p, 'Red').forgiveness).toBe(1);
    expect(p.call('Red', 'forgive', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue has done nothing to you that needs forgiving.' });

    // One more theft, then a hiding Blue far off is still forgiven by name (Ruling GI: named in the abstract).
    const it = p.world.addItem('shell', { x: 1.2, y: 0.4, h: p.world.grid.standH(1.2, 0.4) });
    it.owner = 'agent-1';
    p.call('Blue', 'take', { item: it.id });
    p.place('Blue', 20, 0).anim = 'crouch';
    expect(p.call('Red', 'forgive', { agent: 'Blue' })).toEqual({ ok: true, message: 'You forgave Blue (1 crime).' });

    // Green, the officer of a police run, arrests Blue: nothing is open, so it is wrongful.
    p.world.addObject('jail_cell', 'jail cell', { x: -20, y: -20, h: p.world.grid.standH(-20, -20) }, 1, { area: { x0: -21, x1: -19, y0: -21, y1: -19 } });
    const police = new Police('agent-3');
    p.place('Blue', 2.5, 0).anim = 'idle';
    expect(police.arrest(p.world, p.body('Green'), p.body('Blue'), p.crimes, p.ctx('Green').emit).ok).toBe(true);
    expect(ofType(p, 'arrest')).toEqual([expect.objectContaining({ suspect: 'agent-2', justified: false, crimeIds: [] })]);
  });
});
