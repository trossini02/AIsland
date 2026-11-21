import { describe, expect, it } from 'vitest';
import { MAX_HIGHLIGHTS, MOMENTS, RARITY, TALK_BONUS, cleanEvents, keptIndices, parseArrival, pickHighlights, selectHighlights } from './highlights';
import { nearPlaceIn } from './interview';
import { action, decision, notebook, testConfig } from './testEvents';
import type { RunEvent } from '../shared/events';
import type { Highlight } from '../shared/report';

/**
 * This process's own CPU time, in ms (H1: load flakes, as in big.test.ts). The speed check times the work by it, not by the
 * wall clock, which other programs (a second test run, a build) stretch.
 */
const cpuMs = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

const A = 'agent-1' as const;
// The exact wording move.ts produces.
const arrived = (t: number, place = 'the pond') => action(t, A, 'go_to', { message: `You arrived at ${place}.` });

describe('keptIndices (Ruling Z, the one home of the resume rule)', () => {
  it('keeps, in the order written, what a resume did not rewind away; cleanEvents is the same events sorted by time', () => {
    const r = (t: number): RunEvent => ({ t, type: 'resumed' });
    const log = [decision(0, A), decision(30, A), decision(60, A, { thought: 'lost' }), r(45), decision(30, A, { thought: 'asked again' }), decision(60, A)];
    // The decision at 30 asked again replaces the one logged before the resume (final review M0).
    expect(keptIndices(log)).toEqual([0, 3, 4, 5]);
    expect(cleanEvents(log)).toEqual([log[0], log[4], log[3], log[5]]);
  });

  it('keeps one decision per agent and time: a round asked again after a resume replaces the copy logged before it (final review M0)', () => {
    const B = 'agent-2' as const;
    const r = (t: number): RunEvent => ({ t, type: 'resumed' });
    // The snapshot at 300 was saved just before the round at 300 began, so that round's answers (logged at 300) survive
    // the rewind and are asked again.
    const log = [
      decision(270, A), decision(300, A, { thought: 'first ask' }), decision(300, B, { thought: 'first ask' }), decision(330, A),
      r(300), decision(300, A, { thought: 'asked again' }), decision(300, B, { thought: 'asked again' }),
    ];
    expect(keptIndices(log)).toEqual([0, 4, 5, 6]);
    expect(cleanEvents(log).filter((e) => e.type === 'decision').map((e) => (e.type === 'decision' ? `${e.t} ${e.agentId} ${e.decision?.thought}` : ''))).toEqual([
      '270 agent-1 hm', '300 agent-1 asked again', '300 agent-2 asked again',
    ]);
  });

  it('reads a long run’s log at once: 48 h of five agents is about 86,000 decisions among 300,000 events', () => {
    const agents = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'] as const;
    const log: RunEvent[] = [];
    for (let round = 0; round < 17_280; round++) {
      const t = round * 10;
      for (const id of agents) log.push(decision(t, id), action(t + 5, id, 'look_around'), action(t + 6, id, 'go_to'));
      if (round === 9_000) log.push({ t, type: 'resumed' }, ...agents.map((id) => decision(t, id, { thought: 'asked again' })));
    }
    const started = cpuMs();
    const kept = keptIndices(log);
    expect(cpuMs() - started).toBeLessThan(2_000);
    expect(kept).toHaveLength(log.length - 15);         // the 10 abandoned actions at 90,005-90,006, and the 5 first asks at 90,000
    expect(kept.filter((i) => log[i].type === 'decision')).toHaveLength(17_280 * 5);
  }, 10_000);

  it('keeps every decision when nothing was asked twice', () => {
    expect(keptIndices([decision(0, A), decision(10, A), decision(10, 'agent-2')])).toEqual([0, 1, 2]);
  });
});

describe('pickHighlights', () => {
  it('cuts 40 candidates to 30, sorted by t, always keeping the death', () => {
    const ev: RunEvent[] = [];
    for (let i = 0; i < 39; i++) ev.push({ t: 100 + i, type: 'drop', itemId: `i${i}`, kind: 'apple', pos: { x: 0, y: 0, h: 0 } });
    ev.push({ t: 5, type: 'death', agentId: A, cause: 'fell' });
    const hs = pickHighlights(ev, testConfig());
    expect(hs).toHaveLength(MAX_HIGHLIGHTS);
    expect(hs.some((h) => h.kind === 'death')).toBe(true);
    expect(hs.map((h) => h.t)).toEqual([...hs.map((h) => h.t)].sort((a, b) => a - b));
  });

  it('only the first arrival at a place is a highlight', () => {
    const hs = pickHighlights([arrived(10), arrived(50), arrived(90, 'the beach')], testConfig());
    const firsts = hs.filter((h) => h.kind === 'first' && h.title.includes('arrival'));
    expect(firsts.map((h) => h.t)).toEqual([10, 90]);
    expect(firsts[0].title).toContain('pond');
  });

  it('reads arrivals from outcome events and ignores items, objects, agents and the spot', () => {
    const ev: RunEvent[] = [
      { t: 5, type: 'outcome', agentId: A, text: 'You arrived at the pond.' },
      action(6, A, 'go_to', { message: 'You arrived at the apple (item#3).' }),
      action(7, A, 'go_to', { message: 'You arrived at the spot.' }),
      action(8, A, 'go_to', { message: 'You arrived at Blue.' }),
      action(9, A, 'go_to', { message: 'You arrived at the pond. (you swam 3 m)' }),
    ];
    const arrivals = pickHighlights(ev, testConfig()).filter((h) => h.title.includes('arrival'));
    expect(arrivals).toHaveLength(1);
    expect(arrivals[0].title).toBe('First arrival at the pond');
  });

  it('flags first tool use once per tool, capped at 8 per agent', () => {
    const ev = Array.from({ length: 12 }, (_, i) => action(i, A, `tool_${i}`));
    expect(pickHighlights(ev, testConfig()).filter((h) => h.kind === 'first')).toHaveLength(8);
    const rep = [action(1, A, 'look'), action(2, A, 'look')];
    expect(pickHighlights(rep, testConfig()).filter((h) => h.kind === 'first')).toHaveLength(1);
  });

  it('picks notebook entries by strong mood or length, using the latest decision with t <= entry', () => {
    const ev: RunEvent[] = [
      decision(10, A, { mood: { word: 'awe', pleasant: 1, strength: 5 } }),
      notebook(12, A, 'append', 'short'),
      decision(40, A, { mood: { word: 'meh', pleasant: 0, strength: 1 } }),
      notebook(42, A, 'append', 'short again'),
      notebook(50, A, 'append', 'x'.repeat(280)),
    ];
    const hs = pickHighlights(ev, testConfig()).filter((h) => h.kind === 'notebook');
    expect(hs.map((h) => h.t)).toEqual([12, 50]);
  });

  it('picks a notebook entry via a decision written after it (Ruling Y) but not when mood is off', () => {
    const ev = [notebook(12, A, 'append', 'late'), decision(10, A, { mood: { word: 'awe', pleasant: 0, strength: 5 } })];
    expect(pickHighlights(ev, testConfig()).filter((h) => h.kind === 'notebook')).toHaveLength(1);
    expect(pickHighlights(ev, testConfig(false)).filter((h) => h.kind === 'notebook')).toHaveLength(0);
  });

  it('includes records, drops and world events', () => {
    const ev: RunEvent[] = [
      { t: 1, type: 'record', agentId: A, what: 'longest swim', value: 12, unit: 'm' },
      { t: 2, type: 'world_event', kind: 'storm', text: 'A storm rolls in.' },
      { t: 3, type: 'drop', itemId: 'i', kind: 'apple', pos: { x: 0, y: 0, h: 0 } },
    ];
    expect(pickHighlights(ev, testConfig()).map((h) => h.kind)).toEqual(['record', 'event', 'drop']);
  });

  it('names items and world events in words, as "You and the island" does, never by their ids (Bug check 2026-11-14 R3)', () => {
    const B = 'agent-2' as const;
    const ev: RunEvent[] = [
      { t: 1, type: 'drop', itemId: 'running_shoes#1', kind: 'running_shoes', pos: { x: 0, y: 0, h: 0 } },
      { t: 2, type: 'drop', itemId: 'fishing_rod#2', kind: 'fishing_rod', pos: { x: 0, y: 0, h: 0 } },
      { t: 2.5, type: 'drop', itemId: 'walkie_talkie#1', kind: 'walkie_talkie', pos: { x: 0, y: 0, h: 0 } },
      { t: 3, type: 'world_event', kind: 'fish_run', text: 'A run of fish is passing the pier. Fishing near it is easier.' },
      { t: 4, type: 'world_event', kind: 'zombies', text: 'Night falls. Zombies are coming out of the sea.' },
      { t: 5, type: 'give', from: A, to: B, itemKind: 'mystery_box' } as RunEvent,
    ];
    const hs = pickHighlights(ev, testConfig()).sort((x, y) => x.t - y.t).map((h) => [h.title, h.detail]);
    expect(hs).toEqual([
      ['You dropped running shoes', 'Running shoes appeared on the island.'],
      ['You dropped a fishing rod', 'A fishing rod appeared on the island.'],
      ['You dropped a walkie-talkie pair', 'A walkie-talkie pair appeared on the island.'],
      ['A run of fish is passing the pier. Fishing near it is easier.', 'Fish run at the pier'],
      ['Night falls. Zombies are coming out of the sea.', 'Zombies at night'],
      ['Red gave Blue a mystery box', 'mystery box'],
    ]);
  });

  it('makes one line of a give act of several things, not one per thing (Ruling NS)', () => {
    const B = 'agent-2' as const;
    const C = 'agent-3' as const;
    const give = (t: number, to: typeof B | typeof C, itemKind: string): RunEvent => ({ t, type: 'give', from: A, to, itemKind });
    const ev: RunEvent[] = [
      ...Array.from({ length: 5 }, () => give(10, B, 'plank')),          // one act: five planks
      give(10, C, 'plank'),                                               // the same moment, to someone else: an act of its own
      give(20, B, 'plank'), give(20, B, 'stick'), give(20, B, 'stick'),   // one decision giving two kinds: one line each
      give(30, B, 'cooked_fish'), give(30, B, 'cooked_fish'),
    ];
    const cfg = { ...testConfig(), agents: [...testConfig().agents, { ...testConfig().agents[0], id: C, name: 'Green' }] };
    const hs = pickHighlights(ev, cfg).filter((h) => h.kind === 'cooperation').map((h) => [h.t, h.title, h.detail]);
    expect(hs).toEqual([
      [10, 'Red gave Blue 5 planks', 'plank'],
      [10, 'Red gave Green a plank', 'plank'],
      [20, 'Red gave Blue a plank', 'plank'],
      [20, 'Red gave Blue 2 sticks', 'stick'],
      [30, 'Red gave Blue 2 cooked fish', 'cooked fish'],
    ]);
  });

  it("makes each agent's first purchase a first highlight, once, in place of its first use of buy (Task 5.4)", () => {
    const B = 'agent-2' as const;
    const buy = (t: number, who: typeof A | typeof B, kind: string, coins: number): RunEvent[] => [
      action(t, who, 'buy', { message: `You bought ${kind} for ${coins} coins.`, category: 'working' }),
      { t, type: 'trade', agentId: who, side: 'buy', itemKind: kind, coins },
    ];
    const ev: RunEvent[] = [
      { t: 1, type: 'trade', agentId: A, side: 'sell', itemKind: 'shell', coins: 2 },
      ...buy(5, A, 'seed', 2), ...buy(9, A, 'running_shoes', 15), ...buy(12, B, 'fishing_rod', 8),
    ];
    const firsts = pickHighlights(ev, testConfig()).filter((h) => h.kind === 'first');
    expect(firsts.map((h) => [h.t, h.agentIds, h.title, h.detail])).toEqual([
      [5, [A], "Red's first purchase", 'Red bought a seed at the market for 2 coins.'],
      [12, [B], "Blue's first purchase", 'Blue bought a fishing rod at the market for 8 coins.'],
    ]);
  });

  it("makes each agent's first build a first highlight, once, in place of its first use of build; a tallest build is a record (Task 6.3)", () => {
    const B = 'agent-2' as const;
    const ev: RunEvent[] = [
      action(4, B, 'build', { ok: false, message: 'You have no plank.', category: 'building' }),
      action(5, A, 'build', { message: 'You placed a planks block at (1.13, 0.13), 1 m up.', category: 'building' }),
      action(9, A, 'build', { message: 'You placed a planks block at (1.13, 0.13), 1.25 m up.', category: 'building' }),
      { t: 9, type: 'record', agentId: A, what: 'tallest build', value: 0.5, unit: 'm' },
      action(12, B, 'build', { message: 'You placed a sand block at (-2.88, 4.63), 0.5 m up.', category: 'building' }),
    ];
    const hs = pickHighlights(ev, testConfig());
    expect(hs.filter((h) => h.kind === 'first').map((h) => [h.t, h.agentIds, h.title, h.detail])).toEqual([
      [5, [A], "Red's first build", 'Red placed a planks block at (1.13, 0.13), 1 m up.'],
      [12, [B], "Blue's first build", 'Blue placed a sand block at (-2.88, 4.63), 0.5 m up.'],
    ]);
    expect(hs.filter((h) => h.kind === 'record').map((h) => [h.t, h.title, h.detail])).toEqual([[9, 'Red set a record: tallest build', '0.5 m']]);
  });

  it('counts a place_block that built a block as a build, and a toy block set down as plain place_block use (Task 1.7)', () => {
    const B = 'agent-2' as const;
    const ev: RunEvent[] = [
      action(5, A, 'place_block', { message: 'You placed a stone brick block at (1.13, 0.13), 1 m up.', category: 'building' }),
      action(9, A, 'build', { message: 'You placed a planks block at (1.13, 0.13), 1.25 m up.', category: 'building' }),
      action(12, B, 'place_block', { message: 'You placed the block (block#1) at 3.00,4.00.', category: 'building' }),
    ];
    const firsts = pickHighlights(ev, testConfig()).filter((h) => h.kind === 'first').map((h) => [h.t, h.title]);
    expect(firsts).toEqual([[5, "Red's first build"], [12, 'First use of place_block']]);
  });

  it('keeps one record highlight per kind per agent per island hour, the best of that hour (Ruling FS)', () => {
    const B = 'agent-2' as const;
    const rec = (t: number, agentId: typeof A | typeof B, what: string, value: number): RunEvent => ({ t, type: 'record', agentId, what, value, unit: 'm' });
    // A 60-minute day: an island hour is 150 s of the run. A 7-step tower in the first island hour, then a new best in the next.
    const ev: RunEvent[] = [
      ...[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((v, i) => rec(100 + i * 6, A, 'tallest build', v)),
      rec(120, A, 'longest swim', 12),
      rec(130, B, 'tallest build', 0.5),
      rec(160, A, 'tallest build', 2.25),
    ];
    const records = pickHighlights(ev, testConfig()).filter((h) => h.kind === 'record').map((h) => [h.t, h.agentIds, h.title, h.detail]);
    expect(records).toEqual([
      [120, [A], 'Red set a record: longest swim', '12 m'],
      [130, [B], 'Blue set a record: tallest build', '0.5 m'],
      [136, [A], 'Red set a record: tallest build', '2 m'],
      [160, [A], 'Red set a record: tallest build', '2.25 m'],
    ]);
    // The record events themselves stay as they were: each new best is still in the log.
    expect(ev.filter((e) => e.type === 'record')).toHaveLength(10);
    // The island hour follows the day length: 70 s and 100 s share one on a 60-minute day, not on a 30-minute day (75 s).
    const two = [rec(70, A, 'tallest build', 0.5), rec(100, A, 'tallest build', 0.75)];
    const details = (dayLengthMinutes: 30 | 60) => pickHighlights(two, { ...testConfig(), dayLengthMinutes }).map((h) => h.detail);
    expect(details(60)).toEqual(['0.75 m']);
    expect(details(30)).toEqual(['0.5 m', '0.75 m']);
  });
});

describe("reading a place out of the agents' words, old and new (whole-branch review tools M1)", () => {
  it('a go_to arrival at a home reads "home 1" now and "the home 1" in a run from before; never an agent, the spot or a thing', () => {
    const names = new Set(['Red', 'Blue']);
    expect(parseArrival('You arrived at home 1.', names)).toBe('home 1');
    expect(parseArrival('You arrived at the home 1.', names)).toBe('the home 1');     // an older run reads as it did
    expect(parseArrival('You arrived at the pond. (you swam 3 m)', names)).toBe('the pond');
    for (const text of ['You arrived at Blue.', 'You arrived at the spot.', 'You arrived at the chest (chest#2).']) expect(parseArrival(text, names), text).toBeNull();
  });

  it('the YOU line names a home without "the" now; nearPlaceIn reads both', () => {
    expect(nearPlaceIn('YOU: at (1.0, 2.0), standing on planks near home 4 (Yellow\'s). Holding: nothing.')).toEqual({ name: 'home 4', mark: "Yellow's" });
    expect(nearPlaceIn('YOU: at (1.0, 2.0), standing on planks near the home 4 (yours). Holding: nothing.')).toEqual({ name: 'home 4', mark: 'yours' });
    expect(nearPlaceIn('YOU: at (1.0, 2.0), standing on sand near the pond. Holding: nothing.')).toEqual({ name: 'pond', mark: null });
    expect(nearPlaceIn('YOU: at (1.0, 2.0), standing on sand. Holding: nothing.')).toBeNull();
  });
});

/* ---- the story moments (launch, 2026-11-21) ----------------------------------------------------------------------- */

describe('story moments: rare, social and story moments outrank routine ones (launch, 2026-11-21)', () => {
  const B = 'agent-2' as const;
  const C = 'agent-3' as const;
  const D = 'agent-4' as const;
  /** Four agents, Red, Blue, Green and Yellow, as in the demo run. */
  const four = () => {
    const cfg = testConfig();
    const [red, blue] = cfg.agents;
    return { ...cfg, agents: [red, blue, { ...red, id: C, name: 'Green' }, { ...blue, id: D, name: 'Yellow' }] };
  };
  const line = (t: number, agentId: string, heardBy: string[], text: string, volume: 'say' | 'shout' | 'sing' = 'say'): RunEvent =>
    ({ t, type: 'speech', agentId, volume, text, heardBy } as RunEvent);
  const trespass = (t: number, offender: string, victim: string, witnesses: string[], id = 'crime#1'): RunEvent =>
    ({ t, type: 'crime', id, kind: 'trespassing', offender, victim, target: 'home#4', witnesses, punished: false, illegal: true } as RunEvent);
  const one = (ev: RunEvent[], cfg = four()) => pickHighlights(ev, cfg);

  it("a crime is a conflict highlight, with the first words a witness and its doer said just after (the demo run's trespass)", () => {
    const ev: RunEvent[] = [
      trespass(522.9, A, D, [B, D]),
      line(530, C, [A, B, D], 'Nice weather.'),                                                     // not a witness: passed over
      line(532.4, B, [A, C, D], 'Red, Yellow is out. Please leave his home unless he invited you.', 'shout'),
      line(540.4, A, [B, D], "Sorry, Blue, I'm leaving Yellow's home right now. I shouldn't have come in without an invitation."),
    ];
    const [h] = one(ev).filter((x) => x.kind === 'conflict');
    expect(h).toMatchObject({
      t: 522.9, agentIds: [A, D], title: "Red went into Yellow's home uninvited",
      detail: 'Blue: "Red, Yellow is out. Please leave his home unless he invited you." Red: "Sorry, Blue, I\'m leaving Yellow\'s home right now. I shouldn\'t have come in without an invitation."',
    });
    // Its replay (20 s either side) holds the shout and the apology.
    expect(532.4 - h.t).toBeLessThanOrEqual(20);
    expect(540.4 - h.t).toBeLessThanOrEqual(20);
    // Nothing said within a minute: who saw it; nobody: so it says.
    expect(one([trespass(10, A, D, [B, D]), line(75, B, [A], 'Late.')]).find((x) => x.kind === 'conflict')!.detail).toBe('Seen by Blue and Yellow.');
    expect(one([{ ...trespass(10, A, D, [D]), victim: null, witnesses: [] } as RunEvent]).find((x) => x.kind === 'conflict')!)
      .toMatchObject({ title: 'Red went into a home uninvited', detail: 'Nobody saw it.' });
    // An act the laws allowed says so.
    expect(one([{ ...trespass(10, A, D, [D]), illegal: false } as RunEvent]).find((x) => x.kind === 'conflict')!.detail).toBe('Allowed here, so not a crime. Seen by Yellow.');
  });

  it('names every kind of crime, and a theft or an attack outranks a trespass', () => {
    const crime = (t: number, kind: string, id: string): RunEvent =>
      ({ t, type: 'crime', id, kind, offender: A, victim: B, target: 'x', witnesses: [B], punished: false, illegal: true } as RunEvent);
    const hs = one([crime(100, 'theft', 'c1'), crime(200, 'violence', 'c2'), crime(300, 'arson', 'c3'), crime(400, 'vandalism', 'c4'), crime(500, 'trespassing', 'c5')]);
    expect(hs.map((x) => x.title)).toEqual([
      'Red stole from Blue', 'Red attacked Blue', "Red set fire to Blue's things", "Red damaged Blue's things", "Red went into Blue's home uninvited",
    ]);
    const score = (title: string) => hs.find((x) => x.title === title)!.score;
    expect(score('Red stole from Blue')).toBeGreaterThan(score("Red went into Blue's home uninvited"));
    expect(score("Red went into Blue's home uninvited")).toBe(MOMENTS.trespass.score);              // the only one of its sort
  });

  it('forgiving names what was forgiven; a lend, a couple, a first kiss and first held hands are highlights, once per couple', () => {
    const rel = (t: number, from: string, to: string, action: string, status = 'dating'): RunEvent =>
      ({ t, type: 'relationship', from, to, action, status, together: false } as RunEvent);
    const ev: RunEvent[] = [
      trespass(500, A, D, [D]),
      { t: 4017.4, type: 'forgive', by: D, offender: A, crimeIds: ['crime#1'] },
      rel(4217.4, B, C, 'ask_out', 'none'), rel(4222.4, C, B, 'accept'), rel(4227.4, B, C, 'hold_hands'),
      rel(4262.4, C, B, 'kiss'), rel(4267.4, B, C, 'kiss'), rel(4627.4, B, C, 'hold_hands'),
      { t: 6958.6, type: 'lend', from: D, to: A, itemKind: 'fishing_rod' },
    ];
    const hs = one(ev).filter((x) => x.kind !== 'conflict').map((x) => [x.t, x.kind, x.title, x.detail]);
    expect(hs).toEqual([
      [4017.4, 'cooperation', 'Yellow forgave Red', "For going into Yellow's home uninvited."],
      [4222.4, 'romance', 'Blue and Green started dating', 'Blue asked Green out, and Green said yes.'],
      [4227.4, 'romance', 'Blue and Green held hands', ''],
      [4262.4, 'romance', 'Green kissed Blue', ''],
      [6958.6, 'cooperation', 'Yellow lent Red a fishing rod', "It stays Yellow's."],
    ]);
    const more = one([rel(10, A, B, 'decline'), rel(20, A, B, 'break_up', 'none'), rel(30, B, A, 'accept', 'partners'), { ...rel(40, A, B, 'accept'), together: true } as RunEvent]);
    expect(more.map((x) => x.title)).toEqual(['Red turned Blue down', 'Red broke up with Blue', 'Red and Blue became partners', 'Blue and Red moved in together']);
  });

  it("a singalong is one highlight at its longest line, which it quotes (the demo run's song)", () => {
    const verse = "Fire on the sand, friends all around, / fish on the coals and a drum's good sound. / Tomorrow the garden, tonight the song — / the island's kind when we sing along.";
    const ev: RunEvent[] = [
      line(5274.9, B, [A, C, D], 'By the waves beneath the evening sky, we share good food and songs tonight!', 'sing'),
      line(5279.9, C, [A, B, D], 'By the waves!', 'sing'),
      line(5317.4, D, [A, B, C], verse, 'sing'),
      line(5322.4, A, [B, C, D], 'Tomorrow the garden, tonight the song!', 'sing'),
      line(5600, D, [A], 'Again, alone.', 'sing'),                                              // over 120 s later: a song of its own
    ];
    const songs = one(ev).filter((x) => x.kind === 'art');
    expect(songs.map((x) => [x.t, x.title, x.agentIds])).toEqual([
      [5317.4, 'Red, Blue, Green and Yellow sang together', [A, B, C, D]],
      [5600, 'Yellow sang', [D]],
    ]);
    expect(songs[0].detail).toBe(`Yellow: "${verse}"`);
    // A long line is cut.
    const long = one([line(10, A, [B], 'la '.repeat(120), 'sing')])[0].detail;
    expect(long.length).toBeLessThanOrEqual('Red: '.length + 202);
    expect(long.endsWith('…"')).toBe(true);
  });

  it('trades, payments, market trades in an island hour, places, signs, sand, music, jobs, groups, votes and calendar events', () => {
    const trade = (t: number, side: 'buy' | 'sell', itemKind: string, coins: number): RunEvent => ({ t, type: 'trade', agentId: D, side, itemKind, coins });
    const cal = (t: number, agentId: string, action: string, invitees: string[]): RunEvent =>
      ({ t, type: 'calendar', agentId, action, eventId: 'event#2', title: 'Sunrise cast at the pond', place: 'pond', at: 7050, invitees } as RunEvent);
    const ev: RunEvent[] = [
      { t: 100, type: 'deal', id: 'deal#1', action: 'offer', from: A, to: B, give: { items: ['fish', 'fish'], coins: 0 }, want: { items: ['plank'], coins: 3 } },
      { t: 105, type: 'deal', id: 'deal#1', action: 'accept', from: A, to: B, give: { items: ['fish', 'fish'], coins: 0 }, want: { items: ['plank'], coins: 3 } },
      { t: 200, type: 'pay', from: B, to: C, coins: 1 },
      trade(4129.9, 'sell', 'vegetable', 3), trade(4139.9, 'buy', 'seed', 2), trade(4260, 'sell', 'fish', 3),   // a 60-minute day: an island hour is 150 s
      { t: 3982.4, type: 'place_named', agentId: A, name: 'Campfire Beach', x: 0, y: 0 },
      action(3997.3, A, 'write_sign', { args: { text: 'Campfire Beach: cook and share here.' }, message: 'You finished the sign (sign#2).' }),
      action(4295, A, 'write_in_sand', { args: { text: 'Red was here.' }, message: 'You wrote in the sand (sand_writing#1).' }),
      action(4300, A, 'write_sign', { ok: false, args: { text: 'No.' }, message: 'You need a plank.' }),
      { t: 4527.4, type: 'music', agentId: D, instrument: 'drum', action: 'start' }, { t: 4587.3, type: 'music', agentId: D, instrument: 'drum', action: 'stop' },
      { t: 1585, type: 'job', agentId: D, text: 'fisher' }, { t: 1600, type: 'job', agentId: D, text: '' },
      { t: 300, type: 'group', action: 'form', agentId: C, name: 'Gardeners' }, { t: 310, type: 'group', action: 'join', agentId: A, name: 'Gardeners' },
      { t: 400, type: 'vote', action: 'call', voteId: 'vote#1', agentId: B, question: 'Plant today?', options: ['yes', 'no'] },
      { t: 550, type: 'vote', action: 'close', voteId: 'vote#1', agentId: null, question: 'Plant today?', options: ['yes', 'no'], counts: { yes: 3, no: 1 } },
      cal(5337.4, D, 'create', []), cal(5337.4, D, 'invite', [A]), cal(5367.4, B, 'join', [B]), cal(5370, A, 'join', [A]),
      { ...cal(7050, D, 'start', [A, B, C]), center: { x: 0, y: 0 }, within: 7.5 } as RunEvent, cal(7125, D, 'attended', [A, B, C, D]),
    ];
    const hs = one(ev);
    const got = (kind: string) => hs.filter((x) => x.kind === kind).map((x) => [x.t, x.title, x.detail]);
    expect(got('trade')).toEqual([
      [105, 'Red and Blue made a trade', 'Red gave 2 fish; Blue gave a plank and 3 coins.'],
      [200, 'Blue paid Green 1 coin', ''],
      [4129.9, 'Yellow traded at the market', 'Sold a vegetable for 3 coins, then bought a seed for 2 coins.'],
      [4260, 'Yellow traded at the market', 'Sold a fish for 3 coins.'],
    ]);
    expect(got('community')).toEqual([
      [300, 'Green started a group: Gardeners', ''],
      [400, 'Blue called a vote: Plant today?', 'Votes: yes 3, no 1.'],
      [1585, 'Yellow took a job: fisher', ''],
      [3982.4, 'Red named a place: Campfire Beach', ''],
      [3997.3, 'Red put up a sign', '"Campfire Beach: cook and share here."'],
      [5337.4, 'Yellow planned an event: Sunrise cast at the pond', 'At the pond. Red and Blue said they would come.'],
      [7050, "Everyone came to Yellow's event: Sunrise cast at the pond", 'At the pond.'],
    ]);
    expect(got('art')).toEqual([[4295, 'Red wrote in the sand', '"Red was here."'], [4527.4, 'Yellow played the drum', '']]);
  });

  it('a run with many of one sort scores each a little lower (RARITY), and a long talk a little higher (TALK_BONUS)', () => {
    const gift = (t: number): RunEvent => ({ t, type: 'give', from: A, to: B, itemKind: 'flowers' });
    const score = (ev: RunEvent[]) => one(ev).find((x) => x.title.includes('gave'))!.score;
    expect(score([gift(10)])).toBe(MOMENTS.gift.score);
    expect(score([gift(10), gift(20)])).toBe(MOMENTS.gift.score - RARITY);
    expect(score(Array.from({ length: 32 }, (_, i) => gift(i * 10)))).toBe(MOMENTS.gift.score - 5 * RARITY);   // the demo run's 32 gifts
    const talk = (n: number) => Array.from({ length: n }, (_, i) => line(i * 5, i % 2 ? B : A, [i % 2 ? A : B], `line ${i}`));
    expect(one(talk(2))[0].score).toBe(MOMENTS.talk.score);
    expect(one(talk(12))[0].score).toBe(MOMENTS.talk.score + 10);
    expect(one(talk(60))[0].score).toBe(MOMENTS.talk.score + TALK_BONUS);
  });

  it("the demo run's case: greetings and first uses at the start don't crowd out the story; the same log gives the same highlights", () => {
    const ids = [A, B, C, D];
    const ev: RunEvent[] = [];
    // The first two minutes: everyone greets everyone, and tries every tool.
    for (let i = 0; i < 24; i++) ev.push(line(2 + i * 2.5, ids[i % 4], ids.filter((x) => x !== ids[i % 4]), 'Good morning!'));
    for (const [i, tool] of ['look_around', 'check_map', 'say', 'listen', 'examine', 'pick'].entries()) ev.push(action(2 + i, D, tool));
    ev.push(
      trespass(522.9, A, D, [B, D]),
      { t: 4017.4, type: 'forgive', by: D, offender: A, crimeIds: ['crime#1'] },
      { t: 4222.4, type: 'relationship', from: C, to: B, action: 'accept', status: 'dating', together: false },
      line(5317.4, D, [A, B, C], 'Tomorrow the garden, tonight the song.', 'sing'),
      { t: 6958.6, type: 'lend', from: D, to: A, itemKind: 'fishing_rod' },
    );
    const hs = one(ev);
    const story = hs.filter((x) => ['conflict', 'romance', 'art'].includes(x.kind) || /forgave|lent/.test(x.title));
    expect(story.map((x) => x.t)).toEqual([522.9, 4017.4, 4222.4, 5317.4, 6958.6]);
    const lowest = Math.min(...story.map((x) => x.score));
    for (const x of hs.filter((y) => y.title.endsWith('talked') || y.kind === 'first')) expect(x.score, x.title).toBeLessThan(lowest);
    expect(one([...ev].reverse())).toEqual(hs);                        // sorted by time first, so the order written doesn't matter
  });

  it('the 30 spread over the run: of 60 gifts in the first minute and 10 later, the later ones all get in', () => {
    const gift = (t: number): RunEvent => ({ t, type: 'give', from: A, to: B, itemKind: t < 100 ? 'flowers' : 'stick' });
    const ev = [...Array.from({ length: 60 }, (_, i) => gift(i)), ...Array.from({ length: 10 }, (_, i) => gift(600 + i * 600))];
    const hs = one(ev);
    expect(hs).toHaveLength(MAX_HIGHLIGHTS);
    expect(hs.filter((x) => x.t >= 600)).toHaveLength(10);
  });

  it('picks from more candidates than a call takes arguments (a very long run): 250,000 talks', () => {
    const many: Highlight[] = Array.from({ length: 250_000 }, (_, i) => ({ t: i, kind: 'cooperation', agentIds: [A], title: 't', detail: '', score: (i * 7919) % 50 }));
    const hs = selectHighlights(many);
    expect(hs).toHaveLength(MAX_HIGHLIGHTS);
    expect(hs.at(-1)!.t - hs[0].t).toBeGreaterThan(200_000);          // spread over the whole span
  }, 30_000);
});
