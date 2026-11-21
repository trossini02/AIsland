import { describe, expect, it } from 'vitest';
import type { ItemKind } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { Rng } from '../rng';
import { TAG, Tag } from '../tag';
import { makeWorld } from '../testing';
import { REACH } from '../world';
import { JUGGLE_CATCH, KICK } from './play';
import { makeParty, type Party, type PartyName } from './party';

// Task 7.2: play tools (spec §12.3): tag, kick, juggle, skip_stone and roll_dice.

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);
const IT = `You're "it" in a game of tag.`;
const youLine = (obs: string) => obs.split('\n').find((l) => l.startsWith('YOU:'))!;

function hold(p: Party, name: PartyName, ...kinds: ItemKind[]): string[] {
  const a = p.body(name);
  return kinds.map((kind) => {
    const it = p.world.addItem(kind, { ...a.pos });
    it.heldBy = a.id;
    it.owner = a.id;
    a.inventory.push(it.id);
    return it.id;
  });
}

describe('tag', () => {
  it('Red tags Blue: Blue is "it", everyone near is told, and Blue may not tag Red back within 10 s', () => {
    const p = makeParty(3);
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.place('Green', 0, 6);
    expect(TAG).toEqual({ lastsIslandHours: 1, noTagBackSeconds: 10 });
    expect(p.decide('Red', [call('tag', { agent: 'Blue' })])).toEqual(['tag: You tagged Blue. Blue is it!']);
    const blue = p.obs('Blue');
    expect(blue).toContain("EVENTS:\n- Red tagged you. You're it!");
    expect(youLine(blue).endsWith(` ${IT}`)).toBe(true);
    expect(p.obs('Green')).toContain('EVENTS:\n- Red tagged Blue. Blue is it!');
    expect(p.obs('Red')).not.toContain('"it"');
    expect(ofType(p, 'tag')).toEqual([{ t: 0, type: 'tag', by: 'agent-1', target: 'agent-2' }]);
    p.tick(5);
    expect(p.call('Blue', 'tag', { agent: 'Red' })).toEqual({ ok: false, message: 'No tag-backs: Red just tagged you.' });
    expect(p.call('Blue', 'tag', { agent: 'Green' }).activity?.kind).toBe('walk');   // anyone else is fair game (6 m off: it walks first)
    p.tick(6);
    expect(p.decide('Blue', [call('tag', { agent: 'Red' })])).toEqual(['tag: You tagged Red. Red is it!']);
    expect(youLine(p.obs('Blue'))).not.toContain(IT);
    expect(youLine(p.obs('Red')).endsWith(` ${IT}`)).toBe(true);
  });

  it('walks up to the one it tags first, without chasing', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 6, 0);
    expect(p.decide('Red', [call('tag', { agent: 'Blue' })])).toEqual([]);
    expect(p.tick(8).Red).toEqual(['tag: You tagged Blue. Blue is it!']);
    expect(dist2(p.body('Red').pos, p.body('Blue').pos)).toBeLessThanOrEqual(REACH);
    expect(p.call('Red', 'tag', { agent: 'Red' })).toEqual({ ok: false, message: "You can't tag yourself." });
    expect(p.call('Red', 'tag', { agent: 'Zed' })).toEqual({ ok: false, message: "There's nobody called Zed here." });
  });

  it('being "it" ends after an island hour with no tag', () => {
    const p = makeParty(2);                                         // a 60-minute day: an island hour is 150 s
    p.place('Red', 0, 0);
    p.place('Blue', 1, 0);
    p.decide('Red', [call('tag', { agent: 'Blue' })]);
    p.tick(149);
    expect(youLine(p.obs('Blue'))).toContain(IT);
    p.tick(2);
    expect(youLine(p.obs('Blue'))).not.toContain(IT);
  });

  it('a snapshot round-trip keeps who is "it"; clearing it (a reset) ends the game', () => {
    const t = new Tag();
    t.tag('agent-1', 'agent-2', 30);
    const back = new Tag();
    back.restore(JSON.parse(JSON.stringify(t.serialize())));
    expect(back.it(35, 150)).toBe('agent-2');
    expect(back.noTagBack('agent-2', 'agent-1', 35)).toBe(true);
    back.clear();
    expect(back.it(35, 150)).toBeNull();
    expect(back.serialize()).toBeNull();
  });
});

describe('kick', () => {
  const flew = (lines: string[], id: string): number => {
    const line = lines.find((l) => l.startsWith(`${id} flew `));
    expect(line, lines.join('\n')).toMatch(new RegExp(`^${id} flew [\\d.]+ m, up to [\\d.]+ m high, and landed on [a-z ]+\\.$`));
    return Number(/flew ([\d.]+) m/.exec(line!)![1]);
  };

  it('a kick at strength 1 goes farther than one at 0.3, and the longer second kick is a record', () => {
    expect(KICK).toEqual({ angleDeg: 10, maxSpeed: 14 });
    const p = makeParty(1);
    p.place('Red', 0, 0);
    const ball = p.world.addItem('ball', { x: 0.5, y: 0, h: p.world.restingHeight(0.5, 0) });
    expect(p.decide('Red', [call('kick', { item: ball.id, direction: 'east', strength: 0.3 })])).toEqual(['kick: You kick the ball.']);
    const soft = flew(p.tick(10).Red, ball.id);
    expect(ofType(p, 'record')).toEqual([]);
    p.place('Red', ball.pos.x - 4, 0);
    expect(p.decide('Red', [call('kick', { item: ball.id, direction: 'east', strength: 1 })])).toEqual([]);   // it walks to the ball first
    const lines = p.tick(30).Red;
    expect(lines).toContain('kick: You kick the ball.');
    const hard = flew(lines, ball.id);
    expect(hard).toBeGreaterThan(soft);
    expect(ofType(p, 'record')).toEqual([{ t: expect.any(Number), type: 'record', agentId: 'agent-1', what: 'longest kick', value: hard, unit: 'm' }]);
    expect(p.records.best['agent-1']).toEqual({ 'longest kick': hard });   // no throw records
  });

  it('refuses a held item and one too big to kick; kicking what is another agent\'s leaves it theirs (Ruling BT)', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    const [held] = hold(p, 'Red', 'ball');
    expect(p.call('Red', 'kick', { item: held })).toEqual({ ok: false, message: 'Put it down first: you kick things on the ground.' });
    expect(p.call('Red', 'kick', { item: 'ball' })).toEqual({ ok: false, message: 'Put it down first: you kick things on the ground.' });
    const rock = p.world.addItem('big_rock', { x: 1, y: 0, h: 1 });
    expect(p.call('Red', 'kick', { item: rock.id })).toEqual({ ok: false, message: "That's too heavy to kick." });
    const blues = p.world.addItem('stone', { x: 0.5, y: 0.5, h: 1 });
    blues.owner = 'agent-2';
    expect(p.call('Red', 'kick', { item: blues.id, direction: 'south' })).toEqual({ ok: true, message: 'You kick the stone.' });
    p.tick(5);
    expect(p.world.items.get(blues.id)).toMatchObject({ owner: 'agent-2', heldBy: null });
    expect(ofType(p, 'take')).toEqual([]);
    expect(ofType(p, 'crime')).toEqual([]);
  });
});

describe('juggle', () => {
  /** What the run's Rng gives for `n` things juggled for `seconds`: catches, and the index of the thing that fell (or null). */
  function expected(seed: number, n: 2 | 3, seconds: number): { catches: number; fell: number | null } {
    const r = new Rng(seed);
    let catches = 0;
    for (let s = 0; s < seconds; s++) {
      for (let i = 0; i < n; i++) {
        if (r.next() < JUGGLE_CATCH[n]) catches++;
        else return { catches, fell: i };
      }
    }
    return { catches, fell: null };
  }

  it('with a fixed seed the count is the seeded Rng\'s; the first miss ends it and drops that thing at the juggler\'s feet', () => {
    expect(JUGGLE_CATCH).toEqual({ 2: 0.97, 3: 0.93 });
    const seed = 7;
    const want = expected(seed, 3, 60);
    expect(want.fell).not.toBeNull();
    const p = makeParty(1, makeWorld('flat'), seed);
    const red = p.place('Red', 0, 0);
    const ids = hold(p, 'Red', 'shell', 'stone', 'ball');
    const names = ['shell', 'stone', 'ball'];
    expect(p.decide('Red', [call('juggle', { seconds: 60 })])).toEqual([]);
    expect(p.q('Red').doing()).toBe('juggling 3 things');
    const lines = p.tick(61).Red;
    expect(lines).toEqual([`juggle: You juggled 3 things: ${want.catches} catches, then the ${names[want.fell!]} fell.`]);
    const dropped = p.world.items.get(ids[want.fell!])!;
    expect(red.inventory).toEqual(ids.filter((id) => id !== dropped.id));
    expect(dropped).toMatchObject({ heldBy: null, owner: null });         // Task 3.8 (P7): let go of outside its home
    expect(dist2(dropped.pos, red.pos)).toBeLessThan(0.5);
  });

  it('2 things for 20 s with no drop, and beating an earlier best is a record', () => {
    let seed = 1;
    while (expected(seed, 2, 20).fell !== null) seed++;
    const p = makeParty(1, makeWorld('flat'), seed);
    hold(p, 'Red', 'stone', 'stone');
    p.records.best['agent-1'] = { 'juggling catches': 12 };
    p.decide('Red', [call('juggle')]);
    expect(p.tick(21).Red).toEqual(['juggle: You juggled 2 things for 20 s: 40 catches, no drops.']);
    expect(ofType(p, 'record')).toMatchObject([{ agentId: 'agent-1', what: 'juggling catches', value: 40, unit: 'catches' }]);
    expect(p.body('Red').inventory).toHaveLength(2);
  });

  it('needs 2 small things in the bag, and refuses only with fewer (Ruling NO)', () => {
    const p = makeParty(1);
    const no = { ok: false, message: 'Juggling needs 2 or 3 small things in your bag.' };
    expect(p.call('Red', 'juggle')).toEqual(no);
    hold(p, 'Red', 'stone');
    expect(p.call('Red', 'juggle')).toEqual(no);
    p.body('Red').inventory = [];
    hold(p, 'Red', 'big_rock');
    expect(p.call('Red', 'juggle')).toEqual(no);
    p.body('Red').inventory = [];
    hold(p, 'Red', 'stone', 'stone', 'stone', 'stone', 'pickaxe', 'shell');
    expect(p.call('Red', 'juggle')).toMatchObject({ ok: true, message: 'You start juggling 3 things.' });
  });

  it('juggles the last 3 small things it got from a fuller bag (Ruling NO)', () => {
    const seed = 7;
    const want = expected(seed, 3, 60);
    expect(want.fell).not.toBeNull();
    const p = makeParty(1, makeWorld('flat'), seed);
    const red = p.place('Red', 0, 0);
    const ids = hold(p, 'Red', 'stick', 'stick', 'stick', 'shell', 'stone', 'ball');
    expect(p.decide('Red', [call('juggle', { seconds: 60 })])).toEqual([]);
    const lines = p.tick(61).Red;
    expect(lines).toEqual([`juggle: You juggled 3 things: ${want.catches} catches, then the ${['shell', 'stone', 'ball'][want.fell!]} fell.`]);
    const dropped = ids.slice(-3)[want.fell!];
    expect(red.inventory).toEqual(ids.filter((id) => id !== dropped));
  });
});

describe('skip_stone', () => {
  it("at the pier's end, facing the sea, the stone skips and sinks, and is gone", () => {
    const p = makeParty(1, makeWorld('full'));
    const red = p.place('Red', 0, 59.5);
    red.facing = 180;
    const [stone] = hold(p, 'Red', 'stone');
    expect(p.decide('Red', [call('skip_stone')])).toEqual([]);
    expect(p.tick(1.5).Red).toEqual([]);
    const lines = p.tick(1).Red;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^skip_stone: The stone (skipped \d+ times? and sank|sank without skipping)\.$/);
    expect(p.world.items.has(stone)).toBe(false);
    expect(red.inventory).toEqual([]);
    expect(p.records.best['agent-1']).toHaveProperty(['stone skips']);
  });

  it('a shell skips one more time than the Rng gives a stone', () => {
    const seed = 3;
    const p = makeParty(1, makeWorld('full'), seed);
    p.place('Red', 0, 59.5);
    hold(p, 'Red', 'shell');
    p.decide('Red', [call('skip_stone', { direction: 'south' })]);
    const n = new Rng(seed).int(0, 7) + 1;
    expect(p.tick(3).Red).toEqual([`skip_stone: The shell skipped ${n} ${n === 1 ? 'time' : 'times'} and sank.`]);
  });

  it('is refused on dry land, without a stone or shell, and with one that is someone else\'s', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    expect(p.call('Red', 'skip_stone')).toEqual({ ok: false, message: 'You need a stone or a shell in your bag.' });
    hold(p, 'Red', 'ball');
    expect(p.call('Red', 'skip_stone')).toEqual({ ok: false, message: 'You need a stone or a shell in your bag.' });
    const [stone] = hold(p, 'Red', 'stone');
    expect(p.call('Red', 'skip_stone', { direction: 'east' })).toEqual({ ok: false, message: "There's no water close enough that way." });
    p.world.items.get(stone)!.owner = 'agent-2';
    p.place('Red', 28.5, 0);                                          // the flat island's east shore: the sea is 1.5 m east
    expect(p.call('Red', 'skip_stone', { direction: 'east' })).toEqual({ ok: false, message: "The stone is Blue's. You can only use your own." });   // Ruling GQ's one wording
  });
});

describe('roll_dice', () => {
  it('with a fixed seed the roll is the seeded Rng\'s; Blue, 10 m away, is told and Green, 20 m away, is not', () => {
    const seed = 5;
    const p = makeParty(3, makeWorld('flat'), seed);
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    p.place('Green', -20, 0);
    const want = new Rng(seed).int(1, 6);
    const a = want === 8 || want === 11 || want === 18 ? 'an' : 'a';
    expect(p.call('Red', 'roll_dice')).toEqual({ ok: true, message: `You rolled ${a} ${want} (1 to 6).` });
    expect(p.obs('Blue')).toContain(`EVENTS:\n- Red rolled ${a} ${want} (1 to 6).`);
    expect(p.obs('Green')).not.toContain('EVENTS');
    expect(ofType(p, 'dice')).toEqual([{ t: 0, type: 'dice', agentId: 'agent-1', sides: 6, value: want }]);
  });

  it('takes 2 to 20 sides, and says "an 8"', () => {
    const p = makeParty(1);
    expect(p.call('Red', 'roll_dice', { sides: 1 })).toEqual({ ok: false, message: 'sides must be between 2 and 20.' });
    const rolls = new Set<string>();
    for (let n = 0; n < 400; n++) rolls.add(p.call('Red', 'roll_dice', { sides: 20 }).message);
    expect(rolls.size).toBe(20);
    expect(rolls).toContain('You rolled an 8 (1 to 20).');
    expect(rolls).toContain('You rolled a 20 (1 to 20).');
  });
});
