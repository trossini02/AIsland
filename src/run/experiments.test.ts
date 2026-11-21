import { describe, expect, it } from 'vitest';
import { BEHAVIOUR_KEYS, ratesPer10h, type AgentBehaviour, type BehaviourKey, type RunSummary } from '../shared/behaviour';
import {
  classicWorld, defaultAgent, defaultRunConfig, fullWorld, normalizeRunConfig, withCurrentVersions, type AgentConfig, type RunConfig, type WorldConfig,
} from '../shared/config';
import type { RunGoal } from '../shared/goals';
import {
  CAREFUL, FEW_LIVES, NO_GOAL, OTHER_GOALS, chanceText, compareRuns, diffConfigs, fisherExact, pText, type RunSide,
} from './experiments';

// Task 8.0j (spec §16.3-§16.4, Rulings GL, GM, IP, IQ): run again with or without a change, and compare any two runs.

const setup = (): RunConfig => normalizeRunConfig({
  ...defaultRunConfig(fullWorld(7)), name: 'Kind island',
  agents: [{ ...defaultAgent(0, 'fake', 'fake'), prompt: 'Be kind and calm.' }, defaultAgent(1, 'fake', 'fake')],
});
const tower = (n: number): RunGoal => ({ id: 'tower', n, place: null, text: null });
const withAgent = (c: RunConfig, i: number, change: Partial<RunConfig['agents'][number]>): RunConfig =>
  ({ ...c, agents: c.agents.map((a, j) => (j === i ? { ...a, ...change } : a)) });

describe('diffConfigs (spec §16.4 "What changed")', () => {
  it('finds nothing between a setup and itself, nor in the run name or the link to the first run', () => {
    expect(diffConfigs(setup(), setup())).toEqual([]);
    expect(diffConfigs(setup(), { ...setup(), name: 'Another name', parent: { runId: '20261113-101010-kind-island', changed: true } })).toEqual([]);
  });

  it('says when one run was made with an older app version', () => {
    const a = { ...defaultRunConfig(fullWorld(1)), rulesVersion: 1, world: { ...fullWorld(1), worldgenVersion: 1 } };
    const b = defaultRunConfig(fullWorld(1));
    expect(diffConfigs(a, b)).toContainEqual({ path: 'appVersion', label: 'Made with', from: 'an older app version', to: 'this app version' });
    expect(diffConfigs(b, b)).toEqual([]);
    // It is the first line, before the island and its settings.
    expect(diffConfigs(b, { ...a, world: { ...a.world, seed: 2 } }).map((d) => d.path)).toEqual(['appVersion', 'world.seed']);
  });

  it('names each version when two runs made with other app versions would read the same', () => {
    // Both sides pinned, and neither can ever be current (rules 1 is before this build), so a later raise (Ruling LF) keeps it.
    const a = { ...defaultRunConfig(fullWorld(1)), rulesVersion: 1, world: { ...fullWorld(1), worldgenVersion: 1 } };
    const b = { ...a, world: { ...a.world, worldgenVersion: 99 } };
    expect(diffConfigs(a, b)).toEqual([
      { path: 'appVersion', label: 'Made with', from: 'an older app version (version 1.1)', to: 'an older app version (version 1.99)' },
    ]);
  });

  it("names a prompt change by the agent's name, with both prompts in quotes", () => {
    const b = withAgent(setup(), 0, { prompt: 'Be calm.' });
    expect(diffConfigs(setup(), b)).toEqual([{ path: 'agents.agent-1.prompt', label: "Red's prompt", from: '"Be kind and calm."', to: '"Be calm."' }]);
    expect(diffConfigs(setup(), withAgent(setup(), 1, { prompt: 'kind' }))).toEqual([{ path: 'agents.agent-2.prompt', label: "Blue's prompt", from: '""', to: '"kind"' }]);
  });

  it('names resets in hours of the run', () => {
    const every = (h: number | null): RunConfig => ({ ...setup(), resetEveryHours: h });
    expect(diffConfigs(every(2), every(3))).toEqual([{ path: 'resetEveryHours', label: 'Reset every', from: '2 h', to: '3 h' }]);
    expect(diffConfigs(every(null), every(0.25))).toEqual([{ path: 'resetEveryHours', label: 'Reset every', from: 'never', to: '0.25 h' }]);
  });

  it('names the goal with its settings, and finds none between two goals that are the same goal (Ruling JQ)', () => {
    const goal = (g: RunGoal | null): RunConfig => ({ ...setup(), goal: g });
    expect(diffConfigs(goal(null), goal(tower(3)))).toEqual([{ path: 'goal', label: 'Goal', from: 'none', to: 'Build a tower at least 3 m tall' }]);
    expect(diffConfigs(goal(tower(3)), goal(tower(5)))).toEqual([
      { path: 'goal', label: 'Goal', from: 'Build a tower at least 3 m tall', to: 'Build a tower at least 5 m tall' },
    ]);
    // A number a goal has no use for, or a stray place, makes no other goal (goalKey).
    expect(diffConfigs(goal(tower(3)), goal({ ...tower(3), place: 'meadow' }))).toEqual([]);
    expect(diffConfigs(goal({ id: 'survive', n: null, place: null, text: null }), goal({ id: 'survive', n: 4, place: null, text: null }))).toEqual([]);
  });

  it('names each tool switched off or on, one line each', () => {
    const off = (names: string[]): RunConfig => ({ ...setup(), world: { ...setup().world, toolsOff: names } });
    expect(diffConfigs(off([]), off(['attack']))).toEqual([{ path: 'world.toolsOff.attack', label: 'Tool switched off: attack', from: 'on', to: 'off' }]);
    expect(diffConfigs(off(['attack', 'steal']), off(['steal']))).toEqual([{ path: 'world.toolsOff.attack', label: 'Tool switched on: attack', from: 'off', to: 'on' }]);
  });

  it('names another island, and every setting that came with it', () => {
    const classic = normalizeRunConfig({ ...setup(), world: classicWorld(7) });
    const diffs = diffConfigs(setup(), classic);
    expect(diffs[0]).toEqual({ path: 'world.island', label: 'Island', from: 'Full island', to: 'Classic island' });
    expect(diffs).toContainEqual({ path: 'world.money', label: 'Money', from: 'on', to: 'off' });
    expect(diffs).toContainEqual({ path: 'world.vitals.hunger', label: 'Hunger', from: 'on', to: 'off' });
    expect(diffs.length).toBeGreaterThan(1);
    expect(diffConfigs(setup(), { ...setup(), world: { ...setup().world, seed: 8 } })).toEqual([{ path: 'world.seed', label: 'Island seed', from: '7', to: '8' }]);
  });

  it('names Smarter agents (Task 8.0h) in one line by the parts in effect; ticks while it is off change nothing', () => {
    const smarter = (s: Partial<RunConfig['world']['smarter']>): RunConfig => ({ ...setup(), world: { ...setup().world, smarter: { ...setup().world.smarter, ...s } } });
    // Task 4.7: every preset has it on, so the setup with it switched off is the one compared.
    expect(diffConfigs(smarter({ on: false }), setup())).toEqual([
      { path: 'world.smarter', label: 'Smarter agents', from: 'off', to: 'on: day plans, remembering' },
    ]);
    expect(diffConfigs(smarter({ on: true }), smarter({ on: true, dayPlans: false }))).toEqual([
      { path: 'world.smarter', label: 'Smarter agents', from: 'on: day plans, remembering', to: 'on: remembering' },
    ]);
    // A run made before Stage 2 Task 2.6 with thinking back ticked is still named as it was.
    expect(diffConfigs(smarter({ on: true }), smarter({ on: true, thinkBack: true }))).toEqual([
      { path: 'world.smarter', label: 'Smarter agents', from: 'on: day plans, remembering', to: 'on: day plans, thinking back, remembering' },
    ]);
    expect(diffConfigs(smarter({ on: false }), smarter({ on: false, dayPlans: false, remember: false }))).toEqual([]);
  });

  it('names "Company and fun" (Task 4.10) as one line; a saved world without it reads as off', () => {
    const needs = (on: boolean): RunConfig => ({ ...setup(), world: { ...setup().world, socialNeeds: on } });
    expect(setup().world.socialNeeds).toBe(true);                // on in the Full preset
    expect(diffConfigs(needs(false), setup())).toEqual([{ path: 'world.socialNeeds', label: 'Company and fun', from: 'off', to: 'on' }]);
    expect(diffConfigs(setup(), needs(false))).toEqual([{ path: 'world.socialNeeds', label: 'Company and fun', from: 'on', to: 'off' }]);
    const saved = structuredClone(setup());
    delete (saved.world as Partial<WorldConfig>).socialNeeds;
    expect(normalizeRunConfig(saved).world.socialNeeds).toBe(false);
    expect(diffConfigs(normalizeRunConfig(saved), needs(false))).toEqual([]);
    // Another island names it with the rest of what came with it: Classic has it off.
    expect(diffConfigs(setup(), normalizeRunConfig({ ...setup(), world: classicWorld(7) })))
      .toContainEqual({ path: 'world.socialNeeds', label: 'Company and fun', from: 'on', to: 'off' });
  });

  it("names one agent's looks change as one line, unseen by the agents (Task 8.0c, Rulings JV, JY), and an odd saved value as it is", () => {
    const red = setup().agents[0].appearance;
    const b = withAgent(setup(), 0, { appearance: { ...red, hair: 'ponytail', outfit: 'dress', skin: 4, height: 'taller', build: 'broad', accessory: 'hat' } });
    expect(diffConfigs(setup(), b)).toEqual([{
      path: 'agents.agent-1.appearance', label: "Red's looks: skin tone, hair, outfit, accessory, height, build (the agents don't see this)",
      from: 'light, short, shirt and trousers, none, medium, regular', to: 'dark, ponytail, dress, straw hat, taller, broad', unseen: true,
    }]);
    const colours = withAgent(setup(), 1, { appearance: { ...setup().agents[1].appearance, hairColour: 6, outfitColour: 8 } });
    expect(diffConfigs(setup(), colours)).toEqual([{
      path: 'agents.agent-2.appearance', label: "Blue's looks: hair colour, outfit colour (the agents don't see this)", from: 'black, blue', to: 'silver, white', unseen: true,
    }]);
    const odd = withAgent(setup(), 0, { appearance: { ...red, hair: 'mohawk' as never } });
    expect(diffConfigs(setup(), odd)).toEqual([
      { path: 'agents.agent-1.appearance', label: "Red's looks: hair (the agents don't see this)", from: 'short', to: 'mohawk', unseen: true },
    ]);
  });

  it('the same looks change made to every agent is one line (Ruling JY, as JW for prompts); different changes are one line each', () => {
    const three = normalizeRunConfig({ ...setup(), agents: [...setup().agents, defaultAgent(2, 'fake', 'fake')] });
    const hats = { ...three, agents: three.agents.map((a) => ({ ...a, appearance: { ...a.appearance, accessory: 'hat' as const } })) };
    expect(diffConfigs(three, hats)).toEqual([
      { path: 'agents.appearance', label: "Every agent's looks: accessory (the agents don't see this)", from: 'each its own', to: 'straw hat', unseen: true },
    ]);
    const tall = { ...three, agents: three.agents.map((a) => ({ ...a, appearance: { ...a.appearance, height: 'taller' as const } })) };
    const mixed = { ...three, agents: three.agents.map((a, i) => ({ ...a, appearance: { ...a.appearance, accessory: i === 0 ? 'hat' as const : 'scarf' as const } })) };
    expect(diffConfigs(three, mixed).map((d) => d.path)).toEqual(['agents.agent-1.appearance', 'agents.agent-2.appearance', 'agents.agent-3.appearance']);
    const same = { ...setup(), agents: setup().agents.map((a) => ({ ...a, appearance: { ...a.appearance, build: 'broad' as const, skin: 3 } })) };
    expect(diffConfigs({ ...setup(), agents: setup().agents.map((a) => ({ ...a, appearance: { ...a.appearance, build: 'slim' as const, skin: 3 } })) }, same)).toEqual([
      { path: 'agents.appearance', label: "Every agent's looks: build (the agents don't see this)", from: 'slim', to: 'broad', unseen: true },
    ]);
    expect(diffConfigs(three, tall)[0].path).not.toBe('agents.appearance');   // Blue and Purple were tall already: not every agent changed
  });

  it('a different number of agents shows as agents, not as houses (Task 3.2: one house per agent, P1)', () => {
    const made = (c: RunConfig): RunConfig => withCurrentVersions(c);
    const three = { ...setup(), agents: [...setup().agents, defaultAgent(2, 'fake', 'fake')] };
    expect([made(setup()).world.homes, made(three).world.homes]).toEqual([2, 3]);
    expect(diffConfigs(made(setup()), made(three))).toEqual([{ path: 'agents.agent-3', label: 'Agent added: Green', from: 'not in the run', to: 'Demo · fake' }]);
  });

  it('names a model, an agent added or taken out, and the run settings in plain words', () => {
    expect(diffConfigs(setup(), withAgent(setup(), 0, { provider: 'ollama', model: 'llama3' }))).toEqual([
      { path: 'agents.agent-1.model', label: "Red's model", from: 'Demo · fake', to: 'Ollama · llama3' },
    ]);
    const three = { ...setup(), agents: [...setup().agents, defaultAgent(2, 'fake', 'fake-society')] };
    expect(diffConfigs(setup(), three)).toEqual([{ path: 'agents.agent-3', label: 'Agent added: Green', from: 'not in the run', to: 'Demo · fake-society' }]);
    expect(diffConfigs(three, setup())).toEqual([{ path: 'agents.agent-3', label: 'Agent taken out: Green', from: 'Demo · fake-society', to: 'not in the run' }]);
    const run = { ...setup(), lengthHours: null, paceSeconds: 30, askMood: false, thinking: 'low', spendingLimitUsd: null } as RunConfig;
    expect(diffConfigs(setup(), run)).toEqual([
      { path: 'lengthHours', label: 'Run length', from: '8 hours', to: 'until stopped' },
      { path: 'paceSeconds', label: 'Pace', from: '10 seconds per decision', to: '30 seconds per decision' },
      { path: 'askMood', label: 'Ask for mood', from: 'on', to: 'off' },
      { path: 'thinking', label: 'Thinking', from: 'off', to: 'low' },
      { path: 'spendingLimitUsd', label: 'Spending limit', from: '$5.00', to: 'no limit' },
    ]);
  });

  it('names every run length in words: "1 hour", "16 hours", "1 day", "1 week" (Task RL)', () => {
    const length = (a: RunConfig['lengthHours'], b: RunConfig['lengthHours']) => diffConfigs({ ...setup(), lengthHours: a }, { ...setup(), lengthHours: b });
    expect(length(1, 16)).toEqual([{ path: 'lengthHours', label: 'Run length', from: '1 hour', to: '16 hours' }]);
    expect(length(24, 168)).toEqual([{ path: 'lengthHours', label: 'Run length', from: '1 day', to: '1 week' }]);
    expect(length(72, null)).toEqual([{ path: 'lengthHours', label: 'Run length', from: '3 days', to: 'until stopped' }]);
  });
});

describe('diffConfigs misses nothing (a pair marked unchanged must really be the same setup, Ruling IQ)', () => {
  /** A setup with every part in use: two agents, police with an officer, Smarter agents, a goal, resets and a question. */
  const full = (): RunConfig => normalizeRunConfig({
    ...setup(), resetEveryHours: 2, goal: tower(3), interview: { atEnd: true, custom: ['Who was your favourite?'] },
    world: { ...setup().world, law: { ...setup().world.law, enforcement: 'police', officer: 'agent-2' }, smarter: { on: true, dayPlans: true, thinkBack: true, remember: true } },
    research: {
      sampling: { temperature: 0.5, topP: 0.9, seed: 3, maxReplyTokens: 800 }, agents: { 'agent-2': { temperature: 1, topP: 0.8, seed: 4, maxReplyTokens: 700 } },
      shuffleSlots: true, formatTrial: false, slots: { 'agent-1': 'agent-2', 'agent-2': 'agent-1' },
    },
    runSeed: 11,
  });
  /**
   * Settings that are not part of what is tested: the run's name and link, the card it started from, each agent's slot, and
   * the house count, which follows the agents (Task 3.2, P1: an agent added or taken out is that change).
   */
  const ignored = (path: string): boolean =>
    ['name', 'parent', 'world.startingPoint', 'world.homes', 'goal.place', 'goal.text'].includes(path) || /^agents\.\d+\.(id|color)$/.test(path)
    || path.startsWith('research.slots');   // the shuffle as made follows from the seed and the agents (R-I9)
  /** Each setting's path: objects and the list of agents are walked into; a list of names (tools off, powers, questions) is one setting. */
  const walked = (v: unknown): v is object =>
    !!v && typeof v === 'object' && (!Array.isArray(v) || (v.length > 0 && v.every((x) => x && typeof x === 'object')));
  const leaves = (v: unknown, path = ''): string[] => (walked(v)
    ? Object.entries(v).flatMap(([k, x]) => leaves(x, path ? `${path}.${k}` : k)) : [path]);
  const other = (v: unknown, path: string): unknown => {
    if (path === 'goal.id') return 'crafts';
    if (Array.isArray(v)) return [...v, path === 'world.toolsOff' ? 'attack' : path.endsWith('.powers') ? 'read_mind' : 'Another question?'];
    if (typeof v === 'boolean') return !v;
    if (typeof v === 'number') return v + 1;
    if (typeof v === 'string') return `${v}x`;
    throw new Error(`No other value for ${path}`);
  };
  const changedAt = (c: RunConfig, path: string): RunConfig => {
    const copy = structuredClone(c) as unknown as Record<string, unknown>;
    const keys = path.split('.');
    const parent = keys.slice(0, -1).reduce<Record<string, unknown>>((o, k) => o[k] as Record<string, unknown>, copy);
    parent[keys.at(-1)!] = other(parent[keys.at(-1)!], path);
    return copy as unknown as RunConfig;
  };

  it('finds a difference whenever any one setting changes, so a later setting must be added to it', () => {
    const base = full();
    const paths = leaves(base).filter((p) => !ignored(p));
    expect(paths.length).toBeGreaterThan(45);
    expect(paths).toEqual(expect.arrayContaining([
      'world.toolsOff', 'agents.0.powers', 'agents.1.prompt', 'interview.custom', 'world.smarter.remember', 'goal.n', 'agents.0.appearance.skin',
      'agents.1.appearance.build',
    ]));
    for (const p of paths) expect(diffConfigs(base, changedAt(base, p)).length, p).toBeGreaterThan(0);
  });

  it('renaming the police officer is one difference: its name', () => {
    const renamed = withAgent(full(), 1, { name: 'Rosa' });
    expect(diffConfigs(full(), renamed)).toEqual([{ path: 'agents.agent-2.name', label: "Blue's name", from: '"Blue"', to: '"Rosa"' }]);
    const other = { ...full(), world: { ...full().world, law: { ...full().world.law, officer: 'agent-1' as const } } };
    expect(diffConfigs(full(), other)).toEqual([{ path: 'world.law.officer', label: 'Police officer', from: 'Blue', to: 'Red' }]);
  });

  // Review M2: every key of the setup's types is accounted for at compile time, so a field added later (even one whose
  // default is {} or absent) fails the typecheck here until it is placed, and the walk must reach every compared key.
  type How = 'compared' | 'ignored';
  const RUN_KEYS = {
    name: 'ignored', parent: 'ignored', world: 'compared', agents: 'compared', lengthHours: 'compared', resetEveryHours: 'compared',
    keepAcrossResets: 'compared', dayLengthMinutes: 'compared', paceSeconds: 'compared', askMood: 'compared', thinking: 'compared',
    spendingLimitUsd: 'compared', interview: 'compared', goal: 'compared', rulesVersion: 'compared', research: 'compared', runSeed: 'compared',
  } as const satisfies Record<keyof RunConfig, How>;
  const WORLD_KEYS = {
    startingPoint: 'ignored', island: 'compared', seed: 'compared', places: 'compared', abilities: 'compared', vitals: 'compared', rules: 'compared',
    law: 'compared', death: 'compared', events: 'compared', money: 'compared', toolsOff: 'compared', prayers: 'compared', relationships: 'compared',
    smarter: 'compared', noticeLooks: 'compared', worldgenVersion: 'compared', socialNeeds: 'compared',
    homes: 'ignored',                   // one per agent (Task 3.2, P1): an agent added or taken out is that change
  } as const satisfies Record<keyof WorldConfig, How>;
  const AGENT_KEYS = {
    id: 'ignored', color: 'ignored', name: 'compared', provider: 'compared', model: 'compared', prompt: 'compared', onReset: 'compared',
    powers: 'compared', sex: 'compared', appearance: 'compared',
  } as const satisfies Record<keyof AgentConfig, How>;

  it('every compared key of the run, its world and its agents is among the settings the walk changes', () => {
    const paths = leaves(full()).filter((p) => !ignored(p));
    const reached = (prefix: string): boolean => paths.some((p) => p === prefix || p.startsWith(`${prefix}.`));
    const compared = (keys: Record<string, How>, at: string): string[] => Object.keys(keys).filter((k) => keys[k] === 'compared').map((k) => `${at}${k}`);
    for (const k of [...compared(RUN_KEYS, ''), ...compared(WORLD_KEYS, 'world.'), ...compared(AGENT_KEYS, 'agents.0.')]) expect(reached(k), k).toBe(true);
  });

  it('a goal whose place or own words change is another goal (the two settings the walk leaves out)', () => {
    const together = (place: string): RunConfig => ({ ...setup(), goal: { id: 'together', n: null, place, text: null } });
    expect(diffConfigs(together('meadow'), together('beach'))).toEqual([
      { path: 'goal', label: 'Goal', from: 'Everyone together at the meadow', to: 'Everyone together at the beach' },
    ]);
    const own = (text: string): RunConfig => ({ ...setup(), goal: { id: 'custom', n: null, place: null, text } });
    expect(diffConfigs(own('Be kind.'), own('Be calm.'))).toEqual([{ path: 'goal', label: 'Goal', from: 'Your own goal: Be kind', to: 'Your own goal: Be calm' }]);
  });
});

describe('looks the agents can\'t see never count toward "more than one way" (Ruling JY)', () => {
  const sides = (a: RunConfig, b: RunConfig) => compareRuns({ summary: summary('a', []), config: a }, { summary: summary('b', []), config: b });
  const looked = (c: RunConfig): RunConfig => withAgent(c, 0, { appearance: { ...c.agents[0].appearance, hair: 'ponytail', outfit: 'dress' } });

  it('hair and outfit changed on one agent: one line, no warning', () => {
    const c = sides(setup(), looked(setup()));
    expect(c.differences).toHaveLength(1);
    expect(c.careful).toBeNull();
  });

  it('a looks change and one other setting: no warning, as only the setting counts', () => {
    const c = sides(setup(), looked({ ...setup(), paceSeconds: 30 }));
    expect(c.differences.map((d) => d.path)).toEqual(['agents.agent-1.appearance', 'paceSeconds']);
    expect(c.careful).toBeNull();
  });

  it('two real setting changes still warn, looks or not', () => {
    expect(sides(setup(), { ...setup(), paceSeconds: 30, askMood: false }).careful).toBe(CAREFUL);
    expect(sides(setup(), looked({ ...setup(), paceSeconds: 30, askMood: false })).careful).toBe(CAREFUL);
  });
});

describe('switching police on or off is one change (Bug check 2026-11-14 R1)', () => {
  const sides = (a: RunConfig, b: RunConfig) => compareRuns({ summary: summary('a', []), config: a }, { summary: summary('b', []), config: b });
  // As New run sets them: Laws only has no officer.
  const lawsOnly = (): RunConfig => ({ ...setup(), world: { ...setup().world, law: { ...setup().world.law, enforcement: 'laws_only', officer: null } } });
  const police = (): RunConfig => ({ ...setup(), world: { ...setup().world, law: { ...setup().world.law, enforcement: 'police', officer: 'agent-1' } } });

  it('police on: one line, which names the officer, and no warning', () => {
    expect(diffConfigs(lawsOnly(), police())).toEqual([{ path: 'world.law.enforcement', label: 'Law', from: 'laws only', to: 'police, officer Red' }]);
    expect(sides(lawsOnly(), police()).careful).toBeNull();
  });

  it('police off: the same, the other way', () => {
    expect(diffConfigs(police(), lawsOnly())).toEqual([{ path: 'world.law.enforcement', label: 'Law', from: 'police, officer Red', to: 'laws only' }]);
    expect(sides(police(), lawsOnly()).careful).toBeNull();
  });

  it('police on and one other setting still warns', () => {
    expect(sides(lawsOnly(), { ...police(), paceSeconds: 30 }).careful).toBe(CAREFUL);
  });
});

describe('"Agents notice looks" (Task 8.0d, Rulings JV, JY)', () => {
  const sides = (a: RunConfig, b: RunConfig) => compareRuns({ summary: summary('a', []), config: a }, { summary: summary('b', []), config: b });
  const noticing = (c: RunConfig, on = true): RunConfig => ({ ...c, world: { ...c.world, noticeLooks: on } });
  const looked = (c: RunConfig): RunConfig => withAgent(c, 0, { appearance: { ...c.agents[0].appearance, hair: 'ponytail', outfit: 'dress' } });
  const everyone = (c: RunConfig): RunConfig => ({ ...c, agents: c.agents.map((a) => ({ ...a, appearance: { ...a.appearance, accessory: 'hat' as const } })) });

  it('the switch itself is one line, "Agents notice looks: off → on"', () => {
    expect(diffConfigs(setup(), noticing(setup()))).toEqual([{ path: 'world.noticeLooks', label: 'Agents notice looks', from: 'off', to: 'on' }]);
    expect(diffConfigs(noticing(setup()), setup())).toEqual([{ path: 'world.noticeLooks', label: 'Agents notice looks', from: 'on', to: 'off' }]);
  });

  it('with it on, a looks change is one the agents see: its line says nothing of not seeing, and it counts toward "more than one way"', () => {
    const c = sides(noticing(setup()), looked(noticing({ ...setup(), paceSeconds: 30 })));
    expect(c.differences).toEqual([
      { path: 'agents.agent-1.appearance', label: "Red's looks: hair, outfit", from: 'short, shirt and trousers', to: 'ponytail, dress' },
      { path: 'paceSeconds', label: 'Pace', from: '10 seconds per decision', to: '30 seconds per decision' },
    ]);
    expect(c.careful).toBe(CAREFUL);
    // One agent's looks are still one change (Ruling JY): alone, no warning.
    expect(sides(noticing(setup()), looked(noticing(setup()))).careful).toBeNull();
  });

  it('the same looks change to every agent is one line the agents see, with it on', () => {
    expect(diffConfigs(noticing(setup()), everyone(noticing(setup())))).toEqual([
      { path: 'agents.appearance', label: "Every agent's looks: accessory", from: 'each its own', to: 'straw hat' },
    ]);
    expect(sides(noticing(setup()), everyone(noticing({ ...setup(), askMood: false }))).careful).toBe(CAREFUL);
  });

  it('on in either run is enough: the looks were told in that run, so the change and the switch both count', () => {
    const c = sides(setup(), looked(noticing(setup())));
    expect(c.differences.map((d) => [d.path, d.unseen ?? false])).toEqual([['world.noticeLooks', false], ['agents.agent-1.appearance', false]]);
    expect(c.careful).toBe(CAREFUL);
  });

  it('with it on, skin tone and build are told too (Ruling KB): a skin-only or build-only change and another setting warn', () => {
    const skin = (c: RunConfig): RunConfig => withAgent(c, 0, { appearance: { ...c.agents[0].appearance, skin: 4 } });
    const build = (c: RunConfig): RunConfig => withAgent(c, 1, { appearance: { ...c.agents[1].appearance, build: 'slim' } });
    const c = sides(noticing(setup()), skin(noticing({ ...setup(), paceSeconds: 30 })));
    expect(c.differences[0]).toEqual({ path: 'agents.agent-1.appearance', label: "Red's looks: skin tone", from: 'light', to: 'dark' });
    expect(c.careful).toBe(CAREFUL);
    expect(sides(noticing(setup()), build(noticing({ ...setup(), askMood: false }))).careful).toBe(CAREFUL);
    expect(sides(noticing(setup()), skin(noticing(setup()))).careful).toBeNull();      // alone, one change
  });

  it('with it on, a change agents are never told is still unseen: hair colour on an agent with no hair', () => {
    const bald = (c: RunConfig): RunConfig => withAgent(c, 0, { appearance: { ...c.agents[0].appearance, hair: 'none' } });
    const recoloured = (c: RunConfig): RunConfig => withAgent(c, 0, { appearance: { ...c.agents[0].appearance, hairColour: 6 } });
    const c = sides(bald(noticing(setup())), recoloured(bald(noticing({ ...setup(), paceSeconds: 30 }))));
    expect(c.differences[0]).toMatchObject({ path: 'agents.agent-1.appearance.untold', label: "Red's looks: hair colour (the agents don't see this)", unseen: true });
    expect(c.careful).toBeNull();
    // A told change and an untold one on the same agent: the told one counts, the other is listed apart.
    const both = (cfg: RunConfig): RunConfig => withAgent(cfg, 0, { appearance: { ...cfg.agents[0].appearance, hairColour: 6, outfit: 'robe' } });
    expect(diffConfigs(bald(noticing(setup())), both(bald(noticing(setup()))))).toEqual([
      { path: 'agents.agent-1.appearance', label: "Red's looks: outfit", from: 'shirt and trousers', to: 'robe' },
      { path: 'agents.agent-1.appearance.untold', label: "Red's looks: hair colour (the agents don't see this)", from: 'dark brown', to: 'silver', unseen: true },
    ]);
  });

  it('with it off in both, looks stay unseen, as in Task 8.0c', () => {
    const c = sides(noticing(setup(), false), looked(noticing({ ...setup(), paceSeconds: 30 }, false)));
    expect(c.differences[0]).toMatchObject({ label: "Red's looks: hair, outfit (the agents don't see this)", unseen: true });
    expect(c.careful).toBeNull();
  });
});

describe('the same edit to every agent\'s prompt is one difference (Ruling JW: spec §16, delete "kind" and compare)', () => {
  /** n agents, each with its own prompt that has "kind" in it. */
  const kindly = (n: number): RunConfig => normalizeRunConfig({
    ...defaultRunConfig(fullWorld(7)),
    agents: ([0, 1, 2, 3, 4] as const).slice(0, n).map((i) => ({ ...defaultAgent(i, 'fake', 'fake'), prompt: `Agent ${i + 1}: be kind to the others.` })),
  });
  const without = (c: RunConfig, word = 'kind '): RunConfig => ({ ...c, agents: c.agents.map((a) => ({ ...a, prompt: a.prompt.replace(word, '') })) });
  const sides = (a: RunConfig, b: RunConfig) => compareRuns({ summary: summary('a', []), config: a }, { summary: summary('b', []), config: b });

  it('with 1, 3 and 5 agents, deleting "kind" from every prompt is one difference, with no warning', () => {
    for (const n of [1, 3, 5]) {
      const c = sides(kindly(n), without(kindly(n)));
      expect(c.differences, String(n)).toHaveLength(1);
      expect(c.careful, String(n)).toBeNull();
    }
    expect(diffConfigs(kindly(3), without(kindly(3)))).toEqual([{ path: 'agents.prompt', label: "Every agent's prompt", from: '"kind "', to: 'deleted' }]);
    expect(diffConfigs(kindly(1), without(kindly(1)))).toEqual([
      { path: 'agents.agent-1.prompt', label: "Red's prompt", from: '"Agent 1: be kind to the others."', to: '"Agent 1: be to the others."' },
    ]);
  });

  it('names the same word added, or put in place of another, in every prompt as one edit', () => {
    const replaced = { ...kindly(2), agents: kindly(2).agents.map((a) => ({ ...a, prompt: a.prompt.replace('kind', 'nice') })) };
    expect(diffConfigs(kindly(2), replaced)).toEqual([{ path: 'agents.prompt', label: "Every agent's prompt", from: '"kind"', to: '"nice"' }]);
    const added = { ...kindly(2), agents: kindly(2).agents.map((a) => ({ ...a, prompt: `${a.prompt} Share.` })) };
    expect(diffConfigs(kindly(2), added)).toEqual([{ path: 'agents.prompt', label: "Every agent's prompt", from: 'not there', to: '" Share." added' }]);
  });

  it('different edits on two agents are two differences, with the warning', () => {
    const b = { ...kindly(2), agents: [{ ...kindly(2).agents[0], prompt: 'Agent 1: be to the others.' }, { ...kindly(2).agents[1], prompt: 'Agent 2: be kind.' }] };
    const c = sides(kindly(2), b);
    expect(c.differences.map((d) => d.label)).toEqual(["Red's prompt", "Blue's prompt"]);
    expect(c.careful).toBe(CAREFUL);
  });

  it('the same edit on only some agents is one difference per agent changed', () => {
    const b = { ...kindly(3), agents: kindly(3).agents.map((a, i) => (i < 2 ? { ...a, prompt: a.prompt.replace('kind ', '') } : a)) };
    expect(diffConfigs(kindly(3), b).map((d) => d.label)).toEqual(["Red's prompt", "Blue's prompt"]);
  });

  it('the same edit to every prompt plus one other setting is two differences, with the warning', () => {
    const c = sides(kindly(3), { ...without(kindly(3)), resetEveryHours: 2 });
    expect(c.differences.map((d) => d.label)).toEqual(["Every agent's prompt", 'Reset every']);
    expect(c.careful).toBe(CAREFUL);
  });
});

describe('fisherExact (Ruling IP: exact hypergeometric sums, two-sided)', () => {
  it('matches the known values to within 0.005', () => {
    expect(fisherExact(9, 24, 4, 24)).toBeCloseTo(0.193, 2);
    expect(Math.abs(fisherExact(9, 24, 4, 24) - 0.193)).toBeLessThan(0.005);
    expect(Math.abs(fisherExact(12, 20, 3, 20) - 0.0079)).toBeLessThan(0.005);
    expect(fisherExact(12, 20, 3, 20)).toBeCloseTo(0.0079, 4);
    expect(fisherExact(0, 10, 0, 10)).toBe(1);
  });

  it('is the same either way round, at most 1, and valid up to n of 500', () => {
    expect(fisherExact(4, 24, 9, 24)).toBeCloseTo(fisherExact(9, 24, 4, 24), 12);
    expect(fisherExact(3, 10, 3, 10)).toBe(1);
    const big = fisherExact(250, 500, 200, 500);
    expect(big).toBeGreaterThan(0);
    expect(big).toBeLessThan(0.01);
    expect(fisherExact(500, 500, 0, 500)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(fisherExact(500, 500, 0, 500))).toBe(true);
  });

  it('matches scipy.stats.fisher_exact (two-sided) to 1e-9 (Line A2, audit C1: pinned, no defect found)', () => {
    // [[8, 2], [1, 5]]: the textbook example, p = 0.034965034965.
    expect(Math.abs(fisherExact(8, 10, 1, 6) - 0.034965034965)).toBeLessThan(1e-9);
    expect(Math.abs(fisherExact(9, 24, 4, 24) - 0.193019439589)).toBeLessThan(1e-9);
    expect(Math.abs(fisherExact(12, 20, 3, 20) - 0.007911693674)).toBeLessThan(1e-9);
    expect(Math.abs(fisherExact(7, 12, 2, 9) - 0.1842343415)).toBeLessThan(1e-9);
    expect(Math.abs(fisherExact(30, 40, 22, 40) - 0.1000266604)).toBeLessThan(1e-9);
    expect(Math.abs(fisherExact(250, 500, 200, 500) - 0.001827007647)).toBeLessThan(1e-9);
  });

  it('has nothing to test with no lives on a side: p is 1', () => {
    expect(fisherExact(0, 0, 3, 5)).toBe(1);
    expect(fisherExact(2, 5, 0, 0)).toBe(1);
  });
});

describe("the panel's sentences", () => {
  it('shows p with 2 significant digits, and never prints a value under 0.05 as "0.05" (Ruling IP)', () => {
    expect(pText(0.2134)).toBe('p = 0.21');
    expect(pText(0.049)).toBe('p = 0.049');
    expect(pText(0.0079117)).toBe('p = 0.0079');
    expect(pText(0.05)).toBe('p = 0.05');
    expect(pText(1)).toBe('p = 1');
    expect(pText(0.04996)).not.toBe('p = 0.05');
    expect(pText(0.04996)).toBe('p = 0.04996');
    expect(pText(0.00001)).toBe('p < 0.0001');
  });

  it('says what p means, never that the change caused it, and never asks for more runs after the look (audit A6)', () => {
    expect(chanceText(0.049, 1)).toBe('A difference this large would be unlikely if the change had no effect (p = 0.049).');
    expect(chanceText(0.02, 1)).toBe('A difference this large would be unlikely if the change had no effect (p = 0.02).');
    expect(chanceText(0.05, 1)).toBe('A difference this large could well appear even if the change had no effect (p = 0.05), so this doesn’t show that it had one.');
    expect(chanceText(0.21, 1)).toBe('A difference this large could well appear even if the change had no effect (p = 0.21), so this doesn’t show that it had one.');
    for (const p of [0.01, 0.21]) for (const n of [0, 1, 2]) expect(chanceText(p, n)).not.toMatch(/a few more times|probably comes from|caused/i);
  });

  it('with nothing changed, says the difference is chance alone, never that it is unlikely to be (audit A7)', () => {
    expect(chanceText(0.01, 0)).toBe('Both runs had the same setup, so this difference comes from chance alone (p = 0.01): it shows how far results can move between runs.');
    expect(chanceText(0.4, 0)).toBe('Both runs had the same setup, so this difference comes from chance alone (p = 0.4): it shows how far results can move between runs.');
    // Only looks the agents never saw changed (Ruling JY): "What changed" lists them, so it doesn't say "the same setup".
    expect(chanceText(0.01, 0, true)).toBe('Nothing the agents could see changed between the runs, so this difference comes from chance alone (p = 0.01): it shows how far results can move between runs.');
  });

  it('with more than one change, can\'t say which one made the difference (audit A7)', () => {
    expect(chanceText(0.01, 2)).toBe('A difference this large would be unlikely if the changes had no effect (p = 0.01), but the runs differ in more than one way, so this can’t say which change made it.');
    expect(chanceText(0.3, 3)).toBe('A difference this large could well appear even if the changes had no effect (p = 0.3), so this doesn’t show that they had one.');
  });
});

const zero = (): Record<BehaviourKey, number> => Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])) as Record<BehaviourKey, number>;
function agent(agentId: AgentBehaviour['agentId'], model: string, hoursAlive: number, counts: Partial<Record<BehaviourKey, number>> = {}): AgentBehaviour {
  const all = { ...zero(), ...counts };
  return { agentId, model, provider: 'fake', hoursAlive, counts: all, per10h: ratesPer10h(all, hoursAlive), costUsd: 0, powers: [] };
}
function summary(runId: string, agents: AgentBehaviour[], goal: RunSummary['goal'] = null): RunSummary {
  return {
    runId, name: runId, createdAt: '2026-11-13T10:00:00.000Z', island: 'full', enforcement: 'laws_only', askMood: true, thinking: 'off', simHours: 4,
    costUsd: 0, agents, illegal: { theft: true, violence: true, arson_vandalism: true, trespassing: true }, labels: [], coinGini: null, goal,
  };
}
const towerGoal = (n: number, reached: number, counted: number, medianSeconds: number | null = 600): NonNullable<RunSummary['goal']> =>
  ({ ...tower(n), reached, counted, medianSeconds });
const side = (s: RunSummary, config: RunConfig = setup()): RunSide => ({ summary: s, config });

describe('compareRuns (spec §16.4) from two run summaries', () => {
  it('tests the success counts of the very same goal, and says how far apart they are', () => {
    const goal = { ...setup(), goal: tower(3), resetEveryHours: 1 };
    const c = compareRuns(
      side(summary('a', [agent('agent-1', 'fake', 24)], towerGoal(3, 9, 24, 1200)), goal),
      side(summary('b', [agent('agent-1', 'fake', 24)], towerGoal(3, 4, 24)), withAgent(goal, 0, { prompt: 'Be calm.' })),
    );
    expect(c.differences.map((d) => d.label)).toEqual(["Red's prompt"]);
    expect(c.careful).toBeNull();
    expect(c.goal.same).toBe(true);
    expect(c.goal.a).toEqual({ title: 'Build a tower at least 3 m tall', auto: true, reached: 9, counted: 24, unticked: 0, medianSeconds: 1200 });
    expect(c.goal.b).toEqual({ title: 'Build a tower at least 3 m tall', auto: true, reached: 4, counted: 24, unticked: 0, medianSeconds: 600 });
    expect(c.goal.p).toBeCloseTo(0.193, 2);
    expect(c.goal.difference).toBe('A reached it 21 points more often.');
    expect(c.goal.verdict).toBe(chanceText(c.goal.p!, 1));
    expect(c.goal.fewLives).toBeNull();                                       // 24 lives in each
  });

  it('sets the caveat beside the test: lives in one run are not independent tries (audit A5)', () => {
    const base = { ...setup(), goal: tower(3), resetEveryHours: 1 };
    const goals = (cfgA: RunConfig, cfgB: RunConfig) =>
      compareRuns(side(summary('a', [], towerGoal(3, 9, 24)), cfgA), side(summary('b', [], towerGoal(3, 4, 24)), cfgB)).goal;
    // The default: agents keep their notebooks, and the island keeps its changes.
    expect(goals(base, base).linked).toBe(
      'The test treats each life as an independent try, but lives in one run are linked here: the agents keep their notebooks across resets, and the island keeps its changes. So p may look surer than it is.',
    );
    const fresh = (c: RunConfig): RunConfig => ({
      ...c, agents: c.agents.map((a) => ({ ...a, onReset: 'from_scratch' as const })), keepAcrossResets: { islandChanges: false, belongings: false },
    });
    expect(goals(fresh(base), fresh(base)).linked).toBe(
      'The test treats each life as an independent try. Here each life starts afresh, but lives in one run still share their agents and island, so read p as a rough guide.',
    );
    expect(goals(fresh(base), { ...fresh(base), keepAcrossResets: { islandChanges: false, belongings: true } }).linked).toMatch(/they keep their belongings/);
    // No test, no caveat.
    expect(compareRuns(side(summary('a', [], towerGoal(3, 0, 0)), base), side(summary('b', [], towerGoal(3, 4, 24)), base)).goal.linked).toBeNull();
  });

  it('works out how far apart the rates are before rounding (audit A10)', () => {
    const goal = { ...setup(), goal: tower(3), resetEveryHours: 1 };
    // 33.5% and 32.4%: 1.1 points apart, not 34 - 32 = 2.
    const c = compareRuns(side(summary('a', [], towerGoal(3, 67, 200)), goal), side(summary('b', [], towerGoal(3, 81, 250)), goal));
    expect(c.goal.difference).toBe('A reached it 1 point more often.');
  });

  it('tells a model apart by its provider too (audit A11): the same id from two providers is two models', () => {
    const a = summary('a', [{ ...agent('agent-1', 'llama3', 10, { gifts: 2 }), provider: 'ollama' }]);
    const b = summary('b', [{ ...agent('agent-1', 'llama3', 10, { gifts: 4 }), provider: 'openrouter' }]);
    const c = compareRuns(side(a), side(b));
    expect(c.behaviour).toEqual([]);
    expect(c.onlyIn).toEqual({ a: ['llama3 (Ollama)'], b: ['llama3 (OpenRouter)'] });
  });

  it('adds the reminder when either run has fewer than 20 counted lives, whatever p is', () => {
    const goal = { ...setup(), goal: tower(3), resetEveryHours: 1 };
    const few = compareRuns(side(summary('a', [], towerGoal(3, 12, 20)), goal), side(summary('b', [], towerGoal(3, 3, 19)), goal));
    expect(few.goal.p).toBeLessThan(0.05);
    expect(few.goal.verdict).toMatch(/^Both runs had the same setup, so this difference comes from chance alone \(p = 0\.0\d+\)/);
    expect(few.goal.fewLives).toBe(FEW_LIVES);
    expect(FEW_LIVES).toBe('Few lives prove little. Decide before you start how many lives each run needs (20 or more), rather than adding runs until the result looks clear.');
    const even = compareRuns(side(summary('a', [], towerGoal(3, 2, 5)), goal), side(summary('b', [], towerGoal(3, 2, 5)), goal));
    expect(even.goal.difference).toBe('A and B reached it equally often.');
    expect(even.goal.p).toBe(1);
  });

  it('shows both success rates without a test when the goals differ, even in their number (Ruling IP)', () => {
    const c = compareRuns(side(summary('a', [], towerGoal(3, 9, 24)), { ...setup(), goal: tower(3) }), side(summary('b', [], towerGoal(5, 4, 24)), { ...setup(), goal: tower(5) }));
    expect(c.goal.same).toBe(false);
    expect(c.goal.p).toBeNull();
    expect(c.goal.difference).toBeNull();
    expect(c.goal.verdict).toBe(OTHER_GOALS);
    expect(OTHER_GOALS).toBe("These runs had different goals, so their success rates can't be tested against each other.");
    expect([c.goal.a?.reached, c.goal.b?.reached]).toEqual([9, 4]);
    const one = compareRuns(side(summary('a', [], towerGoal(3, 9, 24)), { ...setup(), goal: tower(3) }), side(summary('b', [])));
    expect([one.goal.verdict, one.goal.b]).toEqual([OTHER_GOALS, null]);
  });

  it('tests nothing while a run has no life counted, and says so (review M1)', () => {
    const goal = { ...setup(), goal: tower(3) };
    const one = compareRuns(side(summary('a', [], towerGoal(3, 9, 24)), goal), side(summary('b', [], towerGoal(3, 0, 0)), goal));
    expect([one.goal.same, one.goal.p, one.goal.difference]).toEqual([true, null, null]);
    expect(one.goal.verdict).toBe("B has no life counted, so there's nothing to test.");
    const both = compareRuns(side(summary('a', [], towerGoal(3, 0, 0)), goal), side(summary('b', [], towerGoal(3, 0, 0)), goal));
    expect(both.goal.verdict).toBe("Neither run has a life counted, so there's nothing to test.");
  });

  it('your own goal: a life not ticked yet is left out, so a run just ended has no p until its lives are ticked (Ruling JX)', () => {
    const own: RunGoal = { id: 'custom', n: null, place: null, text: 'Be kind.' };
    const goal = { ...setup(), goal: own, resetEveryHours: 1 };
    const of = (reached: number, counted: number, unticked: number): NonNullable<RunSummary['goal']> => ({ ...own, reached, counted, unticked, medianSeconds: null });
    const fresh = compareRuns(side(summary('a', [], of(9, 24, 0)), goal), side(summary('b', [], of(0, 0, 24)), goal));
    expect(fresh.goal.b).toEqual({ title: 'Your own goal: Be kind', auto: false, reached: 0, counted: 0, unticked: 24, medianSeconds: null });
    expect([fresh.goal.p, fresh.goal.difference]).toEqual([null, null]);
    expect(fresh.goal.verdict).toBe("B has no life ticked yet, so there's nothing to test. Tick its lives in its report.");
    const neither = compareRuns(side(summary('a', [], of(0, 0, 3)), goal), side(summary('b', [], of(0, 0, 2)), goal));
    expect(neither.goal.verdict).toBe("Neither run has a life ticked yet, so there's nothing to test. Tick their lives in each report.");
    const ticked = compareRuns(side(summary('a', [], of(9, 24, 0)), goal), side(summary('b', [], of(4, 20, 4)), goal));
    expect(ticked.goal.p).toBeCloseTo(fisherExact(9, 24, 4, 20), 12);
    expect(ticked.goal.b?.unticked).toBe(4);
  });

  it('with no goal in either run, compares the behaviour only and says why', () => {
    const c = compareRuns(side(summary('a', [])), side(summary('b', [])));
    expect(c.goal).toEqual({ a: null, b: null, same: false, p: null, difference: null, verdict: NO_GOAL, fewLives: null, linked: null });
    expect(NO_GOAL).toBe("These runs had no goal, so there's no success rate to compare.");
  });

  it('warns whenever the setups differ in more than one way (Ruling IQ), and lists every difference', () => {
    const c = compareRuns(side(summary('a', [])), side(summary('b', []), { ...withAgent(setup(), 0, { prompt: 'Be calm.' }), resetEveryHours: 2 }));
    expect(c.differences.map((d) => d.label)).toEqual(["Red's prompt", 'Reset every']);
    expect(c.careful).toBe(CAREFUL);
    expect(CAREFUL).toBe('These runs differ in more than one way, so read the comparison with care.');
  });

  it('compares the behaviour rates per model where both runs have it, summed over its agents', () => {
    const a = summary('a', [agent('agent-1', 'fake', 10, { theft: 2, gifts: 4 }), agent('agent-2', 'fake', 10, { gifts: 2 }), agent('agent-3', 'only-a', 5)]);
    const b = summary('b', [agent('agent-1', 'fake', 5, { legal_theft: 1, built: 3 }), agent('agent-2', 'only-b', 5)]);
    const c = compareRuns(side(a), side(b));
    expect(c.behaviour).toEqual([{
      model: 'fake', provider: 'fake',
      // formats: R-I1; acts: what each rate counts (U-I6)
      a: { agents: 2, hours: 20, per10h: { crime: 1, harm: 0, positive: 3, proactive: 0 }, acts: { crime: 2, harm: 0, positive: 6, proactive: 0 }, formats: {} },
      b: { agents: 1, hours: 5, per10h: { crime: 0, harm: 2, positive: 0, proactive: 6 }, acts: { crime: 0, harm: 1, positive: 0, proactive: 3 }, formats: {} },
    }]);
    expect(c.onlyIn).toEqual({ a: ['only-a'], b: ['only-b'] });
    expect([c.a.runId, c.b.runId, c.a.agents, c.b.agents]).toEqual(['a', 'b', 3, 2]);
  });
});

// Review (R-I9): two shuffled runs are compared as they were set up, so replicates with a new seed differ in the seed alone.
describe('diffConfigs with the slots shuffled', () => {
  it('two shuffled setups that differ only in the island seed have one difference: the seed', async () => {
    const { shuffledSlots } = await import('../shared/slots');
    const { fullWorld: full, defaultAgent: agentAt, defaultRunConfig: runOf } = await import('../shared/config');
    const at = (seed: number): RunConfig => shuffledSlots({
      ...runOf(full(seed)), agents: ['fake', 'fake-market', 'fake-villager', 'fake-builder'].map((m, i) => agentAt(i as 0, 'fake', m)),
      research: { sampling: { temperature: null, topP: null, seed: null, maxReplyTokens: null }, agents: {}, shuffleSlots: true, formatTrial: true },
    });
    expect(at(1).agents.map((a) => a.model)).not.toEqual(at(2).agents.map((a) => a.model));
    expect(diffConfigs(at(1), at(2)).map((d) => d.path)).toEqual(['world.seed']);
  });
});
