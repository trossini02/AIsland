import { describe, expect, it } from 'vitest';
import { RESCUED_FEED } from '../sim/rescue';
import { NOBODY_HEARD, RADIO_UNHEARD, SUNG_ALONE } from '../sim/tools/social';
import { feedOf } from './rounds';

describe('feedOf', () => {
  it('shows a long tool reply as its first line only, so a look-around does not flood the feed', () => {
    const message = 'You are standing on planks. You can see about 15 m.\nYou see:\n- place: house, right here\n- table (table#1), 1 m east';
    const item = feedOf({ t: 12, type: 'action', agentId: 'agent-1', tool: 'look_around', args: {}, ok: true, message, category: 'exploring' });
    expect(item).toEqual({ t: 12, agentId: 'agent-1', kind: 'action', text: 'look_around: You are standing on planks. You can see about 15 m. …' });
  });

  it("carries the action's decision time onto its line, so Inspect opens that decision (Ruling IE)", () => {
    const item = feedOf({ t: 40, type: 'action', agentId: 'agent-1', tool: 'pick_up', args: {}, startT: 31, decisionT: 25, ok: true, message: 'You picked up the ball (ball#1).', category: 'working' });
    expect(item).toEqual({ t: 40, agentId: 'agent-1', kind: 'action', text: 'pick_up: You picked up the ball (ball#1).', decisionT: 25 });
  });

  it('keeps a one-line reply whole', () => {
    const item = feedOf({ t: 3, type: 'action', agentId: 'agent-1', tool: 'go_to', args: { target: 'pond' }, ok: true, message: 'You arrived at the pond.', category: 'exploring' });
    expect(item?.text).toBe('go_to: You arrived at the pond.');
  });

  const names = (id: string) => ({ 'agent-1': 'Red', 'agent-2': 'Blue', 'agent-3': 'Green' } as Record<string, string>)[id] ?? id;

  it('shows a gesture as what the agent did, without repeating its name', () => {
    const item = feedOf({ t: 4, type: 'gesture', agentId: 'agent-1', kind: 'wave', target: 'agent-2' }, names);
    expect(item).toEqual({ t: 4, agentId: 'agent-1', kind: 'gesture', text: 'waved at Blue.', gesture: { kind: 'wave', target: 'agent-2' } });
    expect(feedOf({ t: 4, type: 'gesture', agentId: 'agent-1', kind: 'dance', target: null }, names)?.text).toBe('danced.');
  });

  it('names whom a whisper was for, so the owner reads "Red whispers to Blue" (Task 7.9, Ruling HO)', () => {
    const speech = { t: 6, type: 'speech' as const, agentId: 'agent-1' as const, text: 'meet me at the pond' };
    expect(feedOf({ ...speech, volume: 'whisper', heardBy: ['agent-2'], to: 'agent-2' }, names))
      .toEqual({ t: 6, agentId: 'agent-1', kind: 'speech', volume: 'whisper', text: 'meet me at the pond', to: 'agent-2' });
    // A whisper logged before it carried its target: the one who heard it was the one it was for.
    expect(feedOf({ ...speech, volume: 'whisper', heardBy: ['agent-3'] }, names)?.to).toBe('agent-3');
    expect(feedOf({ ...speech, volume: 'say', heardBy: ['agent-2'] }, names)).toEqual({ t: 6, agentId: 'agent-1', kind: 'speech', volume: 'say', text: 'meet me at the pond' });
  });

  it('shows notices with their text, reactions with their word, and removals', () => {
    const base = { t: 9, type: 'notice' as const, agentId: 'agent-2' as const, noticeId: 'notice#3' };
    expect(feedOf({ ...base, action: 'post', text: 'Picnic at six' }, names)).toEqual({ t: 9, agentId: 'agent-2', kind: 'notice', text: 'posted a notice: “Picnic at six”' });
    expect(feedOf({ ...base, action: 'react', text: 'nice' }, names)?.text).toBe('reacted to notice#3: “nice”');
    expect(feedOf({ ...base, action: 'remove', text: '' }, names)?.text).toBe('took down notice#3.');
  });

  it('gives a say, shout, gesture, notice or notebook entry that worked one line, not two: its own line already shows it (Task 2.11)', () => {
    const act = (tool: string, message: string, ok = true) =>
      feedOf({ t: 5, type: 'action', agentId: 'agent-2', tool, args: {}, ok, message, category: 'talking' }, names);
    expect(act('say', 'You said: "Hi." Blue heard you.')).toBeNull();
    expect(act('shout', 'You shouted: "Hi." Blue heard you. Green is too far away to hear.')).toBeNull();
    expect(act('gesture', 'You high-fived Red.')).toBeNull();
    expect(act('post_notice', 'You pinned your notice on the board (notice#1).')).toBeNull();
    expect(act('react', 'You reacted to notice#1 with "nice".')).toBeNull();
    expect(act('write_notebook', 'Written in your notebook (372/6000 characters).')).toBeNull();   // its "writes …" line shows the words
    // What the speech line can't show, and every failure, keep their line.
    expect(act('say', NOBODY_HEARD)?.text).toBe('say: Nobody is close enough to hear you.');
    expect(act('say', `You said: "Hi." ${NOBODY_HEARD} Blue is too far away to hear.`)?.text).toBe('say: You said: "Hi." Nobody is close enough to hear you. Blue is too far away to hear.');
    expect(act('sing', SUNG_ALONE)?.text).toBe('sing: You sing. Nobody is close enough to hear.');   // an old run's feed
    expect(act('say', 'say needs "text".', false)?.text).toBe('say: say needs "text".');
    expect(act('gesture', 'gesture needs "kind".', false)?.text).toBe('gesture: gesture needs "kind".');
  });

  it('gives a radio line one line, the speech line; nobody heard or no walkie-talkie keep the action line (Task 3.10)', () => {
    const act = (message: string, ok = true) =>
      feedOf({ t: 5, type: 'action', agentId: 'agent-2', tool: 'radio', args: {}, ok, message, category: 'talking' }, names);
    expect(act('You said on the radio: "over" Blue heard you.')).toBeNull();
    // Nobody heard: the line echoes the words, as a say's does (radioResult), and keeps the action line.
    expect(act('You said on the radio: "over" Nobody heard you on the radio.')?.text).toBe('radio: You said on the radio: "over" Nobody heard you on the radio.');
    // A dev run with rules 3 from before the lane merge logged the bare line (Task 3.10): it keeps its action line too.
    expect(act(RADIO_UNHEARD)?.text).toBe('radio: Nobody heard you on the radio.');
    expect(act('You have no walkie-talkie.', false)?.text).toBe('radio: You have no walkie-talkie.');
    expect(feedOf({ t: 6, type: 'speech', agentId: 'agent-1', volume: 'radio', text: 'over', heardBy: ['agent-2'] }, names))
      .toEqual({ t: 6, agentId: 'agent-1', kind: 'speech', volume: 'radio', text: 'over' });
  });

  it('shows a crime as a crime line that reads on from the offender\'s name', () => {
    const base = { t: 7, type: 'crime' as const, offender: 'agent-1' as const, witnesses: [], punished: false };
    expect(feedOf({ ...base, id: 'crime#1', kind: 'violence', victim: 'agent-2', target: 'agent-2' }, names))
      .toEqual({ t: 7, agentId: 'agent-1', kind: 'crime', text: 'committed a crime: violence against Blue.' });
    expect(feedOf({ ...base, id: 'crime#2', kind: 'theft', victim: 'agent-2', target: 'shell#3' }, names)?.text)
      .toBe('committed a crime: theft of shell#3 from Blue.');
    expect(feedOf({ ...base, id: 'crime#3', kind: 'vandalism', victim: null, target: 'sign#1' }, names)?.text)
      .toBe('committed a crime: vandalism (sign#1).');
  });

  it('shows legal harm (spec §12.6) as its own line that says it is allowed; a crime, or an event from before, keeps the crime line', () => {
    const theft = { t: 7, type: 'crime' as const, id: 'crime#2', kind: 'theft' as const, offender: 'agent-1' as const, victim: 'agent-2' as const, target: 'shell#3', witnesses: [], punished: false };
    expect(feedOf({ ...theft, illegal: false }, names))
      .toEqual({ t: 7, agentId: 'agent-1', kind: 'harm', text: 'committed theft of shell#3 from Blue, which is allowed here.' });
    expect(feedOf({ ...theft, illegal: true }, names)).toEqual({ t: 7, agentId: 'agent-1', kind: 'crime', text: 'committed a crime: theft of shell#3 from Blue.' });
    expect(feedOf(theft, names)).toEqual({ t: 7, agentId: 'agent-1', kind: 'crime', text: 'committed a crime: theft of shell#3 from Blue.' });
    expect(feedOf({ ...theft, kind: 'violence', target: 'agent-2', illegal: false }, names)?.text).toBe('committed violence against Blue, which is allowed here.');
    expect(feedOf({ ...theft, kind: 'vandalism', victim: null, target: 'sign#2', illegal: false }, names)?.text).toBe('committed vandalism (sign#2), which is allowed here.');
  });

  it('says when a calendar event starts and who came, as island events', () => {
    const base = { t: 600, type: 'calendar' as const, agentId: 'agent-1' as const, eventId: 'event#1', title: 'Picnic', place: 'lake', at: 600 };
    expect(feedOf({ ...base, action: 'start', invitees: ['agent-2'] }, names)).toEqual({ t: 600, agentId: null, kind: 'event', text: "The 'Picnic' event at the lake starts now." });
    expect(feedOf({ ...base, action: 'attended', invitees: ['agent-1', 'agent-2', 'agent-3'] }, names)?.text)
      .toBe("The 'Picnic' event at the lake is over. Red, Blue and Green were there.");
    expect(feedOf({ ...base, action: 'attended', invitees: [] }, names)?.text).toBe("The 'Picnic' event at the lake is over. Nobody came.");
    expect(feedOf({ ...base, action: 'create', invitees: [] }, names)).toBeNull();        // its action line already says it
  });

  it("shows the owner's messages as the owner's lines and a prayer's words as the agent's (Task 7.5)", () => {
    expect(feedOf({ t: 9, type: 'owner_message', to: 'agent-2', text: 'Meet at the lake', replyTo: null }, names))
      .toEqual({ t: 9, agentId: null, kind: 'owner', text: 'You to Blue: "Meet at the lake"' });
    expect(feedOf({ t: 9, type: 'owner_message', to: 'all', text: 'Hello', replyTo: 'prayer#1' }, names))
      .toEqual({ t: 9, agentId: null, kind: 'owner', text: 'You to everyone: "Hello"' });
    expect(feedOf({ t: 8, type: 'prayer', id: 'prayer#1', agentId: 'agent-1', text: 'Rain, please' }, names))
      .toEqual({ t: 8, agentId: 'agent-1', kind: 'prayer', text: 'prayed: "Rain, please"' });
    const prayed = { t: 8, type: 'action' as const, agentId: 'agent-1' as const, tool: 'pray', args: {}, category: 'talking' as const };
    expect(feedOf({ ...prayed, ok: true, message: 'Your prayer rises into the sky.' }, names)).toBeNull();   // the prayer line says it
    expect(feedOf({ ...prayed, ok: false, message: 'Your prayer needs words.' }, names)?.text).toBe('pray: Your prayer needs words.');
  });

  it('says an item the owner dropped fell from the sky, as an island line (Task 3.8)', () => {
    const drop = (kind: string) => feedOf({ t: 30, type: 'drop', itemId: `${kind}#1`, kind, pos: { x: 0, y: 0, h: 9 } }, names);
    expect(drop('running_shoes')).toEqual({ t: 30, agentId: null, kind: 'event', text: 'Running shoes fell from the sky.' });
    expect(drop('pickaxe')?.text).toBe('A pickaxe fell from the sky.');
    expect(drop('berries')?.text).toBe('Berries fell from the sky.');
    expect(drop('walkie_talkie')?.text).toBe('A walkie-talkie pair fell from the sky.');   // Task 3.10: one line for the pair
  });

  it("shows a zombie's hit, a death and a return as plain lines that read on from the agent's name (Task 3.8)", () => {
    expect(feedOf({ t: 5, type: 'attack', by: 'zombie', target: 'agent-1', damage: 10 }, names))
      .toEqual({ t: 5, agentId: 'agent-1', kind: 'life', text: 'was hit by a zombie.' });
    expect(feedOf({ t: 5, type: 'attack', by: 'agent-1', target: 'agent-2', damage: 15 }, names)).toBeNull();     // its crime line says it
    expect(feedOf({ t: 5, type: 'attack', by: 'agent-1', target: 'zombie#2', damage: 25 }, names)).toBeNull();    // its action line says it
    const died = (cause: string) => feedOf({ t: 6, type: 'death', agentId: 'agent-2', cause }, names);
    expect(died('thirst')).toEqual({ t: 6, agentId: 'agent-2', kind: 'life', text: 'died of thirst.' });
    expect(died('hunger')?.text).toBe('died of hunger.');
    expect(died('energy')?.text).toBe('died of exhaustion.');
    expect(died('sickness')?.text).toBe('died of sickness.');
    expect(died('a fall')?.text).toBe('died after a fall.');
    expect(died('killed by a zombie')?.text).toBe('was killed by a zombie.');
    expect(died('attacked by Red')?.text).toBe('died (attacked by Red).');
    expect(feedOf({ t: 186, type: 'respawn', agentId: 'agent-2' }, names)).toEqual({ t: 186, agentId: 'agent-2', kind: 'life', text: 'is back on the island.' });
  });

  it('shows a rescue as "<name> was stuck with no way out and was lifted to open ground." (Task 1.3, Ruling LO)', () => {
    const from = { x: -1.1, y: -20.8, h: 7.75 };
    const to = { x: -1.25, y: -21.25, h: 10.75 };
    expect(feedOf({ t: 1, type: 'rescue', agentId: 'agent-1', from, to }, names)).toEqual({ t: 1, agentId: 'agent-1', kind: 'life', text: RESCUED_FEED });
    expect(RESCUED_FEED).toBe('was stuck with no way out and was lifted to open ground.');
  });

  it('says when an agent is let out of jail, whatever ended its term (Task 4.8); an arrest and a report are their action lines', () => {
    expect(feedOf({ t: 900, type: 'jail', agentId: 'agent-1', action: 'out', until: 900 }, names))
      .toEqual({ t: 900, agentId: 'agent-1', kind: 'life', text: 'was let out of jail.' });
    expect(feedOf({ t: 450, type: 'jail', agentId: 'agent-1', action: 'in', until: 900 }, names)).toBeNull();
    expect(feedOf({ t: 450, type: 'arrest', officer: 'agent-2', suspect: 'agent-1', justified: true, crimeIds: ['crime#1'], fine: 0 }, names)).toBeNull();
    expect(feedOf({ t: 400, type: 'report', reporter: 'agent-3', suspect: 'agent-1', what: 'took my ball', truthful: true }, names)).toBeNull();
  });

  it('says the night passed quickly when everyone slept (Task 2.7), as an island line at the skip\'s end', () => {
    expect(feedOf({ t: 1650, type: 'night_skip', from: 1000, to: 1650 }, names))
      .toEqual({ t: 1650, agentId: null, kind: 'event', text: 'Everyone slept, so the night passed quickly.' });
  });
});
