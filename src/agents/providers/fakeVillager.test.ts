import { describe, expect, it } from 'vitest';
import { newVillagerMemory, villagerStep } from './fakeVillager';

const TOOLS = new Set(['go_to', 'forage', 'wait', 'say', 'look_around', 'sleep']);

/** An observation at the given clock time, with places and an agent in view, and optional extra lines. */
const obs = (time: string, extra: string[] = []): string => [
  `TIME: Day 1, ${time} (day).`,
  'YOU: at (0.0, 0.0), standing on grass. Holding: nothing.',
  ...extra.filter((l) => l.startsWith('Busy:')),
  'YOU SEE (within 15 m):',
  '- Pond (place) 4 m east',
  '- Camp (place) 12 m west',
  '- Blue (agent) 3 m north, standing',
  ...extra.filter((l) => !l.startsWith('Busy:')),
].join('\n');

describe('fake villager', () => {
  it('villager follows its day', () => {
    // bedtime with sleep offered: sleep; a refused sleep: wait 60
    let mem = newVillagerMemory();
    expect(villagerStep(obs('19:30'), 'Red', TOOLS, mem).action).toEqual({ tool: 'sleep', args: {} });
    expect(villagerStep(obs('19:30', ['RESULTS OF YOUR LAST ACTIONS:', '- sleep: You can only sleep at night, from 19:00.']), 'Red', TOOLS, mem).action)
      .toEqual({ tool: 'wait', args: { seconds: 60 } });
    // a walk to its bed, or to another's (Task 2.5), is no refusal: it sleeps
    for (const line of ['- sleep: You reached your bed.', '- sleep: You reached bed#1.']) {
      expect(villagerStep(obs('19:30', ['RESULTS OF YOUR LAST ACTIONS:', line]), 'Red', TOOLS, mem).action).toEqual({ tool: 'sleep', args: {} });
    }
    // busy: wait 30
    mem = newVillagerMemory();
    expect(villagerStep(obs('10:00', ['Busy: walking to the Pond. Keep going.']), 'Red', TOOLS, mem).action).toEqual({ tool: 'wait', args: { seconds: 30 } });
    // the day's cycle
    mem = newVillagerMemory();
    const day = [10, 11, 12, 13].map((h) => villagerStep(obs(`${h}:00`), 'Red', TOOLS, mem).action);
    expect(day[0]).toEqual({ tool: 'go_to', args: { target: 'Camp' } });
    expect(day[1]).toEqual({ tool: 'forage', args: {} });
    expect(day[2]).toEqual({ tool: 'wait', args: { seconds: 60 } });
    expect(day[3]).toEqual({ tool: 'say', args: { text: 'Hello, Blue.' } });
    // while its wait has not run out it waits 10, and no talk: look_around
    expect(villagerStep(obs('13:01'), 'Red', TOOLS, mem).action.tool).toBe('go_to');   // cycle starts again once waitUntil is passed
    const quiet = newVillagerMemory();
    for (const h of [10, 11, 12]) villagerStep(obs(`${h}:00`), 'Red', new Set(['go_to', 'forage', 'wait', 'look_around']), quiet);
    expect(villagerStep(obs('12:00'), 'Red', new Set(['go_to', 'forage', 'wait', 'look_around']), quiet).action).toEqual({ tool: 'wait', args: { seconds: 10 } });
  });

  // H1 (after M2's concern 5): a YOU REMEMBER line quotes an old sighting after its time ("- Day 1, 08:08: Purple (agent) 3 m
  // north"); the villager goes to and greets only what it sees now.
  it('walks to the farthest place and greets the nearest agent it sees now, never one a YOU REMEMBER line quotes', () => {
    const remember = ['YOU REMEMBER:', '- Day 1, 08:08: Lookout (place) 14 m south', '- Day 1, 08:10: Purple (agent) 1 m east, standing'];
    const mem = newVillagerMemory();
    const day = [10, 11, 12, 13].map((h) => villagerStep(obs(`${h}:00`, remember), 'Red', TOOLS, mem).action);
    expect(day[0]).toEqual({ tool: 'go_to', args: { target: 'Camp' } });
    expect(day[3]).toEqual({ tool: 'say', args: { text: 'Hello, Blue.' } });
  });

  it('never names a tool that is not on offer', () => {
    const only = new Set(['look_around']);
    const mem = newVillagerMemory();
    for (const t of ['10:00', '10:05', '19:30', '03:00', '10:10', '10:20', '10:30']) {
      expect(only.has(villagerStep(obs(t, ['Busy: walking.']), 'Red', only, mem).action.tool)).toBe(true);
    }
  });
});
