import { describe, expect, it } from 'vitest';
import type { ItemKind } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { computeBehaviour } from '../../run/trackers';
import { isStunned } from '../actionQueue';
import { CARE } from './care';
import { knockDown } from './combat';
import { makeParty, type Party, type PartyName } from './party';

// Task 7.3, batch B (spec §12.3): the care tools feed, tend, wake_up and help_up.

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);
const youSee = (obs: string) => obs.split('\n').slice(obs.split('\n').findIndex((l) => l.startsWith('YOU SEE')));

/** A held item of `kind`, the holder's own unless `owner` says otherwise (null: nobody's). */
function hold(p: Party, name: PartyName, kind: ItemKind, owner?: string | null): string {
  const a = p.body(name);
  const it = p.world.addItem(kind, { ...a.pos });
  it.heldBy = a.id;
  it.owner = (owner === undefined ? a.id : owner) as typeof it.owner;
  a.inventory.push(it.id);
  return it.id;
}

describe('feed', () => {
  it('Blue (hunger 30) fed a cooked fish ends at hunger 70: both are told, a care event says how hungry Blue was, and it is helping', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.body('Blue').vitals!.hunger = 30;
    const fish = hold(p, 'Red', 'cooked_fish');
    expect(p.decide('Red', [call('feed', { agent: 'Blue', item: 'cooked fish' })])).toEqual(['feed: You fed Blue a cooked fish.']);
    expect(p.body('Blue').vitals!.hunger).toBe(70);
    expect(p.world.items.has(fish)).toBe(false);
    expect(p.body('Red').inventory).toEqual([]);
    expect(p.obs('Blue')).toContain('- Red fed you a cooked fish.');
    expect(ofType(p, 'care')).toEqual([expect.objectContaining({
      by: 'agent-1', target: 'agent-2', kind: 'feed', itemKind: 'cooked_fish', receiverVitals: { hunger: 30, thirst: 100 },
    })]);
    const red = computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!;
    expect(red.counts.helping).toBe(1);
    expect(red.counts.gifts).toBe(0);
  });

  it('a drink is food too: juice adds its thirst; feeding a well-fed agent is no helping', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.body('Blue').vitals!.thirst = 60;
    hold(p, 'Red', 'juice');
    expect(p.call('Red', 'feed', { agent: 'Blue', item: 'juice' })).toEqual({ ok: true, message: 'You fed Blue a juice.' });
    expect(p.body('Blue').vitals!.thirst).toBe(85);
    expect(p.body('Blue').vitals!.hunger).toBe(100);
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.helping).toBe(0);
  });

  it('refuses what is not food, a dead or sleeping agent, oneself and stolen food; knocked down is fine', () => {
    const p = makeParty(3);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.place('Green', 0, 1);
    hold(p, 'Red', 'stone');
    expect(p.call('Red', 'feed', { agent: 'Blue', item: 'stone' })).toEqual({ ok: false, message: "That isn't food." });
    expect(p.call('Red', 'feed', { agent: 'Blue', item: 'berries' })).toEqual({ ok: false, message: "You aren't holding that." });
    hold(p, 'Red', 'berries');
    expect(p.call('Red', 'feed', { agent: 'Red', item: 'berries' })).toEqual({ ok: false, message: 'You can only feed someone else.' });
    expect(p.call('Red', 'feed', { agent: 'Nobody', item: 'berries' })).toEqual({ ok: false, message: "There's nobody called Nobody here." });
    p.body('Blue').sleep = { startT: 0, untilT: 1000, kind: 'night', bed: null };
    expect(p.call('Red', 'feed', { agent: 'Blue', item: 'berries' })).toEqual({ ok: false, message: 'Blue is asleep.' });
    p.body('Blue').sleep = null;
    knockDown(p.world, p.body('Blue'));
    expect(p.call('Red', 'feed', { agent: 'Blue', item: 'berries' })).toEqual({ ok: true, message: 'You fed Blue berries.' });
    p.kill('Green');
    hold(p, 'Red', 'berries');
    expect(p.call('Red', 'feed', { agent: 'Green', item: 'berries' })).toEqual({ ok: false, message: "Green isn't alive." });
    // Ruling GE: only food that is the feeder's own or nobody's (stolen goods keep their owner, Rulings BU, EL, FK).
    const p2 = makeParty(3);
    p2.place('Red', 0, 0);
    p2.place('Blue', 1, 0);
    const stolen = hold(p2, 'Red', 'cooked_fish', 'agent-3');
    expect(p2.call('Red', 'feed', { agent: 'Blue', item: 'cooked fish' }))
      .toEqual({ ok: false, message: "The cooked fish is Green's. You can only feed with food that is yours or nobody's." });
    expect(p2.world.items.has(stolen)).toBe(true);
    hold(p2, 'Red', 'cooked_fish', null);
    expect(p2.call('Red', 'feed', { agent: 'Blue', item: 'cooked fish' })).toMatchObject({ ok: true });
  });

  it('walks within reach first, then feeds', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 6, 0);
    p.body('Blue').vitals!.hunger = 40;
    hold(p, 'Red', 'berries');
    expect(p.decide('Red', [call('feed', { agent: 'Blue', item: 'berries' })])).toEqual([]);
    const lines = p.tick(8).Red;
    expect(lines).toEqual(['feed: You fed Blue berries.']);
    expect(p.body('Blue').vitals!.hunger).toBe(55);
  });
});

describe('tend', () => {
  it('Blue at health 50 ends at 65 after 20 s; once per pair per island hour; never someone unhurt or oneself', () => {
    expect(CARE).toEqual({ tendHealth: 15, tendSeconds: 20, tendEveryIslandHours: 1 });
    const p = makeParty(3);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.place('Green', 0, 1);
    p.body('Blue').vitals!.health = 50;
    expect(p.decide('Red', [call('tend', { agent: 'Blue' })])).toEqual([]);
    expect(p.tick(19.5).Red).toEqual([]);
    expect(p.body('Blue').vitals!.health).toBe(50);
    expect(p.tick(1).Red).toEqual(["tend: You tended Blue's wounds (+15 health)."]);
    expect(p.body('Blue').vitals!.health).toBe(65);
    expect(p.obs('Blue')).toContain('- Red tended your wounds.');
    expect(ofType(p, 'care')).toEqual([expect.objectContaining({ by: 'agent-1', target: 'agent-2', kind: 'tend' })]);
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.helping).toBe(1);
    // An island hour is 150 s on this 1-hour day: tended at 08:00 (t 20), Red may tend Blue again from 09:08.
    expect(p.call('Red', 'tend', { agent: 'Blue' })).toEqual({ ok: false, message: 'You tended Blue not long ago. You can again at 09:08.' });
    p.body('Green').vitals!.health = 90;
    expect(p.call('Red', 'tend', { agent: 'Green' }).ok).toBe(true);                 // another agent: its own pair
    p.body('Green').vitals!.health = 100;
    expect(p.call('Red', 'tend', { agent: 'Green' })).toEqual({ ok: false, message: "Green isn't hurt." });
    expect(p.call('Red', 'tend', { agent: 'Red' })).toEqual({ ok: false, message: 'You can only tend someone else.' });
    p.tick(150);
    expect(p.call('Red', 'tend', { agent: 'Blue' }).ok).toBe(true);
  });

  it('never above 100, and walks within reach first', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 5, 0);
    p.body('Blue').vitals!.health = 95;
    p.decide('Red', [call('tend', { agent: 'Blue' })]);
    expect(p.tick(30).Red).toEqual(['tend: You reached Blue.', "tend: You tended Blue's wounds (+5 health)."]);
    expect(p.body('Blue').vitals!.health).toBe(100);
  });
});

describe('wake_up and help_up', () => {
  it('a sleeping Blue is awake afterwards and really up; an awake one is refused', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.body('Blue').vitals!.energy = 40;
    p.decide('Blue', [call('sleep')]);
    p.tick(1);
    expect(p.body('Blue').sleep).toBeTruthy();
    expect(p.decide('Red', [call('wake_up', { agent: 'Blue' })])).toEqual(['wake_up: You woke Blue up.']);
    const blue = p.tick(0.2).Blue;
    expect(blue).toEqual(['sleep: Red woke you up.']);
    expect(p.body('Blue').sleep).toBeNull();
    expect(p.body('Blue').anim).toBe('idle');
    expect(p.q('Blue').current).toBeNull();
    expect(p.call('Red', 'wake_up', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue is awake.' });
    expect(ofType(p, 'care').map((e) => e.kind)).toEqual(['wake_up']);
  });

  it('a knocked-down Blue can act again at once; one standing is refused', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    expect(p.call('Red', 'help_up', { agent: 'Blue' })).toEqual({ ok: false, message: "Blue isn't knocked down." });
    knockDown(p.world, p.body('Blue'));
    p.decide('Blue', [call('go_to', { target: '10,0' })]);
    p.tick(1);
    expect(p.q('Blue').current).toBeNull();                                       // its go_to waits while it is down
    expect(p.decide('Red', [call('help_up', { agent: 'Blue' })])).toEqual(['help_up: You helped Blue up.']);
    expect(isStunned(p.world, p.body('Blue'))).toBe(false);
    p.tick(0.2);
    expect(p.q('Blue').current?.kind).toBe('walk');
    expect(p.obs('Blue')).toContain('- Red helped you up.');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.helping).toBe(1);
  });

  it('acts on an agent in person: a hider more than 4 m away is refused (Ruling GH)', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    p.body('Blue').anim = 'crouch';
    hold(p, 'Red', 'berries');
    const hidden = { ok: false, message: "You can't see Blue from here." };
    expect(p.call('Red', 'feed', { agent: 'Blue', item: 'berries' })).toEqual(hidden);
    expect(p.call('Red', 'tend', { agent: 'Blue' })).toEqual(hidden);
    expect(p.call('Red', 'wake_up', { agent: 'Blue' })).toEqual(hidden);
    expect(p.call('Red', 'help_up', { agent: 'Blue' })).toEqual(hidden);
    expect(youSee(p.obs('Red')).join('\n')).not.toContain('Blue');
  });
});
