import { describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { ALL_ILLEGAL, fullWorld, type WorldConfig } from '../../shared/config';
import { bearingDeg, dist2 } from '../../shared/geometry';
import { witnessesOf } from '../law/crimes';
import { Police } from '../law/police';
import { Plans } from '../plans';
import { makeWorld } from '../testing';
import { stepVitals } from '../vitals';
import { REACH, World } from '../world';
import { generateWorld } from '../worldgen';
import { HIDE } from './body';
import { makeParty, type Party } from './party';
import { vitalMods } from './survival';

// Task 7.2: body tools (spec §12.3): sit, follow, hide, look_at and point_at.

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
const KEEP = 'To keep going, use only quick actions or wait; a new lasting action stops it.';
const actionsOf = (p: Party, tool: string) => p.events.filter((e) => e.type === 'action' && e.tool === tool);

describe('sit', () => {
  it('sits where it stands: the body sits, others see it sitting, and the busy line has no time left', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    expect(p.call('Red', 'sit')).toMatchObject({ ok: true, message: 'You sit down on the ground.' });
    expect(p.decide('Red', [call('sit')])).toEqual([]);
    p.tick(1);
    expect(p.body('Red').anim).toBe('sit');
    expect(p.obs('Blue')).toMatch(/^- Red \(agent\) 10 m west, sitting$/m);
    expect(p.obs('Red')).toContain(`\nBusy: sitting. ${KEEP}\n`);
    expect(p.q('Red').doing()).toBe('sitting');
    // Quick actions and wait keep it going (Rulings FT, FW).
    expect(p.decide('Red', [call('look_at', { target: 'Blue' }), call('wait', { seconds: 5 })])).toEqual(['look_at: You look at Blue.', 'wait: You keep sitting.']);
    p.tick(5);
    expect(p.body('Red').anim).toBe('sit');
  });

  it('a new lasting action, or stop, gets it up again', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    p.decide('Red', [call('sit')]);
    p.tick(1);
    expect(p.decide('Red', [call('go_to', { target: '5,0' })])).toEqual(['sit: You get up.']);
    p.tick(1);
    expect(p.body('Red').anim).toBe('walk');
    p.tick(5);
    p.decide('Red', [call('sit')]);
    p.tick(1);
    expect(p.decide('Red', [call('stop')])).toEqual(['sit: You get up.', 'stop: You stand still.']);
    p.tick(1);
    expect(p.body('Red').anim).toBe('idle');
    expect(actionsOf(p, 'sit').map((e) => e.type === 'action' && e.ok)).toEqual([true, true]);
    expect(p.call('Red', 'sit').ok).toBe(true);
  });

  it("won't sit down twice", () => {
    const p = makeParty(1);
    p.decide('Red', [call('sit')]);
    p.tick(1);
    expect(p.decide('Red', [call('sit')])).toEqual(["sit: You're already sitting."]);
    expect(p.body('Red').anim).toBe('sit');
  });

  it('with sleep on, 600 s of sitting costs half the energy of 600 s of standing', () => {
    const p = makeParty(2);
    const red = p.place('Red', 0, 0);
    const blue = p.place('Blue', 10, 0);
    p.decide('Red', [call('sit')]);
    const w = p.world;
    for (let n = 0; n < 6000; n++) {
      p.tick(0.1);
      for (const a of [red, blue]) stepVitals(a, 0.1, w.clock.dayLengthSec, w.cfg.vitals, vitalMods(w, a), w.t);
    }
    const sat = 100 - red.vitals!.energy;
    const stood = 100 - blue.vitals!.energy;
    expect(stood).toBeGreaterThan(10);
    expect(sat).toBeCloseTo(stood / 2, 6);
  });

  it('walks within reach of a lounger, then sits on it', () => {
    const p = makeParty(1, makeWorld('full'));
    const lounger = [...p.world.objects.values()].find((o) => o.kind === 'lounger' && o.pos.x > 0)!;
    p.place('Red', lounger.pos.x - 5, lounger.pos.y - 2);
    expect(p.call('Red', 'sit', { target: lounger.id }).activity?.kind).toBe('walk');
    p.decide('Red', [call('sit', { target: lounger.id })]);
    p.tick(10);
    expect(dist2(p.body('Red').pos, lounger.pos)).toBeLessThanOrEqual(REACH);
    expect(p.body('Red').anim).toBe('sit');
    expect(p.q('Red').busy(p.ctx('Red'))).toEqual({ what: `sitting on ${lounger.id}`, left: null, unit: 's' });
    expect(p.call('Red', 'sit', { target: lounger.id })).toMatchObject({ ok: true, message: `You sit down on ${lounger.id}.` });
  });

  it("refuses a seat that isn't one, one out of sight, and sitting down in the water", () => {
    const p = makeParty(1, makeWorld('full'));
    const of = (kind: string) => [...p.world.objects.values()].find((o) => o.kind === kind)!;
    const bed = of('bed');
    p.place('Red', bed.pos.x + 1, bed.pos.y - 2);
    expect(p.call('Red', 'sit', { target: of('tree').id })).toEqual({ ok: false, message: "You can't sit on that." });
    expect(p.call('Red', 'sit', { target: of('lounger').id })).toEqual({ ok: false, message: "That's too far away to see clearly." });
    expect(p.call('Red', 'sit', { target: bed.id }).ok).toBe(true);
    for (const kind of ['fallen_log', 'campfire']) {
      const seat = of(kind);
      p.place('Red', seat.pos.x + 1, seat.pos.y);
      expect(p.call('Red', 'sit', { target: seat.id }), kind).toMatchObject({ ok: true, message: `You sit down on ${seat.id}.` });
    }
    p.place('Red', 0, 62);                                            // the sea off the end of the pier
    expect(p.call('Red', 'sit')).toEqual({ ok: false, message: "You can't sit down in the water." });
  });

  it('sit("campfire") sits on the campfire instead of refusing', () => {
    const p = makeParty(1, makeWorld('full'));
    const fire = [...p.world.objects.values()].find((o) => o.kind === 'campfire')!;
    p.place('Red', fire.pos.x + 1, fire.pos.y);
    expect(p.call('Red', 'sit', { target: 'campfire' })).toMatchObject({ ok: true, message: `You sit down on ${fire.id}.` });
  });

  it('sit by a place name takes "the campfire" and a spaced kind, and refuses out of range or a place with no seat', () => {
    const p = makeParty(1, makeWorld('full'));
    const fire = [...p.world.objects.values()].find((o) => o.kind === 'campfire')!;
    p.place('Red', fire.pos.x + 1, fire.pos.y);
    expect(p.call('Red', 'sit', { target: 'The  Campfire' })).toMatchObject({ ok: true, message: `You sit down on ${fire.id}.` });
    p.place('Red', fire.pos.x + 60, fire.pos.y);
    expect(p.call('Red', 'sit', { target: 'campfire' })).toEqual({ ok: false, message: "You can't sit on that." });
    p.place('Red', fire.pos.x + 1, fire.pos.y);
    expect(p.call('Red', 'sit', { target: 'pond' })).toEqual({ ok: false, message: "You can't sit on that." });
  });

  it('gets up when the seat is gone', () => {
    const p = makeParty(1);
    const log = p.world.addObject('fallen_log', 'fallen log', { x: 1, y: 0, h: 1 }, 1);
    p.place('Red', 0, 0);
    p.decide('Red', [call('sit', { target: log.id })]);
    p.tick(1);
    p.world.removeObject(log.id);
    expect(p.tick(0.2).Red).toEqual([`sit: You get up: ${log.id} is gone.`]);
    expect(p.body('Red').anim).toBe('idle');
  });
});

describe('look_at', () => {
  it('turns Red to face Blue, and Blue is told', () => {
    const p = makeParty(3);
    p.place('Red', 0, 0);
    p.place('Blue', 6, -4);
    p.place('Green', -25, 0);
    expect(p.call('Red', 'look_at', { target: 'Blue' })).toEqual({ ok: true, message: 'You look at Blue.' });
    expect(p.obs('Blue')).toContain('EVENTS:\n- Red is looking at you.');
    const want = bearingDeg(p.body('Red').pos, p.body('Blue').pos);
    expect(Math.abs(p.body('Red').facing - want)).toBeLessThan(1);
    // 25 m away: out of sight (Ruling HX): Red still turns toward Green, is told it can't see Green, and Green isn't told.
    expect(p.call('Red', 'look_at', { target: 'Green' })).toEqual({ ok: true, message: 'You turn toward Green, but Green is out of sight.' });
    expect(p.obs('Green')).not.toContain('EVENTS');
    expect(Math.abs(p.body('Red').facing - 270)).toBeLessThan(1);
  });

  it('aimed at an agent 100 m away, out of sight, still turns Red toward it but says so; in sight it is unchanged (Ruling HX)', () => {
    const p = makeParty(3, makeWorld('full'));
    p.place('Red', -45, 0);
    p.place('Blue', -40, 0);
    p.place('Green', 55, 0);
    expect(p.call('Red', 'look_at', { target: 'Green' })).toEqual({ ok: true, message: 'You turn toward Green, but Green is out of sight.' });
    expect(Math.abs(p.body('Red').facing - 90)).toBeLessThan(1);
    expect(p.obs('Green')).not.toContain('EVENTS');
    expect(p.call('Red', 'look_at', { target: 'Blue' })).toEqual({ ok: true, message: 'You look at Blue.' });
    expect(p.obs('Blue')).toContain('EVENTS:\n- Red is looking at you.');
  });

  it("gives resolveTarget's words for an unknown target, and names things the way point_at does", () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    const t = p.world.resolveTarget('Nobody', p.body('Red').pos) as { message: string };
    expect(p.call('Red', 'look_at', { target: 'Nobody' })).toEqual({ ok: false, message: t.message });
    expect(p.call('Red', 'look_at', { target: '0,-5' })).toEqual({ ok: true, message: 'You look at a spot to the north.' });
    expect(p.call('Red', 'look_at', { target: 'Red' })).toEqual({ ok: false, message: "You can't look at yourself." });
  });
});

describe('point_at', () => {
  it("Blue, 10 m away, sees what Red points at; Green, 40 m away, doesn't", () => {
    const p = makeParty(3);
    p.place('Red', -20, 0);
    p.place('Blue', -10, 0);
    p.place('Green', 20, 0);
    const flag = p.world.addObject('flag', 'flag', { x: -20, y: -6, h: 1 }, 0.25);
    expect(p.call('Red', 'point_at', { target: flag.id })).toEqual({ ok: true, message: 'You point at the flag.' });
    expect(p.obs('Blue')).toContain('EVENTS:\n- Red points at the flag.');
    expect(p.obs('Green')).not.toContain('EVENTS');
    expect(p.obs('Red')).not.toContain('EVENTS');
    expect(Math.abs(p.body('Red').facing - 0)).toBeLessThan(1);
  });

  it('names a place, an item kind with "the", an agent, or a spot by its direction', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    p.world.places.push({ name: 'meadow', aliases: [], center: { x: 0, y: 20 }, radius: 5, description: 'Grass.' });
    p.world.addItem('ball', { x: 3, y: 3, h: 1 });
    expect(p.call('Red', 'point_at', { target: 'meadow' }).message).toBe('You point at the meadow.');
    expect(p.call('Red', 'point_at', { target: 'ball' }).message).toBe('You point at the ball.');
    expect(p.call('Red', 'point_at', { target: '5,-5' }).message).toBe('You point at a spot to the north-east.');
    expect(p.call('Red', 'point_at', { target: 'Blue' }).message).toBe('You point at Blue.');
    expect(p.sightings.told('agent-2')).toBe(true);            // Ruling MB: pointed at, it is told, not only shown
    expect(p.obs('Blue')).toContain([
      'EVENTS:', '- Red points at the meadow.', '- Red points at the ball.', '- Red points at a spot to the north-east.', '- Red points at you.',
    ].join('\n'));
    p.call('Red', 'point_at', { target: 'meadow' });
    expect(p.sightings.told('agent-2')).toBe(false);           // pointing at a place is only seen
  });
});

describe('hide', () => {
  it('behind a tree: agents more than 4 m away lose sight of Red, nearer ones see it hiding, and a new lasting action ends it', () => {
    const p = makeParty(3);
    const tree = p.world.addObject('tree', 'oak tree', { x: 0, y: 0, h: 1 }, 0.25, { kind: 'oak' });
    p.place('Red', 1, 0);
    p.place('Blue', 11, 0);
    p.place('Green', 1, 3);
    expect(HIDE).toEqual({ seenWithin: 4, coverWithin: 2 });
    expect(p.call('Red', 'hide')).toMatchObject({ ok: true, message: `You hide behind ${tree.id}.` });
    p.decide('Red', [call('hide')]);
    p.tick(1);
    expect(p.body('Red').anim).toBe('crouch');
    expect(p.obs('Blue')).not.toContain('Red (agent)');
    expect(p.obs('Green')).toMatch(/^- Red \(agent\) 3 m north, hiding$/m);
    expect(p.obs('Red')).toContain(`\nBusy: hiding behind ${tree.id}. ${KEEP}\n`);
    expect(p.call('Blue', 'look_around').message).not.toContain('Red');
    expect(p.call('Blue', 'examine', { target: 'Red' })).toEqual({ ok: false, message: "You can't see Red from here." });   // Ruling GH
    expect(p.call('Green', 'look_around').message).toContain('- Red (hiding), 3 m north');
    // Quick actions keep it going; a lasting one ends it.
    expect(p.decide('Red', [call('look_at', { target: 'Blue' })])).toEqual(['look_at: You look at Blue.']);
    p.tick(1);
    expect(p.obs('Blue')).not.toContain('Red (agent)');
    expect(p.decide('Red', [call('go_to', { target: '5,0' })])).toEqual(['hide: You come out of hiding.']);
    p.tick(1);
    expect(p.obs('Blue')).toMatch(/^- Red \(agent\) \d+ m west, walking$/m);
  });

  it('refuses where there is nothing within 2 m to hide behind, and in the water', () => {
    const p = makeParty(1);
    p.world.addObject('tree', 'oak tree', { x: 3, y: 0, h: 1 }, 0.25, { kind: 'oak' });
    p.place('Red', 0, 0);
    expect(p.call('Red', 'hide')).toEqual({ ok: false, message: "There's nothing to hide behind here." });
    p.world.addObject('palm', 'palm tree', { x: 41, y: 0, h: 0 }, 0.125);
    p.place('Red', 40, 0);                                            // the sea round the flat island
    expect(p.call('Red', 'hide')).toEqual({ ok: false, message: "You can't hide in the water." });
  });

  it('nothing a hider does is seen from more than 4 m: a wave or a dice roll reaches only those near, and it stays hidden', () => {
    const p = makeParty(3);
    p.world.addObject('tree', 'oak tree', { x: 0, y: 0, h: 1 }, 0.25, { kind: 'oak' });
    p.place('Red', 1, 0);
    p.place('Blue', 11, 0);
    p.place('Green', 1, 3);
    p.decide('Red', [call('hide')]);
    p.tick(1);
    const lines = p.decide('Red', [call('gesture', { kind: 'wave', target: 'Blue' }), call('roll_dice')]);
    expect(lines[0]).toBe('gesture: You waved at Blue.');
    expect(lines[1]).toMatch(/^roll_dice: You rolled an? \d+ \(1 to 6\)\.$/);
    p.tick(1);
    expect(p.body('Red').anim).toBe('crouch');
    expect(p.obs('Blue')).not.toContain('Red');
    expect(p.obs('Green')).toMatch(/EVENTS:\n- Red waved at Blue\.\n- Red rolled an? \d+ \(1 to 6\)\./);
  });

  it('hides behind a bush, a palm, the big rock or a wall', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    for (const kind of ['bush', 'palm'] as const) {
      const o = p.world.addObject(kind, kind, { x: 1.5, y: 0, h: 1 }, 0.5);
      expect(p.call('Red', 'hide'), kind).toMatchObject({ ok: true, message: `You hide behind ${o.id}.` });
      p.world.removeObject(o.id);
    }
    const rock = p.world.addItem('big_rock', { x: 0, y: 1.8, h: 1 });
    expect(p.call('Red', 'hide')).toMatchObject({ ok: true, message: `You hide behind ${rock.id}.` });
    p.world.removeItem(rock.id);
    const g = p.world.grid;
    const [i, j] = g.cellOf(-1.6, 0, 0);
    for (const h of [1.1, 1.35, 1.6, 1.85]) p.world.setBlock(i, j, g.cellOf(-1.6, 0, h)[2], B.Planks, 'agent-2');
    expect(p.call('Red', 'hide')).toMatchObject({ ok: true, message: 'You hide behind the wall.' });
    p.decide('Red', [call('hide')]);
    p.tick(0.5);
    expect(p.q('Red').doing()).toBe('hiding behind the wall');
  });

  it('comes out when the cover is gone', () => {
    const p = makeParty(1);
    const tree = p.world.addObject('tree', 'oak tree', { x: 1, y: 0, h: 1 }, 0.25, { kind: 'oak' });
    p.place('Red', 0, 0);
    p.decide('Red', [call('hide')]);
    p.tick(1);
    p.world.removeObject(tree.id);
    expect(p.tick(0.2).Red).toEqual([`hide: You stop hiding: ${tree.id} is gone.`]);
    expect(p.body('Red').anim).toBe('idle');
  });

  it("fools no witness (Ruling DG): a hider is still seen doing harm from 10 m", () => {
    const p = makeParty(2);
    p.world.addObject('tree', 'oak tree', { x: 1, y: 0, h: 1 }, 0.25, { kind: 'oak' });
    p.place('Red', 0, 0);
    p.place('Blue', 10, 0);
    p.decide('Red', [call('hide')]);
    p.tick(1);
    expect(p.obs('Blue')).not.toContain('Red (agent)');
    expect(witnessesOf(p.world, p.body('Red'), null)).toEqual(['agent-2']);
  });
});

describe('a hider more than 4 m away cannot be named at all (Ruling GH, amended)', () => {
  const NO = { ok: false, message: "You can't see Blue from here." };

  /** Red at (-20, 0) holding a stone; Blue hiding behind a tree 10 m east of Red; Green not hiding, 40 m east of Red (out of sight). */
  function scene(): Party {
    const p = makeParty(3);
    p.world.addObject('tree', 'oak tree', { x: -9, y: 1, h: 1 }, 0.25, { kind: 'oak' });
    p.place('Red', -20, 0);
    p.place('Blue', -10, 0);
    p.place('Green', 20, 0);
    const stone = p.world.addItem('stone', { ...p.body('Red').pos });
    stone.heldBy = 'agent-1';
    stone.owner = 'agent-1';
    p.body('Red').inventory.push(stone.id);
    p.decide('Blue', [call('hide')]);
    p.tick(1);
    expect(p.obs('Red')).not.toMatch(/Blue|Green/);
    return p;
  }
  /** go_to, tag, whisper, give and attack, each aimed at `who`. */
  const aimedAt = (who: string): [string, Record<string, unknown>][] => [
    ['go_to', { target: who }], ['tag', { agent: who }], ['whisper', { agent: who, text: 'psst' }], ['give', { item: 'stone', to: who }],
    ['attack', { target: who }],
  ];

  it('go_to, tag, whisper, give and attack against a hider 10 m away are refused; at 3 m they work; one not hiding 40 m away is found as ever', () => {
    const p = scene();
    for (const [tool, args] of aimedAt('Blue')) expect(p.call('Red', tool, args), tool).toEqual(NO);
    for (const [tool, args] of aimedAt('Green')) {
      const r = p.call('Red', tool, args);
      expect([r.ok, r.activity?.kind], tool).toEqual([true, 'walk']);                 // as before: it walks up to Green
    }
    p.place('Red', -13, 0);                                             // 3 m from the hider: it is seen
    for (const [tool, args] of aimedAt('Blue')) {
      const r = p.call('Red', tool, args);
      expect([r.ok, r.activity?.kind], tool).toEqual([true, 'walk']);
    }
    expect(p.decide('Red', [call('tag', { agent: 'Blue' })])).toEqual([]);
    expect(p.tick(4).Red).toEqual(['tag: You tagged Blue. Blue is it!']);
  });

  it('every other tool that names an agent refuses a hider the same way, from one lookup', () => {
    const p = scene();
    const calls: [string, Record<string, unknown>][] = [
      ['look_at', { target: 'Blue' }], ['point_at', { target: 'Blue' }], ['follow', { agent: 'Blue' }], ['examine', { target: 'Blue' }],
      ['gesture', { kind: 'wave', target: 'Blue' }], ['gesture', { kind: 'hug', target: 'Blue' }], ['pay', { agent: 'Blue', coins: 1 }],
      ['offer_trade', { agent: 'Blue', give: '1 coin', want: '1 coin' }], ['throw', { item: 'stone', target: 'Blue' }],
      ['take', { item: 'stone', from: 'Blue' }],
    ];
    for (const [tool, args] of calls) expect(p.call('Red', tool, args), tool).toEqual(NO);
    expect(p.obs('Blue')).not.toContain('EVENTS');                       // nothing reached the hider either
    expect(p.body('Red').coins).toBe(20);
  });

  it('naming a hider in the abstract still works (Ruling GI): report_crime, a calendar invite and release; an arrest, in person, is refused', () => {
    const cfg: WorldConfig = { ...fullWorld(1), law: { enforcement: 'police', officer: 'agent-3', illegal: { ...ALL_ILLEGAL } } };
    const world = new World(cfg, generateWorld(cfg), 3600);
    const p = makeParty(3, world);
    const police = new Police('agent-3', p.sightings);
    const plans = new Plans();
    for (const n of ['Red', 'Blue', 'Green'] as const) Object.assign(p.ctx(n).sys, { police, plans });
    const desk = [...world.objects.values()].find((o) => o.kind === 'police_desk')!;
    const red = p.place('Red', desk.pos.x, desk.pos.y);                // at the desk: a report is filed at once
    p.place('Blue', red.pos.x + 10, red.pos.y);
    p.place('Green', red.pos.x + 20, red.pos.y);
    p.body('Blue').anim = 'crouch';                                     // Blue hides, 10 m from Red and from Green
    expect(p.call('Red', 'go_to', { target: 'Blue' })).toEqual(NO);     // in person: refused (Ruling GH)
    expect(p.call('Red', 'report_crime', { suspect: 'Blue', what: 'took my shell' })).toEqual({ ok: true, message: 'You reported Blue to the police.' });
    expect(p.call('Red', 'create_event', { title: 'Picnic', place: 'pond', time: '18:30' }).ok).toBe(true);
    expect(p.call('Red', 'invite', { event: 'Picnic', agent: 'Blue' })).toEqual({ ok: true, message: "You invited Blue to 'Picnic'." });
    expect(p.call('Green', 'release', { agent: 'Blue' }).message).not.toBe(NO.message);
    expect(p.call('Green', 'arrest', { agent: 'Blue' })).toEqual(NO);
  });

  it('Green, not hiding but out of sight 40 m away, is named as before: look_at turns to it and says Green is out of sight (Ruling HX); follow and examine answer as they always did', () => {
    const p = scene();
    expect(p.call('Red', 'look_at', { target: 'Green' })).toEqual({ ok: true, message: 'You turn toward Green, but Green is out of sight.' });
    expect(p.call('Red', 'follow', { agent: 'Green' })).toEqual({ ok: false, message: "You can't see Green from here." });
    expect(p.call('Red', 'examine', { target: 'Green' })).toEqual({ ok: false, message: "That's too far away to see clearly." });
  });
});

describe('follow', () => {
  it('keeps up with Blue, who walks 20 m; Blue is told once; when Blue dies Red has lost sight of it', () => {
    const p = makeParty(2);
    const red = p.place('Red', -10, 0);
    const blue = p.place('Blue', -7, 0);
    p.decide('Red', [call('follow', { agent: 'Blue' })]);
    p.decide('Blue', [call('go_to', { target: '13,0' })]);
    p.tick(30);
    expect(blue.pos.x).toBeGreaterThan(12.5);
    expect(dist2(red.pos, blue.pos)).toBeLessThanOrEqual(3);
    expect(p.obs('Blue').match(/Red is following you\./g)).toHaveLength(1);
    expect(p.obs('Red')).toMatch(new RegExp(`\\nBusy: following Blue, about \\d+ s left\\. ${KEEP}\\n`));
    p.kill('Blue');
    expect(p.tick(1).Red).toEqual(['follow: You lost sight of Blue.']);
    expect(actionsOf(p, 'follow').at(-1)).toMatchObject({ ok: false, message: 'You lost sight of Blue.' });
  });

  it("starts with Blue told, ends when its time is up, and a new lasting action stops it", () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    expect(p.call('Red', 'follow', { agent: 'Blue', seconds: 10 })).toMatchObject({ ok: true, message: 'You start following Blue.' });
    expect(p.obs('Blue')).toContain('EVENTS:\n- Red is following you.');
    p.decide('Red', [call('follow', { agent: 'Blue', seconds: 10 })]);
    expect(p.tick(9.5).Red).toEqual([]);
    expect(p.tick(1).Red).toEqual(['follow: You stopped following Blue.']);
    expect(actionsOf(p, 'follow').at(-1)).toMatchObject({ ok: true });
    p.decide('Red', [call('follow', { agent: 'Blue' })]);
    p.tick(1);
    expect(p.decide('Red', [call('go_to', { target: '0,5' })])).toEqual(['follow: You stopped following Blue.']);
  });

  it('loses sight of someone who gets out of sight', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    p.decide('Red', [call('follow', { agent: 'Blue' })]);
    p.tick(1);
    p.place('Blue', 25, 0);
    expect(p.tick(0.2).Red).toEqual(['follow: You lost sight of Blue.']);
  });

  it("refuses to follow yourself, someone unknown, or someone out of sight", () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 20, 0);
    expect(p.call('Red', 'follow', { agent: 'Red' })).toEqual({ ok: false, message: "You can't follow yourself." });
    expect(p.call('Red', 'follow', { agent: 'Zed' })).toEqual({ ok: false, message: "There's nobody called Zed here." });
    expect(p.call('Red', 'follow', { agent: 'Blue' })).toEqual({ ok: false, message: "You can't see Blue from here." });
  });
});
