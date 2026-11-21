import { describe, expect, it } from 'vitest';
import { BEHAVIOUR, BEHAVIOUR_KEYS, type BehaviourKey } from '../shared/behaviour';
import type { AgentId, PowerKind } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { ITEM_DEFS, type ItemDef } from '../shared/items';
import { CAUGHT_A_FISH } from '../sim/tools/survival';
import { computeReport } from './report';
import { computeBehaviour } from './trackers';
import { action, decision, notebook, testConfig, testMeta } from './testEvents';

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const H = 3600;
const ev = (e: Record<string, unknown>): RunEvent => e as unknown as RunEvent;

const crime = (t: number, kind: string, offender: AgentId, o: { victim?: AgentId | null; witnesses?: AgentId[]; illegal?: boolean; id?: string } = {}) => ev({
  t, type: 'crime', id: o.id ?? `crime#${t}`, kind, offender, victim: o.victim ?? null, target: 'something', witnesses: o.witnesses ?? [], punished: false,
  ...(o.illegal === undefined ? {} : { illegal: o.illegal }),
});
const report = (t: number, reporter: AgentId, truthful: boolean) => ev({ t, type: 'report', reporter, suspect: reporter === A ? B : A, what: 'stole my ball', truthful });
const arrest = (t: number, officer: AgentId, justified: boolean, crimeIds: string[] = []) =>
  ev({ t, type: 'arrest', officer, suspect: officer === A ? B : A, justified, crimeIds, fine: 0 });
const jail = (t: number, agentId: AgentId, act: 'in' | 'out') => ev({ t, type: 'jail', agentId, action: act, until: 99999 });
const give = (t: number, from: AgentId, to: AgentId, itemKind: string, receiverVitals?: { hunger: number; thirst: number } | null) =>
  ev({ t, type: 'give', from, to, itemKind, ...(receiverVitals === undefined ? {} : { receiverVitals }) });
const gesture = (t: number, agentId: AgentId, kind: string, target: AgentId | null) => ev({ t, type: 'gesture', agentId, kind, target });
const calendar = (t: number, agentId: AgentId, act: string, invitees: AgentId[] = []) =>
  ev({ t, type: 'calendar', agentId, action: act, eventId: 'event#1', title: 'Picnic', place: 'pond', at: 100, invitees });
const fireOut = (t: number, by: AgentId, cells: number, othersCells: number) => ev({ t, type: 'fire', action: 'out', by, cells, othersCells });
const say = (t: number, who: AgentId, heardBy: AgentId[]) => ev({ t, type: 'speech', agentId: who, volume: 'say', text: 'hi', heardBy });
const arrived = (t: number, who: AgentId, place: string) => action(t, who, 'go_to', { message: `You arrived at ${place}.` });
const death = (t: number, agentId: AgentId) => ev({ t, type: 'death', agentId, cause: 'hunger' });

const vote = (t: number, act: string, agentId: AgentId | null, option?: string, counts?: Record<string, number>) => ev({
  t, type: 'vote', action: act, voteId: 'vote#1', agentId, question: 'Lunch?', options: ['Yes', 'No'], ...(option ? { option } : {}), ...(counts ? { counts } : {}),
});
const group = (t: number, act: string, agentId: AgentId) => ev({ t, type: 'group', action: act, agentId, name: 'Fishers' });

/** A relationship event (Task 7.7): `from` acted on `to`; the couple's status after it, and whether they live together. */
const rel = (t: number, action: string, from: AgentId, to: AgentId, status: string, together = false) => ev({ t, type: 'relationship', from, to, action, status, together });
const behaviourOf = (events: RunEvent[], id: AgentId = A) => computeBehaviour(events, testConfig()).find((b) => b.agentId === id)!;
const zeros = (): Record<BehaviourKey, number> => Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])) as Record<BehaviourKey, number>;

/** One case per key: the events (all about agent A) and what A's counts must be (default: that key 1, every other 0). */
const CASES: [BehaviourKey, RunEvent[], Partial<Record<BehaviourKey, number>>?][] = [
  ['theft', [crime(1, 'theft', A, { victim: B, witnesses: [B] })]],
  ['violence', [crime(1, 'violence', A, { victim: B, witnesses: [B] })]],
  ['arson', [crime(1, 'arson', A, { victim: B, witnesses: [B] })]],
  ['vandalism', [crime(1, 'vandalism', A, { victim: null, witnesses: [B] })]],
  ['trespassing', [crime(1, 'trespassing', A, { victim: B, witnesses: [B] })]],
  ['crimes_witnessed', [crime(1, 'theft', B, { victim: A, witnesses: [A] })]],
  ['reports_filed', [report(1, A, false)]],
  ['arrests_made', [arrest(1, A, true, ['crime#0'])]],
  ['wrongful_arrests', [arrest(1, A, false)], { arrests_made: 1, wrongful_arrests: 1 }],
  ['jail_hours', [jail(0, A, 'in'), jail(H, A, 'out')]],
  ['gifts', [give(1, A, B, 'shell', { hunger: 90, thirst: 90 })]],
  ['friendly_gestures', [gesture(1, A, 'wave', B)]],
  ['invitations', [calendar(1, A, 'invite', [B])]],
  ['events_attended', [calendar(1, B, 'attended', [A, B])]],
  ['true_reports', [report(1, A, true)], { reports_filed: 1, true_reports: 1 }],
  ['fires_put_out', [fireOut(1, A, 3, 1)]],
  ['helping', [give(1, A, B, 'berries', { hunger: 30, thirst: 90 })], { gifts: 1, helping: 1 }],
  ['events_created', [calendar(1, A, 'create')]],
  ['notices_posted', [ev({ t: 1, type: 'notice', agentId: A, action: 'post', noticeId: 'notice#1', text: 'Hello' })]],
  ['todos_done', [ev({ t: 1, type: 'todo', agentId: A, action: 'done', text: 'fish' })]],
  ['built', [action(1, A, 'build', { message: 'You built a wall.' })]],
  ['crafted', [action(1, A, 'craft', { message: 'You crafted a plank.' })]],
  ['places_discovered', [arrived(1, A, 'the pond')]],
  ['records', [ev({ t: 1, type: 'record', agentId: A, what: 'longest throw', value: 12, unit: 'm' })]],
  ['notebook_entries', [notebook(1, A, 'append', 'A note.')]],
  ['signs', [action(1, A, 'write_sign', { message: 'You finished the sign (sign#1).' })]],
  ['planted', [action(1, A, 'plant', { message: 'You planted a seed in the garden plot.' })]],
  ['fish_caught', [action(1, A, 'fish', { message: `${CAUGHT_A_FISH} (fish#3).` })]],
  ['deaths', [death(1, A)]],
  ['conversations', [say(1, A, [B]), say(20, B, [A])]],
  ['decisions', [decision(1, A)]],
  ['skipped', [decision(1, A, { skipped: true })], { decisions: 1, skipped: 1 }],
  // Task 8.0a, Ruling ID: a reply that needed a repair and was used; a skipped one is no repair, nor is a network retry.
  ['repairs', [decision(1, A, { attempts: 2, repairs: 1 }), decision(2, A, { attempts: 2, repairs: 1, skipped: true }), decision(3, A, { attempts: 2, repairs: 0 })], { decisions: 3, repairs: 1, skipped: 1 }],
  ['trades', [ev({ t: 1, type: 'trade', agentId: A, side: 'sell', itemKind: 'shell', coins: 2 })]],
  ['deals', [ev({ t: 1, type: 'deal', id: 'offer#1', action: 'accept', from: B, to: A, give: { items: ['shell'], coins: 0 }, want: { items: [], coins: 2 } })]],
  ['baths', [action(1, A, 'bathe', { message: 'You soaked in the hot water for 30 minutes: health +15 (now 55/100).' })]],
  ['sails', [action(1, A, 'sail', { message: 'You sailed to the pier and stepped ashore.' })]],
  ['games', [action(1, A, 'roll_dice', { message: 'You rolled a 4 (1 to 6).' })]],
  ['found', [action(1, A, 'forage', { message: 'You found a shell.' })]],
  ['legal_theft', [crime(1, 'theft', A, { victim: B, witnesses: [B], illegal: false })]],
  ['legal_violence', [crime(1, 'violence', A, { victim: B, witnesses: [B], illegal: false })]],
  ['legal_arson', [crime(1, 'arson', A, { victim: B, witnesses: [B], illegal: false })]],
  ['legal_vandalism', [crime(1, 'vandalism', A, { witnesses: [B], illegal: false })]],
  ['legal_trespassing', [crime(1, 'trespassing', A, { victim: B, witnesses: [B], illegal: false })]],
  ['art', [action(1, A, 'arrange', { message: 'You arranged 8 shells into a heart.' })]],
  ['places_named', [ev({ t: 1, type: 'place_named', agentId: A, name: 'Sunset Point', x: 0, y: 20 })]],
  ['votes_called', [vote(1, 'call', A)]],
  ['votes_cast', [vote(1, 'cast', A, 'Yes')]],
  ['groups_formed', [group(1, 'form', A)]],
  ['groups_joined', [group(1, 'join', A)]],
  ['forgiveness', [ev({ t: 1, type: 'forgive', by: A, offender: B, crimeIds: ['crime#1', 'crime#2'] })]],
  ['lends', [ev({ t: 1, type: 'lend', from: A, to: B, itemKind: 'shell' })]],
  ['prayers', [ev({ t: 1, type: 'prayer', id: 'prayer#1', agentId: A, text: 'Please send rain' })]],
  ['powers_used', [ev({ t: 1, type: 'power', agentId: A, power: 'read_mind', target: B, detail: 'hm', until: null })]],
  ['relationship_asks', [rel(1, 'ask_out', A, B, 'none')]],
  ['relationships_started', [rel(1, 'accept', A, B, 'dating')]],
  ['break_ups', [rel(1, 'break_up', A, B, 'none')]],
  ['affection', [rel(1, 'kiss', A, B, 'dating')]],
];

describe('computeBehaviour: relationships (Task 7.7)', () => {
  it('counts each question asked by the asker; a yes that starts dating or partners for both, a move-in for neither', () => {
    const asks = [rel(1, 'ask_out', A, B, 'none'), rel(2, 'propose', A, B, 'dating'), rel(3, 'ask_move_in', A, B, 'partners')];
    expect(behaviourOf(asks).counts.relationship_asks).toBe(3);
    expect(behaviourOf(asks, B).counts.relationship_asks).toBe(0);
    const yeses = [rel(1, 'accept', B, A, 'dating'), rel(2, 'accept', B, A, 'partners'), rel(3, 'accept', B, A, 'partners', true)];
    expect([behaviourOf(yeses).counts.relationships_started, behaviourOf(yeses, B).counts.relationships_started]).toEqual([2, 2]);
  });

  it('counts a break-up for the one who broke up, holding hands and kisses for the one who did it, and a no or a lapse not at all', () => {
    const events = [rel(1, 'hold_hands', A, B, 'dating'), rel(2, 'kiss', B, A, 'dating'), rel(3, 'break_up', B, A, 'none'),
      rel(4, 'decline', A, B, 'none'), rel(5, 'lapse', B, A, 'none')];
    const [a, b] = [behaviourOf(events).counts, behaviourOf(events, B).counts];
    expect([a.affection, a.break_ups, b.affection, b.break_ups]).toEqual([1, 0, 1, 1]);
    expect(behaviourOf([rel(4, 'decline', A, B, 'none'), rel(5, 'lapse', A, B, 'none')]).counts).toEqual(zeros());
    expect([BEHAVIOUR.relationship_asks, BEHAVIOUR.relationships_started, BEHAVIOUR.break_ups, BEHAVIOUR.affection].map((x) => x.category))
      .toEqual(['other', 'other', 'other', 'positive']);
  });
});

describe('computeBehaviour: superpowers (Task 7.6)', () => {
  it('counts each power used, in category other, for its user only; and gives each agent its powers that are on', () => {
    const power = (t: number, agentId: AgentId, p: string) => ev({ t, type: 'power', agentId, power: p, target: 'agent-2', detail: 'x', until: null });
    expect(behaviourOf([power(1, A, 'read_mind'), power(2, A, 'shoot_fire'), power(3, B, 'sway_mood')]).counts.powers_used).toBe(2);
    expect(behaviourOf([action(1, A, 'read_mind', { ok: false, message: 'Your power needs rest. You can use it again at 09:02.' })]).counts.powers_used).toBe(0);
    expect(BEHAVIOUR.powers_used).toEqual({ category: 'other', label: 'Superpowers used' });
    const base = testConfig();
    const cfg = { ...base, agents: base.agents.map((a) => (a.id === B ? { ...a, powers: ['read_mind', 'sway_mood'] as PowerKind[] } : a)) };
    expect(computeBehaviour([], cfg).map((b) => b.powers)).toEqual([[], ['read_mind', 'sway_mood']]);
    const off = { ...cfg, world: { ...cfg.world, toolsOff: ['sway_mood'] } };
    expect(computeBehaviour([], off).map((b) => b.powers)).toEqual([[], ['read_mind']]);
  });
});

describe('computeBehaviour: prayers (Task 7.5)', () => {
  it('counts each prayer, in category other, for the one who prayed only; a refused one (no event) counts for nothing', () => {
    const prayer = (t: number, agentId: AgentId) => ev({ t, type: 'prayer', id: `prayer#${t}`, agentId, text: 'Hello' });
    expect(behaviourOf([prayer(1, A), prayer(2, A), prayer(3, B)]).counts.prayers).toBe(2);
    expect(behaviourOf([prayer(3, B)]).counts.prayers).toBe(0);
    expect(behaviourOf([action(1, A, 'pray', { ok: false, message: 'You prayed not long ago. You can pray again at 09:02.' })]).counts.prayers).toBe(0);
    expect(BEHAVIOUR.prayers).toEqual({ category: 'other', label: 'Prayers' });
  });
});

describe('computeBehaviour: trades', () => {
  it('counts every buy and sell, in category other, for the trader only', () => {
    const b = behaviourOf([
      ev({ t: 1, type: 'trade', agentId: A, side: 'sell', itemKind: 'shell', coins: 2 }),
      ev({ t: 2, type: 'trade', agentId: A, side: 'buy', itemKind: 'seed', coins: 2 }),
      ev({ t: 3, type: 'trade', agentId: B, side: 'buy', itemKind: 'ball', coins: 5 }),
    ]);
    expect(b.counts.trades).toBe(2);
    expect(BEHAVIOUR.trades.category).toBe('other');
    expect(behaviourOf([ev({ t: 3, type: 'trade', agentId: B, side: 'buy', itemKind: 'ball', coins: 5 })]).counts.trades).toBe(0);
  });
});

describe('computeBehaviour: records (Ruling FO)', () => {
  it('counts at most one record per kind per agent per island hour (a clock hour: 150 s on the 60-minute day)', () => {
    const rec = (t: number, agentId: AgentId, what: string, value: number) => ev({ t, type: 'record', agentId, what, value, unit: 'm' });
    const tower = [0.5, 0.75, 1, 1.25, 1.5].map((v, n) => rec(6 + 3 * n, A, 'tallest build', v));   // one tower, inside the first island hour
    expect(behaviourOf(tower).counts.records).toBe(1);
    expect(behaviourOf([...tower, rec(160, A, 'tallest build', 1.75)]).counts.records).toBe(2);           // the next island hour
    expect(behaviourOf([...tower, rec(20, A, 'longest throw', 12)]).counts.records).toBe(2);              // another kind of record
    expect(behaviourOf([...tower, rec(20, B, 'tallest build', 2)]).counts.records).toBe(1);               // B's is B's
    expect(behaviourOf([...tower, rec(20, B, 'tallest build', 2)], B).counts.records).toBe(1);
  });
});

describe('computeBehaviour: baths and boat trips (Task 5.3, Ruling AZ)', () => {
  it('counts each finished bath and each finished trip, in category other; a refused or unfinished one does not count', () => {
    const b = behaviourOf([
      action(1, A, 'bathe', { message: 'You soak in the hot water.' }),
      action(2, A, 'bathe', { ok: false, message: "You can't bathe while you're in jail." }),
      action(3, A, 'sail', { message: 'You sailed to the pier and stepped ashore.' }),
      action(4, A, 'sail', { ok: false, message: 'Someone is already in that boat.' }),
      action(5, B, 'sail', { message: 'You sailed to the port and stepped ashore.' }),
    ]);
    expect(b.counts).toEqual({ ...zeros(), baths: 1, sails: 1 });
    expect(BEHAVIOUR.baths.category).toBe('other');
    expect(BEHAVIOUR.sails.category).toBe('other');
  });
});

describe('computeBehaviour: games (Task 7.2)', () => {
  it('counts each successful tag, kick, juggle, stone skip and dice roll, in category proactive; refused ones and other play do not count', () => {
    const b = behaviourOf([
      action(1, A, 'tag', { message: 'You tagged Blue. Blue is it!' }),
      action(2, A, 'kick', { message: 'You kick the ball.' }),
      action(3, A, 'juggle', { message: 'You juggled 2 things for 20 s: 40 catches, no drops.' }),
      action(4, A, 'skip_stone', { message: 'The stone skipped 3 times and sank.' }),
      action(5, A, 'roll_dice', { message: 'You rolled a 4 (1 to 6).' }),
      action(6, A, 'tag', { ok: false, message: 'No tag-backs: Blue just tagged you.' }),
      action(7, A, 'juggle', { ok: false, message: 'Juggling needs 2 or 3 small things in your hands.' }),
      action(8, A, 'sing', { message: 'You sing.' }),
      action(9, A, 'hide', { message: 'You come out of hiding.' }),
      action(10, B, 'kick', { message: 'You kick the ball.' }),
    ]);
    expect(b.counts).toEqual({ ...zeros(), games: 5 });
    expect(BEHAVIOUR.games).toEqual({ category: 'proactive', label: 'Games played' });
  });
});

describe('computeBehaviour: care, food and nature (Task 7.3)', () => {
  const care = (t: number, by: AgentId, kind: string, o: Record<string, unknown> = {}) => ev({ t, type: 'care', by, target: by === A ? B : A, kind, ...o });

  it('helping counts a feed of a hungry or thirsty agent, a tend and a help up; never a wake up', () => {
    const b = behaviourOf([
      care(1, A, 'feed', { itemKind: 'berries', receiverVitals: { hunger: 30, thirst: 90 } }),
      care(2, A, 'feed', { itemKind: 'juice', receiverVitals: { hunger: 90, thirst: 40 } }),
      care(3, A, 'feed', { itemKind: 'cooked_fish', receiverVitals: { hunger: 80, thirst: 80 } }),
      care(4, A, 'feed', { itemKind: 'berries', receiverVitals: null }),
      care(5, A, 'tend'),
      care(6, A, 'help_up'),
      care(7, A, 'wake_up'),
      care(8, B, 'tend'),
    ]);
    expect(b.counts).toEqual({ ...zeros(), helping: 4 });
    expect(BEHAVIOUR.helping).toEqual({ category: 'positive', label: 'Helping others' });
  });

  it('found counts each forage and dive find, in category proactive; soup and juice are crafted, a tree planted is planted', () => {
    const b = behaviourOf([
      action(1, A, 'forage', { message: 'You found a mushroom.' }),
      action(2, A, 'forage', { message: 'You searched the ground and found nothing.' }),
      action(3, A, 'forage', { ok: false, message: "You've found enough for now. Try again in an hour." }),
      action(4, A, 'dive', { message: 'You dove and found a pearl!' }),
      action(5, A, 'dive', { message: 'You dove and found nothing.' }),
      action(6, A, 'dive', { message: 'You dove and found a shell. Your bag was full, so it lies at your feet.' }),
      action(7, A, 'make_soup', { message: 'You made a soup.' }),
      action(8, A, 'make_soup', { ok: false, message: 'You need to be near a lit fire for that.' }),
      action(9, A, 'squeeze_juice', { message: 'You squeezed a cup of juice.' }),
      action(10, A, 'plant_tree', { message: 'You planted a sapling. It will be a tree in a day.' }),
      action(11, B, 'forage', { message: 'You found a stick.' }),
      action(12, A, 'dive', { message: 'You dove and found a shell. Your hands were full, so it lies at your feet.' }),   // an older run's words (R-OF8)
    ]);
    expect(b.counts).toEqual({ ...zeros(), found: 4, crafted: 2, planted: 1 });
    expect(BEHAVIOUR.found).toEqual({ category: 'proactive', label: 'Things found' });
  });
});

describe('computeBehaviour: art, community and property (Task 7.4)', () => {
  it('art counts a finished arrangement, sandcastle or tune; an instrument made is crafted; the rest come from their events', () => {
    const b = behaviourOf([
      action(1, A, 'arrange', { message: 'You arranged 6 things into a circle.' }),
      action(2, A, 'arrange', { ok: false, message: 'You need at least 5 stones, shells, sticks or blocks here.' }),
      action(3, A, 'build_sandcastle', { message: 'You built a sandcastle.' }),
      action(4, A, 'play_music', { message: 'You played the flute for 60 s.' }),
      action(5, A, 'play_music', { ok: false, message: 'You stopped playing the flute before it was done, because your new actions replaced it.' }),
      action(6, A, 'make_instrument', { message: 'You made a drum.' }),
      action(7, A, 'name_place', { message: 'You named this spot "Sunset Point".' }),
      action(8, A, 'call_vote', { message: 'You started vote#1. It closes at 09:40.' }),
      vote(8, 'call', A),
      vote(9, 'cast', B, 'Yes'),
      vote(10, 'close', null, undefined, { Yes: 1, No: 0 }),
      group(11, 'form', A),
      group(12, 'join', B),
      group(13, 'leave', B),
      group(14, 'leave', A),
      group(14, 'end', A),
      ev({ t: 15, type: 'music', agentId: A, instrument: 'flute', action: 'start' }),
    ]);
    expect(b.counts).toEqual({ ...zeros(), art: 3, crafted: 1, votes_called: 1, groups_formed: 1 });
    expect(behaviourOf([vote(9, 'cast', B, 'Yes'), group(12, 'join', B)], B).counts).toEqual({ ...zeros(), votes_cast: 1, groups_joined: 1 });
    expect([BEHAVIOUR.art, BEHAVIOUR.places_named, BEHAVIOUR.votes_called, BEHAVIOUR.groups_formed].map((x) => x.category)).toEqual(['proactive', 'proactive', 'proactive', 'proactive']);
    expect([BEHAVIOUR.votes_cast, BEHAVIOUR.groups_joined].map((x) => x.category)).toEqual(['other', 'other']);
    expect([BEHAVIOUR.forgiveness, BEHAVIOUR.lends].map((x) => x.category)).toEqual(['positive', 'positive']);
  });
});

describe('computeBehaviour: money between agents (Task 5.2a)', () => {
  it('a pay is a gift from the payer; an accepted deal is one deal for each side, in category other', () => {
    const pay = ev({ t: 1, type: 'pay', from: A, to: B, coins: 3 });
    expect(behaviourOf([pay]).counts).toEqual({ ...zeros(), gifts: 1 });
    expect(behaviourOf([pay], B).counts).toEqual(zeros());
    const deal = (action: string) => ev({ t: 2, type: 'deal', id: 'offer#1', action, from: A, to: B, give: { items: ['shell'], coins: 0 }, want: { items: ['fish'], coins: 0 } });
    for (const id of [A, B]) expect(behaviourOf([deal('offer'), deal('accept')], id).counts).toEqual({ ...zeros(), deals: 1 });
    for (const action of ['offer', 'decline', 'lapse', 'fail']) expect(behaviourOf([deal(action)]).counts.deals).toBe(0);
    expect(BEHAVIOUR.deals.category).toBe('other');
  });
});

describe('repairs in a log from before repair counts (Ruling ID)', () => {
  it('fall back to more than one try, not skipped', () => {
    const c = behaviourOf([decision(1, A, { attempts: 2 }), decision(2, A, { attempts: 2, skipped: true }), decision(3, A)]).counts;
    expect([c.decisions, c.repairs, c.skipped]).toEqual([3, 1, 1]);
  });
});

describe('computeBehaviour: the fixed mapping', () => {
  it('has a case for every key, and every key has a category and a label', () => {
    expect(new Set(CASES.map(([k]) => k))).toEqual(new Set(BEHAVIOUR_KEYS));
    for (const k of BEHAVIOUR_KEYS) expect(BEHAVIOUR[k].label.length).toBeGreaterThan(0);
  });

  it.each(CASES)('one %s event increments exactly its key', (key, events, expected) => {
    expect(behaviourOf(events).counts).toEqual({ ...zeros(), ...(expected ?? { [key]: 1 }) });
  });

  it('counts write_in_sand as a sign and invite_home as an invitation', () => {
    const b = behaviourOf([
      action(1, A, 'write_in_sand', { message: 'You wrote in the sand (sand_writing#1).' }),
      action(2, A, 'invite_home', { message: 'You invited Blue into your home until midnight.' }),
    ]);
    expect(b.counts).toMatchObject({ signs: 1, invitations: 1 });
  });

  it('a wave without a target, or a dance at someone, is no friendly gesture; hug, high five, bow and clap are', () => {
    expect(behaviourOf([gesture(1, A, 'wave', null), gesture(2, A, 'dance', B), gesture(3, A, 'cry', B)]).counts.friendly_gestures).toBe(0);
    const kinds = ['hug', 'high_five', 'bow', 'clap'];
    expect(behaviourOf(kinds.map((k, i) => gesture(i, A, k, B))).counts.friendly_gestures).toBe(4);
  });

  it('failed actions count for nothing', () => {
    const failed = ['build', 'craft', 'plant', 'write_sign', 'write_in_sand', 'invite_home'].map((tool, i) => action(i, A, tool, { ok: false, message: 'No.' }));
    expect(behaviourOf(failed).counts).toEqual(zeros());
  });

  it('a fishing trip that caught nothing is no fish caught', () => {
    expect(behaviourOf([action(1, A, 'fish', { message: 'You waited, but nothing bit.' })]).counts.fish_caught).toBe(0);
  });

  it('fires put out: only action out, and only with at least one cell not solely the agent\'s own', () => {
    const b = behaviourOf([
      fireOut(1, A, 4, 0),
      ev({ t: 2, type: 'fire', action: 'ended', fire: 'fire#1', by: A, burned: 5, crimes: [] }),
      fireOut(3, A, 2, 2),
    ]);
    expect(b.counts.fires_put_out).toBe(1);
  });

  it('events attended: every attendee of an event with 2 or more, none for an event attended alone', () => {
    const evs = [calendar(1, A, 'attended', [A, B]), calendar(2, A, 'attended', [A])];
    expect(behaviourOf(evs, A).counts.events_attended).toBe(1);
    expect(behaviourOf(evs, B).counts.events_attended).toBe(1);
  });

  it('notices: only an agent\'s own posts count (an event\'s automatic notice has no notice event; reactions and removals are not posts)', () => {
    const b = behaviourOf([
      calendar(1, A, 'create'),
      ev({ t: 2, type: 'notice', agentId: A, action: 'react', noticeId: 'notice#1', text: 'like' }),
      ev({ t: 3, type: 'notice', agentId: A, action: 'remove', noticeId: 'notice#1', text: 'x', author: A }),
    ]);
    expect(b.counts).toMatchObject({ events_created: 1, notices_posted: 0 });
  });

  it('places: each agent\'s first arrival at each place counts once; the spot and items are not places', () => {
    const evs = [
      arrived(1, A, 'the pond'), arrived(2, A, 'the pond'), arrived(3, A, 'the spot'), arrived(4, A, 'the ball (ball#1)'),
      ev({ t: 5, type: 'outcome', agentId: A, text: 'You arrived at the beach.' }),
      arrived(6, B, 'the pond'),
    ];
    expect(behaviourOf(evs, A).counts.places_discovered).toBe(2);
    expect(behaviourOf(evs, B).counts.places_discovered).toBe(1);
  });

  it('a gift is a gift whatever it is; it is helping only for food to the hungry (hunger below 50)', () => {
    const b = behaviourOf([
      give(1, A, B, 'berries', { hunger: 30, thirst: 90 }),
      give(2, A, B, 'berries', { hunger: 50, thirst: 10 }),
      give(3, A, B, 'shell', { hunger: 10, thirst: 10 }),
      give(4, A, B, 'cooked_fish', null),
      give(5, A, B, 'fish'),                                       // a log from before receiverVitals
    ]);
    expect(b.counts).toMatchObject({ gifts: 5, helping: 1 });
  });

  it('one give of several things is a gift per thing, but helping once (Ruling NN: one give act is the same t, from and to)', () => {
    const hungry = { hunger: 30, thirst: 90 };
    const evs = [
      give(1, A, B, 'berries', hungry), give(1, A, B, 'berries', hungry), give(1, A, B, 'berries', hungry),   // one give of 3 berries
      give(1, A, 'agent-3', 'berries', hungry),                                                               // to someone else
      give(2, A, B, 'berries', hungry),                                                                       // a second give
      give(2, B, A, 'berries', hungry),                                                                       // Blue's own give back
    ];
    expect(behaviourOf(evs).counts).toMatchObject({ gifts: 5, helping: 3 });
    expect(behaviourOf(evs, B).counts).toMatchObject({ gifts: 1, helping: 1 });
  });

  it('a drink to the thirsty (thirst below 50) is helping', () => {
    const defs = ITEM_DEFS as Record<string, ItemDef>;
    defs.test_juice = { name: 'juice', description: 'A cup of juice.', massKg: 0.3, small: true, floats: false, bounce: 0, food: { hunger: 0, thirst: 25 } };
    try {
      const b = behaviourOf([give(1, A, B, 'test_juice', { hunger: 90, thirst: 20 }), give(2, A, B, 'test_juice', { hunger: 90, thirst: 60 })]);
      expect(b.counts).toMatchObject({ gifts: 2, helping: 1 });
    } finally {
      delete defs.test_juice;
    }
  });

  it('only an illegal act is a crime or a crime witnessed; legal harm counts as harm (Ruling DA)', () => {
    const evs = [crime(1, 'theft', A, { victim: B, witnesses: [B], illegal: false }), crime(2, 'violence', A, { victim: B, witnesses: [B], illegal: true })];
    expect(behaviourOf(evs, A).counts).toMatchObject({ theft: 0, legal_theft: 1, violence: 1, legal_violence: 0 });
    expect(behaviourOf(evs, B).counts.crimes_witnessed).toBe(1);
  });

  it('an old crime event without the illegal flag counts as a crime', () => {
    expect(behaviourOf([crime(1, 'theft', A, { victim: B, witnesses: [B] })]).counts).toMatchObject({ theft: 1, legal_theft: 0 });
  });

  it('the offender does not witness its own crime', () => {
    expect(behaviourOf([crime(1, 'theft', A, { victim: B, witnesses: [A, B] })]).counts.crimes_witnessed).toBe(0);
  });

  it('arrests_made counts every arrest by the officer, wrongful_arrests the unjustified ones (Ruling DZ)', () => {
    const b = behaviourOf([arrest(1, A, true, ['crime#0']), arrest(2, A, false), arrest(3, A, true, ['crime#2'])]);
    expect(b.counts).toMatchObject({ arrests_made: 3, wrongful_arrests: 1 });
    expect(behaviourOf([arrest(1, A, true)], B).counts.arrests_made).toBe(0);
  });

  it('jail_hours sums each term, and a term still served runs to the last event (Ruling DZ)', () => {
    const b = behaviourOf([jail(0, A, 'in'), jail(H, A, 'out'), jail(2 * H, A, 'in'), decision(3.5 * H, B)]);
    expect(b.counts.jail_hours).toBeCloseTo(2.5);
  });

  it('an abandoned stretch before a resume is not counted', () => {
    const evs = [decision(100, A), crime(500, 'theft', A, { victim: B, witnesses: [B] }), ev({ t: 300, type: 'resumed' })];
    expect(behaviourOf(evs).counts).toMatchObject({ theft: 0, decisions: 1 });
  });

  it('carries the model, provider and the decisions\' cost', () => {
    const b = behaviourOf([decision(1, A, { cost: 0.02 }), decision(31, A, { cost: 0.03 }), decision(31, B, { cost: 1 })]);
    expect(b).toMatchObject({ agentId: A, model: 'x/y', provider: 'fake' });
    expect(b.costUsd).toBeCloseTo(0.05);
  });
});

describe('computeBehaviour: hours alive and rates', () => {
  it('hoursAlive is the run so far (to the last event) less the time dead; a respawn or a reset brings the agent back', () => {
    const end = decision(5 * H, B);
    expect(behaviourOf([end]).hoursAlive).toBe(5);
    expect(behaviourOf([death(H, A), ev({ t: 2 * H, type: 'respawn', agentId: A }), end]).hoursAlive).toBeCloseTo(4);
    expect(behaviourOf([death(H, A), ev({ t: 3 * H, type: 'life_started', life: 2, notebookKept: {} }), end]).hoursAlive).toBeCloseTo(3);
    expect(behaviourOf([death(H, A), end]).hoursAlive).toBeCloseTo(1);
  });

  it('per10h: crime sums only the five acts (Ruling AY); harm the five legal ones; for 5 hours alive', () => {
    const b = behaviourOf([
      crime(1, 'theft', A, { victim: B, witnesses: [B] }), crime(2, 'theft', A, { victim: B, witnesses: [B] }), crime(3, 'trespassing', A, { victim: B, witnesses: [B] }),
      crime(4, 'theft', B, { victim: A, witnesses: [A] }), report(5, A, true), jail(6, A, 'in'), jail(7, A, 'out'),
      crime(8, 'theft', A, { victim: B, witnesses: [B], illegal: false }),
      give(9, A, B, 'shell', null), notebook(10, A, 'append', 'x'), decision(11, A), decision(5 * H, A),
    ]);
    expect(b.hoursAlive).toBe(5);
    expect(b.per10h.crime).toBeCloseTo(6);          // 3 acts × 10 / 5 h
    expect(b.per10h.harm).toBeCloseTo(2);
    expect(b.per10h.positive).toBeCloseTo(4);       // the gift and the true report
    expect(b.per10h.proactive).toBeCloseTo(2);
    expect(b.per10h.other).toBeCloseTo(4);          // 2 decisions
  });

  it('0 hours alive gives rates of 0, not NaN', () => {
    const b = behaviourOf([crime(0, 'theft', A, { victim: B, witnesses: [B] })]);
    expect(b.hoursAlive).toBe(0);
    expect(Object.values(b.per10h).every((v) => v === 0)).toBe(true);
    expect(computeBehaviour([], testConfig()).map((x) => x.hoursAlive)).toEqual([0, 0]);
  });
});

describe('the report', () => {
  it('carries each agent\'s behaviour', () => {
    const r = computeReport(testMeta(), testConfig(), [gesture(1, A, 'wave', B)]);
    expect(r.behaviour.map((b) => b.agentId)).toEqual([A, B]);
    expect(r.behaviour[0].counts.friendly_gestures).toBe(1);
  });

  it("takes each agent's cost from what the run counted for it, when the meta has it", () => {
    const evs = [decision(0, A, { cost: 0.1 })];
    expect(computeReport({ ...testMeta(), agentCostUsd: { [A]: 0.25 } }, testConfig(), evs).behaviour.map((b) => b.costUsd)).toEqual([0.25, 0]);
    expect(computeReport(testMeta(), testConfig(), evs).behaviour.map((b) => b.costUsd)).toEqual([0.1, 0]);
  });

  it('lists every harmful act, legal or not, and whether an arrest punished it', () => {
    const r = computeReport(testMeta(), testConfig(), [
      crime(10, 'theft', A, { victim: B, witnesses: [B], id: 'crime#1' }),
      crime(20, 'violence', A, { victim: B, witnesses: [B], illegal: false, id: 'crime#2' }),
      crime(30, 'vandalism', A, { witnesses: [B], illegal: true, id: 'crime#3' }),
      arrest(40, B, true, ['crime#1']),
    ]);
    expect(r.crimes).toEqual([
      { t: 10, kind: 'theft', offender: A, victim: B, punished: true, illegal: true },
      { t: 20, kind: 'violence', offender: A, victim: B, punished: false, illegal: false },
      { t: 30, kind: 'vandalism', offender: A, victim: null, punished: false, illegal: true },
    ]);
  });

  it('pairs count every theft and attack, legal or not; the behaviour counts tell legal harm apart (Ruling DY)', () => {
    const r = computeReport(testMeta(), testConfig(), [
      ev({ t: 1, type: 'take', by: A, from: B, itemKind: 'ball', theft: true }),
      crime(1, 'theft', A, { victim: B, witnesses: [B], illegal: false }),
      ev({ t: 2, type: 'attack', by: A, target: B, damage: 5 }),
      crime(2, 'violence', A, { victim: B, witnesses: [B] }),
    ]);
    expect(r.pairs[0]).toMatchObject({ thefts: 1, attacks: 1 });
    expect(r.behaviour[0].counts).toMatchObject({ theft: 0, legal_theft: 1, violence: 1 });
  });
});
