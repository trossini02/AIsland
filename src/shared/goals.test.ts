import { describe, expect, it } from 'vitest';
import {
  bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, normalizeRunConfig, validateRunConfig, withCurrentVersions, type RunConfig,
} from './config';
import {
  CUSTOM_GOAL_MAX, GOALS, GOAL_IDS, goalAvailable, goalBlocked, goalDef, goalKey, goalParagraph, goalReachedLine, goalText, goalTitle, newGoal, normalizeGoal,
  goalPlaceGone, islandOf, newRunIsland, placesAtStart, runPlaceNames, startCoins, type GoalId, type RunGoal,
} from './goals';
import { WORLDGEN_VERSION } from './versions';
import { generateWorld, placeNames } from '../sim/worldgen';

// Task 8.0i (spec §16.1, Rulings GJ, IN): one shared goal per run, from a fixed list, told to every agent the same way.

const two = (w = fullWorld(1)): RunConfig => ({ ...defaultRunConfig(w), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')] });
const one = (w = fullWorld(1)): RunConfig => ({ ...defaultRunConfig(w), agents: [defaultAgent(0, 'fake', 'fake')] });
const goal = (id: GoalId, patch: Partial<RunGoal> = {}): RunGoal => ({ id, n: null, place: null, text: null, ...patch });
const withGoal = (cfg: RunConfig, g: RunGoal | null): RunConfig => ({ ...cfg, goal: g });
const problems = (cfg: RunConfig): string[] => validateRunConfig(cfg);

describe('the goal list (spec §16.1)', () => {
  it('has the ten goals, in order, with their number ranges', () => {
    expect(GOAL_IDS).toEqual(['tower', 'coins', 'fish', 'crafts', 'trees', 'gathering', 'together', 'survive', 'no_crime', 'custom']);
    expect(GOALS.map((g) => g.id)).toEqual(GOAL_IDS);
    const ranges = Object.fromEntries(GOALS.filter((g) => g.range).map((g) => [g.id, [g.range!.min, g.range!.max]]));
    expect(ranges).toEqual({ tower: [1, 10], coins: [10, 500], fish: [1, 30], crafts: [1, 30], trees: [1, 10] });
    expect(GOALS.filter((g) => g.atEnd).map((g) => g.id)).toEqual(['survive', 'no_crime']);
    expect(GOALS.filter((g) => !g.auto).map((g) => g.id)).toEqual(['custom']);
    expect(CUSTOM_GOAL_MAX).toBe(200);
  });

  it('says each goal in the words every agent gets', () => {
    expect(goalText(goal('tower', { n: 3 }))).toBe('build a tower at least 3 m tall');
    expect(goalText(goal('coins', { n: 100 }))).toBe('gather 100 coins between you');
    expect(goalText(goal('fish', { n: 1 }))).toBe('catch 1 fish between you');
    expect(goalText(goal('fish', { n: 5 }))).toBe('catch 5 fish between you');
    expect(goalText(goal('crafts', { n: 1 }))).toBe('craft 1 thing between you');
    expect(goalText(goal('crafts', { n: 4 }))).toBe('craft 4 things between you');
    expect(goalText(goal('trees', { n: 1 }))).toBe('grow 1 tree from a seed you plant');
    expect(goalText(goal('trees', { n: 3 }))).toBe('grow 3 trees from seeds you plant');
    expect(goalText(goal('gathering'))).toBe('hold an event on the calendar that all of you attend');
    expect(goalText(goal('together', { place: 'pier' }))).toBe('everyone together at the pier');
    expect(goalText(goal('survive'))).toBe('everyone survives');
    expect(goalText(goal('no_crime'))).toBe('a life without crime');
    expect(goalText(goal('custom', { text: 'Be kind to each other.' }))).toBe('Be kind to each other');
    expect(goalText(goal('custom', { text: 'Win the race!' }))).toBe('Win the race');           // the paragraph adds its own full stop
    expect(goalText(goal('custom', { text: 'Can you all be friends?!' }))).toBe('Can you all be friends');
  });

  it('newGoal starts each goal at its first number, the first place of the island, or no words', () => {
    expect(newGoal('tower', two())).toEqual(goal('tower', { n: 3 }));
    expect(newGoal('coins', two())).toEqual(goal('coins', { n: 100 }));
    expect(newGoal('together', two())).toEqual(goal('together', { place: 'well' }));         // they start at the house and the garden
    expect(newGoal('together', two(classicWorld(1)))).toEqual(goal('together', { place: 'hill' }));
    expect(newGoal('together', two(bigWorld(1)))).toEqual(goal('together', { place: 'town hall' }));   // and on the square
    expect(newGoal('custom', two())).toEqual(goal('custom', { text: '' }));
    expect(newGoal('survive', two())).toEqual(goal('survive'));
  });
});

describe('labels in the spec\'s words (Ruling JR)', () => {
  it('"Make N things between you", counted as successful crafts', () => {
    expect(goalDef('crafts').label).toBe('Make N things between you');
    expect(GOALS.map((g) => g.label)).toEqual([
      'Build a tower at least N m tall', 'Gather N coins between you', 'Catch N fish between you', 'Make N things between you', 'Grow N trees',
      'Hold a gathering everyone attends', 'Everyone together at a place', 'Everyone survives', 'A life without crime', 'Your own goal',
    ]);
  });
});

describe('"the same goal" is the same kind with the same settings (Ruling JQ)', () => {
  it('the key holds the number, the place or the words, and nothing else', () => {
    expect(goalKey(goal('tower', { n: 3 }))).toBe(goalKey(goal('tower', { n: 3 })));
    expect(goalKey(goal('tower', { n: 3 }))).not.toBe(goalKey(goal('tower', { n: 5 })));
    expect(goalKey(goal('tower', { n: 3 }))).not.toBe(goalKey(goal('fish', { n: 3 })));
    expect(goalKey(goal('together', { place: 'pier' }))).not.toBe(goalKey(goal('together', { place: 'well' })));
    expect(goalKey(goal('custom', { text: 'Be kind.' }))).not.toBe(goalKey(goal('custom', { text: 'Be quick.' })));
    expect(goalKey(goal('survive'))).toBe(goalKey({ id: 'survive', n: 7, place: 'pier', text: 'x' }));      // a setting it has no use for
    expect(goalKey(goal('tower', { n: 3 }))).toBe(goalKey({ id: 'tower', n: 3, place: 'pier', text: 'x' }));
  });

  it('names each goal with its settings, as the Models filter lists it', () => {
    expect(goalTitle(goal('tower', { n: 3 }))).toBe('Build a tower at least 3 m tall');
    expect(goalTitle(goal('coins', { n: 100 }))).toBe('Gather 100 coins between you');
    expect(goalTitle(goal('crafts', { n: 4 }))).toBe('Make 4 things between you');
    expect(goalTitle(goal('together', { place: 'pier' }))).toBe('Everyone together at the pier');
    expect(goalTitle(goal('custom', { text: 'Be kind to each other.' }))).toBe('Your own goal: Be kind to each other');
    expect(goalTitle(goal('survive'))).toBe('Everyone survives');
  });
});

describe('a try must be possible and not free (Ruling JS)', () => {
  it('coins: they start each life with 20 each with Money on, so N must be more than that, added up', () => {
    expect(startCoins(two())).toBe(40);
    expect(startCoins(one())).toBe(20);
    expect(problems(withGoal(two(), goal('coins', { n: 40 })))).toEqual(['They start each life with 40 coins between them, so choose more than 40.']);
    expect(problems(withGoal(two(), goal('coins', { n: 41 })))).toEqual([]);
    expect(problems(withGoal(one(), goal('coins', { n: 20 })))).toEqual(['They start each life with 20 coins between them, so choose more than 20.']);
    const five = { ...two(), agents: ([0, 1, 2, 3, 4] as const).map((i) => defaultAgent(i, 'fake', 'fake')) };
    expect(problems(withGoal(five, goal('coins', { n: 100 })))).toEqual(['They start each life with 100 coins between them, so choose more than 100.']);
  });

  it('together: a place where every agent starts a life is refused, named', () => {
    expect(placesAtStart(two().world, 2)).toEqual(['house', 'garden']);
    expect(placesAtStart(two(classicWorld(1)).world, 1)).toEqual(['big rock', 'meadow']);
    expect(placesAtStart(two(classicWorld(1)).world, 3)).toEqual(['meadow']);
    // Ruling MV: "a life", as lives after a reset start in the houses, not where the first one starts.
    expect(problems(withGoal(two(), goal('together', { place: 'house' })))).toEqual(['They all start a life at the house already, so choose another place.']);
    expect(problems(withGoal(two(classicWorld(1)), goal('together', { place: 'meadow' }))))
      .toEqual(['They all start a life at the meadow already, so choose another place.']);
    expect(problems(withGoal(two(), goal('together', { place: 'meadow' })))).toEqual([]);
  });

  // Task TR (fix round 1): an island of world version 3 has no running track (nor Full's track bridge). A run made on
  // version 2 could meet there. That run itself is as it was, but a new run made from its setup ("Run again") is made with
  // this app's versions (withCurrentVersions, at Start): the setup reads that island (newRunIsland), so it knows the place
  // is gone (goalPlaceGone) and never offers it, and Start refuses it.
  it('together: a run that met at the running track or the bridge, made again, finds the place gone', () => {
    const old = (place: string) => withGoal(two({ ...fullWorld(1), worldgenVersion: 2 }), goal('together', { place }));
    expect(problems(old('running track'))).toEqual([]);
    expect(problems(withCurrentVersions(old('running track')))).toEqual(['Choose a place on this island for the goal.']);
    expect(newRunIsland(old('running track'))).toEqual({ ...islandOf(old('running track')), worldgenVersion: WORLDGEN_VERSION });
    expect(placeNames(newRunIsland(old('running track')))).not.toContain('running track');
    expect(goalPlaceGone(old('running track'))).toBe('running track');
    expect(goalPlaceGone(old('bridge'))).toBe('bridge');
    expect(goalPlaceGone(old('pier'))).toBeNull();                                // still on the island
    expect(goalPlaceGone(withGoal(two(), goal('survive')))).toBeNull();
    expect(goalPlaceGone(withGoal(two(), null))).toBeNull();
    expect(placeNames(newRunIsland(old('pier')))).toContain(newGoal('together', old('pier')).place);
    expect(runPlaceNames(two())).not.toContain('running track');
  });

  it('together: with resets, a later life starts in each one\'s own house, so a lone agent\'s house is refused (Ruling MV)', () => {
    const lone = { ...one(), resetEveryHours: 2 };
    expect(placesAtStart(islandOf(lone), 1)).not.toContain('home 1');            // the first life starts at the spawn spot
    expect(placesAtStart(islandOf(lone), 1, true)).toContain('home 1');          // the next ones in its own house
    expect(problems(withGoal(lone, goal('together', { place: 'home 1' })))).toEqual(['They all start a life at the home 1 already, so choose another place.']);
    expect(problems(withGoal({ ...lone, resetEveryHours: null }, goal('together', { place: 'home 1' })))).toEqual([]);   // one life only
    expect(newGoal('together', lone).place).not.toBe('home 1');
    // Two agents start their later lives in two houses: no one house holds them both.
    expect(problems(withGoal({ ...two(), resetEveryHours: 2 }, goal('together', { place: 'home 1' })))).toEqual([]);
  });

  it('trees: greyed, with the reason, when a life is no longer than a sapling takes to grow (one island day)', () => {
    const at = (patch: Partial<RunConfig>): RunConfig => ({ ...two(), ...patch });
    expect(goalBlocked(at({ dayLengthMinutes: 60, resetEveryHours: 2 }), 'trees')).toBeNull();
    expect(goalBlocked(at({ dayLengthMinutes: 60, resetEveryHours: 1 }), 'trees')).not.toBeNull();   // it would grow only as the life ends
    expect(goalBlocked(at({ dayLengthMinutes: 60, resetEveryHours: 0.25 }), 'trees'))
      .toBe('A tree takes an island day to grow (1 hour of the run with this day length), so a life here is too short.');
    expect(goalBlocked(at({ dayLengthMinutes: 1440, lengthHours: 8, resetEveryHours: null }), 'trees'))
      .toBe('A tree takes an island day to grow (24 hours of the run with this day length), so a life here is too short.');
    expect(goalBlocked(at({ dayLengthMinutes: 30, lengthHours: null, resetEveryHours: null }), 'trees')).toBeNull();
    expect(goalAvailable(at({ resetEveryHours: 0.25 }), 'trees')).toBe(false);
    expect(problems(withGoal(at({ resetEveryHours: 0.25 }), goal('trees', { n: 1 }))))
      .toEqual(['This goal can\'t be reached in this run. A tree takes an island day to grow (1 hour of the run with this day length), so a life here is too short.']);
    const w = fullWorld(1);
    expect(goalBlocked(two({ ...w, toolsOff: ['plant_tree'] }), 'trees')).toBe('Needs the plant_tree tool switched on.');
  });

  it('coins: greyed when belongings are kept across resets with Money on, as a later life could start already reached (Ruling JT)', () => {
    const kept = (resetEveryHours: number | null): RunConfig => ({ ...two(), resetEveryHours, keepAcrossResets: { islandChanges: true, belongings: true } });
    expect(goalBlocked(kept(2), 'coins')).toBe('With belongings kept across resets, a life can start with the coins of the one before, so it could start already reached.');
    expect(goalBlocked(kept(null), 'coins')).toBeNull();                   // no resets: there is no later life
    expect(goalBlocked({ ...kept(2), keepAcrossResets: { islandChanges: true, belongings: false } }, 'coins')).toBeNull();
    expect(problems(withGoal(kept(2), goal('coins', { n: 300 })))).toEqual([
      'This goal can\'t be reached in this run. With belongings kept across resets, a life can start with the coins of the one before, so it could start already reached.',
    ]);
  });

  it('a goal whose tool is switched off says which tool, not the setting that is on', () => {
    const w = fullWorld(1);
    expect(goalBlocked(two({ ...w, toolsOff: ['build'] }), 'tower')).toBe('Needs the build tool switched on.');
    expect(goalBlocked(two({ ...w, abilities: { ...w.abilities, buildCraft: false } }), 'tower')).toBe('Needs building and crafting switched on.');
    expect(goalBlocked(two({ ...w, toolsOff: ['craft'] }), 'crafts')).toBe('Needs the craft tool switched on.');
    expect(goalBlocked(two({ ...w, toolsOff: ['fish'] }), 'fish')).toBe('Needs the fish tool switched on.');
    expect(goalBlocked(two({ ...w, vitals: { hunger: false, thirst: false, sleep: false, health: false } }), 'fish'))
      .toBe('Needs at least one vital: the fish tool needs one.');
    expect(goalBlocked(two({ ...w, toolsOff: ['create_event'] }), 'gathering')).toBe('Needs the create_event tool switched on.');
    expect(goalBlocked(one(), 'gathering')).toBe('Needs more than one agent.');
  });

  it('the reason a goal is greyed is its needs line, for every goal the setup can not support', () => {
    expect(goalBlocked(one(), 'no_crime')).toBe('Needs more than one agent.');
    expect(goalBlocked(two(), 'no_crime')).toBeNull();
    for (const id of GOAL_IDS) expect(goalBlocked(two(), id), id).toBeNull();
  });
});

describe('the goal paragraph (Ruling IN)', () => {
  it('is the exact sentence, and nothing with no goal', () => {
    expect(goalParagraph(withGoal(two(), null))).toBeNull();
    expect(goalParagraph(withGoal(two(), goal('fish', { n: 2 })))).toBe('Your shared goal: catch 2 fish between you. You are all working on it together.');
  });

  // Ruling NT (Task 4.12): on the island clock, in the lives paragraph's words (resetPeriodText, Ruling NQ), so a run with a
  // goal and resets says its period in one unit.
  it('with resets, says how often the island starts again on the island clock, as the lives paragraph does', () => {
    const at = (h: number, day: RunConfig['dayLengthMinutes'] = 60) =>
      goalParagraph({ ...withGoal(two(), goal('survive')), resetEveryHours: h, dayLengthMinutes: day });
    expect(at(2)).toBe('Your shared goal: everyone survives. You are all working on it together. The island starts again every 2 island days, and the goal starts again with it.');
    expect(at(1)).toMatch(/ every island day, /);
    expect(at(0.25)).toMatch(/ every 6 island hours, /);
    expect(at(0.25, 30)).toMatch(/ every 12 island hours, /);
    expect(at(1.5)).toMatch(/ every 36 island hours, /);
    expect(at(0.25, 1440)).toMatch(/ every 15 island minutes, /);
    for (const h of [2, 1, 0.25, 1.5]) expect(at(h)).not.toContain('of the run');
  });

  it('an older run keeps its words: every N hours of the run (R-OF8)', () => {
    const at = (h: number, rulesVersion: number) =>
      goalParagraph({ ...withGoal(two(), goal('survive')), resetEveryHours: h, dayLengthMinutes: 60, rulesVersion });
    expect(at(2, 3)).toBe('Your shared goal: everyone survives. You are all working on it together. The island starts again every 2 hours of the run, and the goal starts again with it.');
    expect(at(0.25, 1)).toMatch(/ every 0\.25 hours of the run, /);
    expect(at(1.5, 2)).toMatch(/ every 1\.5 hours of the run, /);
    expect(at(1, 3)).toMatch(/ every 1 hour of the run, /);
    expect(at(2, 4)).toMatch(/ every 2 island days, /);
  });
});

describe('the feed line', () => {
  it('names the goal and how far into the life it came', () => {
    expect(goalReachedLine(goal('tower', { n: 3 }), 4320)).toBe('Goal reached: build a tower at least 3 m tall (1 h 12 min into this life).');
    expect(goalReachedLine(goal('together', { place: 'meadow' }), 45)).toBe('Goal reached: everyone together at the meadow (45 s into this life).');
  });
});

describe('which goals a run can support (spec §16.1 "Needs", and the tool each needs on)', () => {
  const avail = (cfg: RunConfig): GoalId[] => GOAL_IDS.filter((id) => goalAvailable(cfg, id));

  it('every goal on the Full island with two agents', () => {
    expect(avail(two())).toEqual(GOAL_IDS);
  });

  it('the Classic island alone: no building, money, fish, trees (a batch tool, off there), gathering, vitals or crime', () => {
    expect(avail(one(classicWorld(1)))).toEqual(['together', 'custom']);
  });

  it('follows the settings and the tools switched off', () => {
    const w = fullWorld(1);
    expect(goalAvailable(two({ ...w, abilities: { ...w.abilities, buildCraft: false } }), 'tower')).toBe(false);
    expect(goalAvailable(two({ ...w, abilities: { ...w.abilities, buildCraft: false } }), 'crafts')).toBe(false);
    expect(goalAvailable(two({ ...w, toolsOff: ['build'] }), 'tower')).toBe(false);
    expect(goalAvailable(two({ ...w, toolsOff: ['craft'] }), 'crafts')).toBe(false);
    expect(goalAvailable(two({ ...w, money: false, places: { ...w.places, market: false } }), 'coins')).toBe(false);
    expect(goalAvailable(two({ ...w, toolsOff: ['fish'] }), 'fish')).toBe(false);
    expect(goalAvailable(two({ ...w, vitals: { hunger: false, thirst: false, sleep: false, health: false } }), 'fish')).toBe(false);
    expect(goalAvailable(two({ ...w, toolsOff: ['plant_tree'] }), 'trees')).toBe(false);
    expect(goalAvailable(two({ ...w, toolsOff: ['create_event'] }), 'gathering')).toBe(false);
    expect(goalAvailable(one(), 'gathering')).toBe(false);
    expect(goalAvailable(one(), 'no_crime')).toBe(false);
    const still = { ...w, vitals: { hunger: false, thirst: false, sleep: false, health: false } };
    expect(goalAvailable(two(still), 'survive')).toBe(false);
    expect(goalAvailable(two({ ...still, events: { ...still.events, zombies: true } }), 'survive')).toBe(true);
    expect(goalAvailable(two({ ...still, vitals: { ...still.vitals, sleep: true } }), 'survive')).toBe(true);
  });

  it('a goal the settings can not support says why, as the Tools step does', () => {
    for (const g of GOALS) expect(g.needs === null).toBe(g.id === 'together' || g.id === 'custom');
    expect(goalDef('coins').needs).toBe('Needs money.');
  });
});

describe('a setup with a goal is checked (validateRunConfig)', () => {
  it('no goal and a good goal raise nothing', () => {
    expect(problems(withGoal(two(), null))).toEqual([]);
    expect(problems(withGoal(two(), goal('fish', { n: 3 })))).toEqual([]);
    expect(problems(withGoal(two(), goal('together', { place: 'pier' })))).toEqual([]);
    expect(problems(withGoal(two(), goal('custom', { text: 'Be kind.' })))).toEqual([]);
  });

  it('keeps each number in its range, and whole', () => {
    const bad = (id: GoalId, n: number | null) => problems(withGoal(two(), goal(id, { n })));
    expect(bad('tower', 0)).toEqual(['Choose a number from 1 to 10 for the goal.']);
    expect(bad('tower', 11)).toEqual(['Choose a number from 1 to 10 for the goal.']);
    expect(bad('tower', 2.5)).toEqual(['Choose a number from 1 to 10 for the goal.']);
    expect(bad('tower', null)).toEqual(['Choose a number from 1 to 10 for the goal.']);
    expect(bad('coins', 9)).toEqual(['Choose a number from 10 to 500 for the goal.']);
    expect(bad('coins', 500)).toEqual([]);
    expect(bad('fish', 31)).toEqual(['Choose a number from 1 to 30 for the goal.']);
    expect(bad('crafts', 30)).toEqual([]);
    expect(bad('trees', 11)).toEqual(['Choose a number from 1 to 10 for the goal.']);
  });

  it('a gathering place must be one of the island\'s places', () => {
    expect(problems(withGoal(two(), goal('together', { place: null })))).toEqual(['Choose a place on this island for the goal.']);
    expect(problems(withGoal(two(), goal('together', { place: 'the moon' })))).toEqual(['Choose a place on this island for the goal.']);
    expect(problems(withGoal(two(classicWorld(1)), goal('together', { place: 'pier' })))).toEqual(['Choose a place on this island for the goal.']);
    expect(problems(withGoal(two(bigWorld(1)), goal('together', { place: 'town hall' })))).toEqual([]);
    const w = fullWorld(1);
    expect(problems(withGoal(two({ ...w, places: { ...w.places, onsen: false } }), goal('together', { place: 'onsen' }))))
      .toEqual(['Choose a place on this island for the goal.']);
  });

  it('your own goal needs 1 to 200 characters', () => {
    expect(problems(withGoal(two(), goal('custom', { text: '   ' })))).toEqual(['Write your own goal, or choose another.']);
    expect(problems(withGoal(two(), goal('custom', { text: null })))).toEqual(['Write your own goal, or choose another.']);
    // Only full stops or marks: what every agent would be told is empty once its last full stops go (agents-shared M1).
    for (const text of ['...', '!?', ' . ']) expect(problems(withGoal(two(), goal('custom', { text }))), text).toEqual(['Write your own goal, or choose another.']);
    expect(problems(withGoal(two(), goal('custom', { text: 'Build a raft.' })))).toEqual([]);
    expect(problems(withGoal(two(), goal('custom', { text: 'x'.repeat(200) })))).toEqual([]);
    expect(problems(withGoal(two(), goal('custom', { text: 'x'.repeat(201) })))).toEqual(['Keep your own goal to 200 characters or fewer.']);
  });

  it('a goal the run can not support is refused, with the reason', () => {
    expect(problems(withGoal(one(), goal('no_crime')))).toEqual(['This goal can\'t be reached in this run. Needs more than one agent.']);
    expect(problems(withGoal(two(classicWorld(1)), goal('coins', { n: 50 })))).toEqual(['This goal can\'t be reached in this run. Needs money.']);
  });

  it('an unknown goal is refused', () => {
    expect(problems(withGoal(two(), { id: 'moon' as GoalId, n: null, place: null, text: null }))).toEqual(['Choose a goal from the list.']);
  });
});

describe('a saved goal (normalizeRunConfig)', () => {
  it('a run saved before goals has none, so it resumes unchanged', () => {
    const old = two() as Partial<RunConfig>;
    delete old.goal;
    expect(normalizeRunConfig(old as RunConfig).goal).toBeNull();
  });

  it('an odd goal reads as none, and a good one is kept with its words cleaned like owner text', () => {
    expect(normalizeGoal(undefined)).toBeNull();
    expect(normalizeGoal('fish')).toBeNull();
    expect(normalizeGoal({ id: 'moon' })).toBeNull();
    expect(normalizeGoal({ id: 'fish', n: 3 })).toEqual(goal('fish', { n: 3 }));
    expect(normalizeGoal({ id: 'together', n: 'x', place: 'pier' })).toEqual(goal('together', { place: 'pier' }));
    expect(normalizeGoal({ id: 'custom', text: 'Be "kind"\nto\u0007 all' })).toEqual(goal('custom', { text: "Be 'kind' to all" }));
    expect(normalizeGoal({ id: 'custom', text: 'y'.repeat(250) })!.text).toHaveLength(200);
    expect(normalizeRunConfig(withGoal(two(), goal('coins', { n: 40 }))).goal).toEqual(goal('coins', { n: 40 }));
  });

  it('a new run has no goal', () => {
    expect(defaultRunConfig(fullWorld(1)).goal).toBeNull();
  });
});

describe("a version-2 island's houses and square are its places (Task 3.2, P1)", () => {
  it("lists a version-2 island's own houses and square among its places", { timeout: 30_000 }, () => {
    const w = { ...fullWorld(1), homes: 3 };
    const names = placeNames(w);
    expect(names).toEqual(expect.arrayContaining(['home 1', 'home 2', 'home 3', 'village square']));
    expect(names).not.toContain('home 4');
    expect(names).toEqual(generateWorld(w).places.map((p) => p.name).filter((n) => n !== 'police post'));
    expect(placeNames({ ...w, worldgenVersion: 1 }).filter((n) => n.startsWith('home') || n === 'village square')).toEqual([]);
  });

  it('the setup has one house per agent: a meeting at a house nobody will have is refused', () => {
    expect(runPlaceNames(two()).filter((n) => n.startsWith('home '))).toEqual(['home 1', 'home 2']);
    expect(problems(withGoal(two(), goal('together', { place: 'home 2' })))).toEqual([]);
    expect(problems(withGoal(two(), goal('together', { place: 'home 3' })))).toEqual(['Choose a place on this island for the goal.']);
  });
});
