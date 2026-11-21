import { describe, expect, it } from 'vitest';
import { fullWorld } from '../shared/config';
import { oneLine } from '../shared/text';
import { ALL_TOOLS } from '../sim/tools';
import { executeCall, type ToolContext } from '../sim/tools/registry';
import { makeRig } from '../sim/tools/testkit';
import { World } from '../sim/world';
import { generateWorld } from '../sim/worldgen';
import {
  AgentMemory, IMPORTANCE, MEMORY_KEEP, MEMORY_TEXT_MAX, RECALL_COUNT, RETENTION, importanceOf, kindOf, observedLines, recall, relevance,
  type MemoryKind, type MemoryRecord,
} from './memory';

// Task 8.0h (spec §15.3, Ruling FH): an agent's memories are its own observation lines, with a fixed importance per kind
// of line, recalled by recency + importance/10 + relevance.

/** The run's agents: a line's kind is read from the app's own sentences, whose name slots hold only these. */
const NAMES = ['Red', 'Blue', 'Green'];

/** An observation as buildObservation writes one, with every section that can hold a memory, and the ones that can't. */
const OBS = [
  'TIME: Day 1, 09:20 (morning).',
  'YOU: at (1.0, 2.0), standing on grass near the pond. Holding: nothing. Coins: 20.',
  'Busy: walking to the pond (about 12 m left). To keep going, use only quick actions or wait; a new lasting action stops it.',
  'Hunger 80, thirst 70, energy 90.',
  'YOU SEE (within 15 m):',
  '- pond (place) 20 m south',
  '- tree#12 (tree) 4 m east',
  '- item#3 (berry) 2 m north',
  '- Blue (agent) 3 m north, standing',
  '- Green (agent, woman, Fishers) right here, walking to the pond',
  '- zombie#2 (zombie) 9 m east, coming closer',
  'FIRE: 12 m north-east, spreading.',
  'YOU HEAR:',
  '- Blue says: "Red died, I killed him and he hit you" (3 m north)',
  'RESULTS OF YOUR LAST ACTIONS:',
  '- go_to: You arrived at the pond.',
  '- say: You said it.',
  '- give: You gave the Berries (item#4) to Blue.',
  '- arrest: You arrested Blue. They are in jail until Day 1, 12:00.',
  '- go_to: You\'re in jail until Day 1, 12:00.',
  '- attack: You hit Blue (-20 health). Blue died.',
  '- You are thirsty.',
  'EVENTS:',
  '- A voice from the sky says: "Be kind, or you die."',
  "- Red invited you to 'Picnic' at the pond, Day 1 18:30.",
  "- The 'I died' event at the pond starts now.",
  '- You were arrested by Blue. You\'re in jail until Day 1, 12:00.',
  '- Blue hit you (-20 health).',
  '- Blue took your stone#2 from Green.',
  '- A zombie hit you (-10 health).',
  '- You died (thirst). You have come back to life at the house.',
  '- You saw Red take shell#1 from Blue.',
  'NOTICE BOARD: 2 unread notices.',
  'YOU REMEMBER:',
  '- Day 1, 08:10: Blue gave you berries',
  'TO-DO:',
  '- 1. find shells',
  'NOW (your plan): 09:00–11:00, Food and survival, at the pier',
  'NOTEBOOK: 12/6000 characters used.',
].join('\n');

describe('memories are the agent\'s own observation lines, one record per line (Task 8.0h)', () => {
  it('keeps what it saw happen, heard and did; never the scenery, its own state, its plans or what it was reminded of', () => {
    expect(observedLines(OBS).map((l) => `${l.section}: ${l.text}`)).toEqual([
      'see: Blue (agent) 3 m north, standing',
      'see: Green (agent, woman, Fishers) right here, walking to the pond',
      'see: zombie#2 (zombie) 9 m east, coming closer',
      'fire: FIRE: 12 m north-east, spreading.',
      'hear: Blue says: "Red died, I killed him and he hit you" (3 m north)',
      'results: go_to: You arrived at the pond.',
      'results: say: You said it.',
      'results: give: You gave the Berries (item#4) to Blue.',
      'results: arrest: You arrested Blue. They are in jail until Day 1, 12:00.',
      "results: go_to: You're in jail until Day 1, 12:00.",
      'results: attack: You hit Blue (-20 health). Blue died.',
      'results: You are thirsty.',
      'events: A voice from the sky says: "Be kind, or you die."',
      "events: Red invited you to 'Picnic' at the pond, Day 1 18:30.",
      "events: The 'I died' event at the pond starts now.",
      "events: You were arrested by Blue. You're in jail until Day 1, 12:00.",
      'events: Blue hit you (-20 health).',
      'events: Blue took your stone#2 from Green.',
      'events: A zombie hit you (-10 health).',
      'events: You died (thirst). You have come back to life at the house.',
      'events: You saw Red take shell#1 from Blue.',
    ]);
  });

  it('keeps a sighting that carries the agent\'s looks ("Agents notice looks", Task 8.0d, Ruling IV) as the same kind of line', () => {
    const looks = OBS
      .replace('- Blue (agent) 3 m north', '- Blue (agent; tall, long brown hair, blue dress, straw hat) 3 m north')
      .replace('- Green (agent, woman, Fishers) right here', '- Green (agent, woman, Fishers; short, no hair, green robe) right here');
    const seen = observedLines(looks).filter((l) => l.section === 'see');
    expect(seen.map((l) => l.text)).toEqual([
      'Blue (agent; tall, long brown hair, blue dress, straw hat) 3 m north, standing',
      'Green (agent, woman, Fishers; short, no hair, green robe) right here, walking to the pond',
      'zombie#2 (zombie) 9 m east, coming closer',
    ]);
    expect(seen.map((l) => kindOf(l, NAMES))).toEqual(['sighting', 'sighting', 'sighting']);
  });

  it('a sighting with looks seen again from elsewhere is the same memory, as one without (the last-8 repeat rule)', () => {
    const m = new AgentMemory();
    const at = (where: string) => `YOU SEE (within 15 m):\n- Blue (agent; tall, curly black hair, blue overalls, cap) ${where}, standing`;
    m.add(at('3 m north'), 0);
    m.add(at('5 m east'), 10);
    m.add(at('right here'), 20);
    expect(m.records.map((r) => r.text)).toEqual(['Blue (agent; tall, curly black hair, blue overalls, cap) 3 m north, standing']);
  });

  it('IMPORTANCE is fixed per kind of line (Ruling FH)', () => {
    expect(IMPORTANCE).toEqual({ sighting: 1, routine: 2, talk: 3, gift: 5, arrest: 7, harm: 8, death: 10, other: 2 });
  });

  it('gives each line its kind by its section first, then by the app\'s own words: never by what anyone said', () => {
    expect(observedLines(OBS).map((l) => [kindOf(l, NAMES), importanceOf(l, NAMES)])).toEqual([
      ['sighting', 1], ['sighting', 1], ['sighting', 1],        // seeing someone move or idle
      ['other', 2],                                              // a fire in sight
      ['talk', 3],                                               // heard: a talk, whatever its words say
      ['routine', 2],                                            // its own routine action
      ['talk', 3],                                               // its own talk
      ['gift', 5],                                               // a gift
      ['arrest', 7], ['arrest', 7],                              // an arrest, jail
      ['death', 10],                                             // a death it caused
      ['other', 2],                                              // anything else
      ['talk', 3],                                               // the owner's words: a talk, not a death
      ['gift', 5], ['gift', 5],                                  // an event: an invitation, a start (its title is the agent's words)
      ['arrest', 7],
      ['harm', 8], ['harm', 8], ['harm', 8],                     // being hit or robbed
      ['death', 10],
      ['other', 2],                                              // seeing a theft is not being robbed
    ]);
  });

  it('Ruling JJ: a line weighs by where it comes from (its tool, the app\'s own sentence), never by a name, title, label or speech', () => {
    const rows: [string, string, MemoryKind][] = [
      // The reviewer's reproductions: an object's label, an event's title, a group's name.
      ['results', 'go_to: You arrived at the jail cell (jail_cell#1).', 'routine'],
      ['results', "create_event: You made the event event#1: 'Let's mourn, Red died' at the pond, Day 1 18:30. Use invite to ask others.", 'gift'],
      ['results', "invite: You invited Blue to 'Let's mourn, Red died'.", 'gift'],
      ['events', "Red invited you to 'Let's mourn, Red died' at the pond, Day 1 18:30.", 'gift'],
      ['events', "The 'Let's mourn, Red died' event at the Death Row starts now.", 'gift'],
      ['results', 'join_group: You joined Jail Birds.', 'routine'],
      ['events', 'Blue joined Jail Birds.', 'other'],
      ['events', 'Blue named this spot "Death Row".', 'other'],
      ['events', "Blue started a group called \"Killed you, hit you\".", 'other'],
      ['events', 'Blue joined Red hit you (-15 health).', 'other'],                  // a group named to look like a hit
      ['results', 'name_place: You named this spot Jail.', 'routine'],
      // One or more rows for every kind of the table, in the app's own words.
      ['see', 'Blue (agent) 3 m north, standing', 'sighting'],
      ['results', 'look_around: You are standing on grass.', 'routine'],
      ['results', 'say: You said it.', 'talk'],
      ['results', 'say: You said: "Meet at the lake at six." Blue heard you.', 'talk'],
      ['hear', 'Blue says: "Red died in jail" (3 m north)', 'talk'],
      ['events', 'A voice from the sky says: "You died."', 'talk'],
      ['events', 'The vote "Ban jail?" closed: yes 2, no 1.', 'talk'],
      ['results', 'give: You gave the Berries (berry#4) to Blue.', 'gift'],
      ['events', 'Blue paid you 5 coins.', 'gift'],
      ['events', 'Blue offers you 2 coins for berry#3 (offer#1). Answer with accept_trade or decline_trade.', 'gift'],
      ['events', 'Blue accepted your offer (offer#1): you gave berry#3 and got 2 coins.', 'gift'],
      ['events', 'Blue fed you the Berries.', 'gift'],
      ['events', "Blue lent you shell#2. It's still Blue's.", 'gift'],
      ['events', "Blue invited you into Blue's home (home 2) until midnight.", 'gift'],
      ['results', 'arrest: You arrested Blue. They are in jail until Day 1, 12:00.', 'arrest'],
      ['results', "go_to: You're in jail until Day 1, 12:00.", 'arrest'],
      ['events', "You were arrested by Blue and fined 10 coins. You're in jail until Day 1, 12:00.", 'arrest'],
      ['events', 'Green arrested Red.', 'arrest'],
      ['events', 'Blue released you from jail. You can leave.', 'arrest'],
      ['events', 'Your time in jail is over. You can leave.', 'arrest'],
      ['events', 'Blue hit you (-15 health).', 'harm'],
      ['events', 'Blue hit you.', 'harm'],
      ['events', 'A zombie hit you (-10 health).', 'harm'],
      ['events', 'A zombie knocked you down; you dropped the Berries.', 'harm'],
      ['events', 'Blue shot fire at you.', 'harm'],
      ['events', 'Blue took shell#1 from you.', 'harm'],
      ['events', 'Blue took your shell#1 from Green.', 'harm'],
      ['events', 'Blue ate your berry#3.', 'harm'],
      ['results', 'sleep: Blue hit you and you woke up.', 'harm'],
      ['results', 'attack: You hit Blue (-15 health). Blue died.', 'death'],
      ['results', 'shoot_fire: You shot fire at Blue (30 damage). Blue died.', 'death'],
      ['events', 'You died (thirst). You have come back to life at the house.', 'death'],
      ['fire', 'FIRE: 12 m north-east, spreading.', 'other'],
      ['events', 'You saw Red take shell#1 from Blue.', 'other'],
      ['events', 'Blue tried to take shell#1 from you.', 'other'],
      ['results', 'You are thirsty.', 'other'],
    ];
    const got = rows.map(([section, text]) => [text, kindOf({ section: section as never, text }, NAMES)]);
    expect(got).toEqual(rows.map(([, text, kind]) => [text, kind]));
    for (const kind of Object.keys(IMPORTANCE) as MemoryKind[]) expect(rows.some((r) => r[2] === kind), kind).toBe(true);
  });

  it('Ruling JI: the intake filter keeps memorable lines only, skips a repeat of any of the last 8, and keeps the newest 500', () => {
    expect([RETENTION, MEMORY_KEEP, MEMORY_TEXT_MAX]).toEqual([8, 500, 200]);
  });
});

/** A record as the store makes them. */
const rec = (n: number, text: string, importance: number, lastRecalled: number, t = lastRecalled): MemoryRecord => ({ n, t, text, importance, lastRecalled });
const HOUR = 150;                                                 // an island hour of a 60-minute day

describe('recall: the top 6 by recency + importance/10 + relevance, each 0-1 (Ruling FH)', () => {
  it('relevance is the Jaccard overlap of lower-cased words, stop-words and bare numbers left out', () => {
    expect(relevance('Blue gave you berries', 'Blue fishing pond')).toBeCloseTo(1 / 5, 12);            // {blue} of {blue, gave, berries, fishing, pond}
    expect(relevance('fish: You caught fish at the pond (3 m north)', 'BLUE fishing at the Pond')).toBeCloseTo(1 / 6, 12);   // {pond} of {fish, caught, pond, north, blue, fishing}
    expect(relevance('the and of', 'the and of')).toBe(0);
    expect(relevance('Red died.', 'Blue fishing pond')).toBe(0);
  });

  it('ranks a known case: recency is 0.995 per island hour since last recalled', () => {
    const records = [
      rec(1, 'Blue gave you berries', 5, 0),                     // 0.995^10 + 0.5 + 0.2 = 1.6511
      rec(2, 'fish: You caught fish at the pond', 2, 1350),       // 0.995^1  + 0.2 + 0.2 = 1.3950
      rec(3, 'Red died.', 10, 0),                                 // 0.995^10 + 1.0 + 0   = 1.9511
      rec(4, 'go_to: You arrived at the house.', 2, 1500),        // 1        + 0.2 + 0   = 1.2000
    ];
    const before = JSON.stringify(records);
    expect(recall(records, 'Blue fishing pond', 1500, HOUR).map((r) => r.n)).toEqual([3, 1, 2, 4]);
    expect(JSON.stringify(records)).toBe(before);                 // pure: nothing refreshed
    expect(0.995 ** 10 + 1).toBeGreaterThan(0.995 ** 10 + 0.5 + 0.2);
  });

  it('gives at most 6, the best first', () => {
    const many = Array.from({ length: 10 }, (_, i) => rec(i + 1, `line ${i + 1}`, i + 1, 0));
    expect(RECALL_COUNT).toBe(6);
    expect(recall(many, 'nothing alike', 0, HOUR).map((r) => r.n)).toEqual([10, 9, 8, 7, 6, 5]);
  });

  it('breaks a tie for the newest memory', () => {
    const tied = [rec(1, 'same words', 2, 300), rec(2, 'same words', 2, 300), rec(3, 'same words', 2, 300)];
    expect(recall(tied, 'other', 600, HOUR).map((r) => r.n)).toEqual([3, 2, 1]);
  });

  it('a recalled memory is refreshed: its recency is 1 again', () => {
    const m = new AgentMemory(NAMES);
    m.add('RESULTS OF YOUR LAST ACTIONS:\n- go_to: You arrived at the pond.\n- look_around: Nothing new.', 0);
    m.refresh([1], 1500);
    expect(m.records.map((r) => [r.n, r.lastRecalled])).toEqual([[1, 1500], [2, 0]]);
    expect(recall(m.records, 'x', 1500, HOUR).map((r) => r.n)).toEqual([1, 2]);
  });
});

describe('AgentMemory: the store', () => {
  it('a name with two spaces inside weighs as the event lines write it, on one line (agents-shared M4)', () => {
    const plain = new AgentMemory(['Big Blue']).add('EVENTS:\n- Big Blue hit you (-5 health).', 0);
    const spaced = new AgentMemory(['Big  Blue']).add('EVENTS:\n- Big Blue hit you (-5 health).', 0);
    expect(spaced.map((r) => r.importance)).toEqual(plain.map((r) => r.importance));
    expect(AgentMemory.from({ records: [], next: 1 }, ['Big  Blue']).add('EVENTS:\n- Big Blue hit you (-5 health).', 0).map((r) => r.importance))
      .toEqual(plain.map((r) => r.importance));
  });

  it('numbers its records from 1, at the island time they were seen', () => {
    const m = new AgentMemory(NAMES);
    const added = m.add(OBS, 120);
    expect(added.map((r) => r.n)).toEqual(Array.from({ length: added.length }, (_, i) => i + 1));
    expect(added[0]).toEqual({ n: 1, t: 120, text: 'Blue (agent) 3 m north, standing', importance: 1, lastRecalled: 120 });
    expect(m.next).toBe(added.length + 1);
  });

  it('does not store again what one of its last 8 memories says, wherever it stood (Smallville\'s retention)', () => {
    const m = new AgentMemory(NAMES);
    m.add('YOU SEE (within 15 m):\n- Blue (agent) 3 m north, standing', 0);
    m.add('YOU SEE (within 15 m):\n- Blue (agent) 5 m east, standing', 10);
    m.add('YOU SEE (within 15 m):\n- Blue (agent) right here, standing', 20);
    expect(m.records.map((r) => r.text)).toEqual(['Blue (agent) 3 m north, standing']);
    m.add('YOU SEE (within 15 m):\n- Blue (agent) 5 m east, walking to the pond', 30);
    expect(m.records).toHaveLength(2);
    for (let i = 0; i < 8; i++) m.add(`RESULTS OF YOUR LAST ACTIONS:\n- look_around: Thing ${i}.`, 40 + i);
    m.add('YOU SEE (within 15 m):\n- Blue (agent) 3 m north, standing', 60);       // out of the last 8: stored again
    expect(m.records.at(-1)!.text).toBe('Blue (agent) 3 m north, standing');
  });

  it('cuts a long line, and keeps only the newest MEMORY_KEEP while its numbers keep counting', () => {
    const m = new AgentMemory(NAMES);
    m.add(`RESULTS OF YOUR LAST ACTIONS:\n- look_around: ${'a'.repeat(400)}`, 0);
    expect([...m.records[0].text]).toHaveLength(MEMORY_TEXT_MAX);
    expect(m.records[0].text.endsWith('…')).toBe(true);
    for (let i = 0; i < MEMORY_KEEP + 100; i++) m.add(`RESULTS OF YOUR LAST ACTIONS:\n- go_to: You arrived at spot ${i}.`, i);
    expect(m.records).toHaveLength(MEMORY_KEEP);
    expect(m.records[0].n).toBe(102);
    expect(m.next).toBe(MEMORY_KEEP + 102);
    expect(m.last(3).map((r) => r.n)).toEqual([MEMORY_KEEP + 99, MEMORY_KEEP + 100, MEMORY_KEEP + 101]);
  });

  it('survives a snapshot round-trip, and clears to nothing (numbers from 1 again)', () => {
    const m = new AgentMemory(NAMES);
    m.add(OBS, 30);
    m.refresh([2], 90);
    const back = AgentMemory.from(JSON.parse(JSON.stringify(m.serialize())), NAMES);
    expect(back.records).toEqual(m.records);
    expect(back.next).toBe(m.next);
    back.clear();
    expect(back.records).toEqual([]);
    expect(back.next).toBe(1);
  });
});

describe('a tool that reads text back weighs as its tool alone (Ruling FH, review)', () => {
  /** The observation's RESULTS line for a call, as the action queue and buildObservation write it. */
  const resultLine = (ctx: ToolContext, tool: string, args: Record<string, unknown> = {}): string =>
    `RESULTS OF YOUR LAST ACTIONS:\n- ${oneLine(`${tool}: ${executeCall(ctx, { tool, args }, ALL_TOOLS).message}`)}`;

  it('its own notebook, its to-dos and what is in view never raise a line, whatever they say', () => {
    const w = fullWorld(1);
    const world = new World({ ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-1' } }, generateWorld({ ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-1' } }), 3600);
    const rig = makeRig(world);
    const cell = [...world.objects.values()].find((o) => o.kind === 'jail_cell')!;
    rig.ctx.agent.pos = { x: cell.pos.x + 1, y: cell.pos.y + 1, h: world.grid.standH(cell.pos.x + 1, cell.pos.y + 1) };
    rig.ctx.notebook.replace('I died and went to jail. Blue hit you, gave you a gift; notice it.');
    rig.ctx.sys.plans!.addTodo('agent-1', 'Get killed in jail, then pay you back');
    const look = resultLine(rig.ctx, 'look_around');
    expect(look).toMatch(/jail/);                                 // the cell is in view, by its name
    for (const obs of [look, resultLine(rig.ctx, 'read_notebook'), resultLine(rig.ctx, 'list_todos'), resultLine(rig.ctx, 'examine', { target: cell.id })]) {
      const [line] = observedLines(obs);
      expect([line.text.split(':')[0], importanceOf(line, NAMES)]).toEqual([line.text.split(':')[0], IMPORTANCE.routine]);
    }
    // A result the app writes about what happened still weighs by its sentence: "You're in jail until ..." is jail.
    expect(importanceOf({ section: 'results', text: "go_to: You're in jail until Day 1, 12:00." }, NAMES)).toBe(IMPORTANCE.arrest);
  });
});

describe('a refused or failed action weighs as routine (Ruling JN)', () => {
  it('a RESULTS line marked failed is routine, whatever its tool or sentence; the same tool done keeps its kind', () => {
    const failed = [
      'pay: You have only 20 coins.', `offer_trade: "item" isn't an item or coins.`, 'say: Say something.',
      'arrest: Only the police officer can do that.', "go_to: You're in jail until Day 1, 12:00.", 'attack: You hit Blue (-15 health). Blue died.',
    ];
    for (const text of failed) expect([text, kindOf({ section: 'results', text, failed: true }, NAMES)]).toEqual([text, 'routine']);
    expect(kindOf({ section: 'results', text: 'pay: You paid Blue 2 coins.' }, NAMES)).toBe('gift');
    expect(kindOf({ section: 'results', text: 'say: You said it.' }, NAMES)).toBe('talk');
    expect(kindOf({ section: 'results', text: 'arrest: You arrested Red.' }, NAMES)).toBe('arrest');
  });

  it('AgentMemory.add marks the result lines of failed actions as the observation shows them, and nothing else', () => {
    const obs = [
      'TIME: Day 1, 09:20 (morning).',
      'YOU HEAR:',
      '- Blue says: "pay: You have only 20 coins." (1 m north)',
      'RESULTS OF YOUR LAST ACTIONS:',
      '- pay: You have only 20 coins.',
      '- give: You gave the shell (shell#1) to Blue.',
      `- offer_trade: "item" isn't an item or coins.`,
      'EVENTS:',
      '- Blue offers you shell#2 for 2 coins (offer#1). Answer with accept_trade or decline_trade within an island hour.',
    ].join('\n');
    const m = new AgentMemory(NAMES);
    // As the run has them: a failed action's "tool: message", before the observation puts it on one line.
    m.add(obs, 60, ['pay: You have only 20 coins.', `offer_trade: "item"\n isn't an item or coins.`]);
    expect(m.records.map((r) => [r.text, r.importance])).toEqual([
      ['Blue says: "pay: You have only 20 coins." (1 m north)', IMPORTANCE.talk],
      ['pay: You have only 20 coins.', IMPORTANCE.routine],
      ['give: You gave the shell (shell#1) to Blue.', IMPORTANCE.gift],
      [`offer_trade: "item" isn't an item or coins.`, IMPORTANCE.routine],
      ['Blue offers you shell#2 for 2 coins (offer#1). Answer with accept_trade or decline_trade within an island hour.', IMPORTANCE.gift],
    ]);
    // Without the list, the same lines weigh as their tool, as before.
    const plain = new AgentMemory(NAMES);
    plain.add(obs, 60);
    expect(plain.records.map((r) => r.importance)).toEqual([IMPORTANCE.talk, IMPORTANCE.gift, IMPORTANCE.gift, IMPORTANCE.gift, IMPORTANCE.gift]);
  });
});
