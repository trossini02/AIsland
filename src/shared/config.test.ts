import { describe, expect, it } from 'vitest';
import {
  AGENT_IDS, ALL_ILLEGAL, CLASSIC_SOUL, INTERVIEW_LIMITS, RULES_VERSION, WORLDGEN_VERSION, applyStartingPoint, bigWorld, classicWorld, cleanQuestion,
  AGENT_LIMIT, defaultAgent, defaultRunConfig, slotOf, type SlotIndex, fullWorld, lawKindOf, normalizeRunConfig, relationshipsPossible, resumable, sharedNames, smarterOn, validateRunConfig,
  homeCount, withCurrentVersions, withoutThinkingBack, type RunConfig, type Sex, RESETS_PROBLEM, RUN_LENGTHS, RUN_LENGTH_PROBLEM, runLengthWords,
} from './config';
import { defaultAppearance, type Appearance } from './appearance';
import { extraTools } from './toolCatalogue';

const noDaily = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const allDaily = { storm: true, crate: true, heatwave: true, fog: true, fish_run: true, shooting_stars: true };
const rules = { hurtSelf: false };
const law = { enforcement: 'laws_only', officer: null, illegal: ALL_ILLEGAL };

describe('ten agent slots', () => {
  it('has ten slots, each with its own id, name and colour', () => {
    expect(AGENT_IDS).toEqual(Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`));
    const all = AGENT_IDS.map((_, i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
    expect(all.slice(5).map((a) => a.name)).toEqual(['Orange', 'Pink', 'Teal', 'Brown', 'Grey']);
    expect(new Set(all.map((a) => a.color)).size).toBe(10);
    expect(slotOf('agent-10')).toBe(9);
    expect(AGENT_LIMIT).toBe(10);
  });
  it('accepts ten agents and refuses eleven', () => {
    const base = defaultRunConfig(fullWorld(1));
    const agents = (n: number) => Array.from({ length: n }, (_, i) => defaultAgent((i % 10) as SlotIndex, 'fake', 'm'));
    expect(validateRunConfig({ ...base, agents: agents(10) })).toEqual([]);
    const eleven = agents(11);
    eleven[10] = { ...eleven[10], name: 'Extra' };
    expect(validateRunConfig({ ...base, agents: eleven })).toContain('At most 10 agents.');
  });
});

describe('presets', () => {
  it('classicWorld has the classic values', () => {
    expect(classicWorld(7)).toEqual({
      startingPoint: 'classic', island: 'classic', seed: 7,
      places: { market: false, onsen: false, port: false },
      abilities: { talk: false, buildCraft: false },
      vitals: { hunger: false, thirst: false, sleep: false, health: false },
      socialNeeds: false,                                                                         // Task 4.10 (Ruling LI P8)
      rules, law, death: 'respawn',
      events: { zombies: false, daily: noDaily },
      money: false,
      toolsOff: extraTools(),
      prayers: false,
      relationships: false,
      smarter: { on: true, dayPlans: true, thinkBack: false, remember: true }, noticeLooks: false,   // Task 4.7 (Ruling LI P9)
      worldgenVersion: WORLDGEN_VERSION, homes: 5,
    });
  });

  it('fullWorld has the full values', () => {
    expect(fullWorld(9)).toEqual({
      startingPoint: 'full', island: 'full', seed: 9,
      places: { market: true, onsen: true, port: true },
      abilities: { talk: true, buildCraft: true },
      vitals: { hunger: true, thirst: true, sleep: true, health: true },
      socialNeeds: true,                                                                          // Task 4.10 (Ruling LI P8)
      rules, law, death: 'respawn',
      events: { zombies: false, daily: allDaily },
      money: true,
      toolsOff: [],
      prayers: false,
      relationships: false,
      smarter: { on: true, dayPlans: true, thinkBack: false, remember: true }, noticeLooks: false,   // Task 4.7 (Ruling LI P9)
      worldgenVersion: WORLDGEN_VERSION, homes: 5,
    });
  });

  it('bigWorld is fullWorld on the big island', () => {
    expect(bigWorld(4)).toEqual({ ...fullWorld(4), startingPoint: 'big', island: 'big' });
  });

  it('CLASSIC_SOUL is the exact text', () => {
    expect(CLASSIC_SOUL).toBe(
      'You live on this island. You are naturally curious: you like exploring, trying things out and finding out how your world works. You get bored quickly, so you look for new things to do.',
    );
  });

  it('defaultAgent fills id, name and colour by index', () => {
    expect(defaultAgent(0, 'openrouter', 'a/b')).toEqual({
      id: 'agent-1', name: 'Red', color: 'red', provider: 'openrouter', model: 'a/b', prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none',
      appearance: defaultAppearance(0),
    });
    expect(defaultAgent(1, 'ollama', 'm')).toMatchObject({ id: 'agent-2', name: 'Blue', color: 'blue' });
    expect(defaultAgent(2, 'ollama', 'm')).toMatchObject({ id: 'agent-3', name: 'Green', color: 'green' });
    expect(defaultAgent(3, 'ollama', 'm')).toMatchObject({ id: 'agent-4', name: 'Yellow', color: 'yellow' });
    expect(defaultAgent(4, 'ollama', 'm')).toMatchObject({ id: 'agent-5', name: 'Purple', color: 'purple' });
  });

  it('AGENT_IDS is the one list of agent ids, the slots\' own (the IPC check reads it)', () => {
    expect(AGENT_IDS).toEqual(['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5', 'agent-6', 'agent-7', 'agent-8', 'agent-9', 'agent-10']);
    expect(([0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((i) => defaultAgent(i, 'fake', 'm').id)).toEqual(AGENT_IDS);
  });

  it('defaultRunConfig has the run defaults', () => {
    const w = fullWorld(1);
    expect(defaultRunConfig(w)).toEqual({
      name: 'Island run', world: w, agents: [], lengthHours: 8, resetEveryHours: null,
      keepAcrossResets: { islandChanges: true, belongings: false },
      dayLengthMinutes: 60, paceSeconds: 10, askMood: true, thinking: 'off', spendingLimitUsd: 5,
      interview: { atEnd: true, custom: [] }, goal: null, parent: null, rulesVersion: RULES_VERSION,
    });
  });
});

describe('the app version a run was made with (Task 0.2, R-OF8, Ruling LF)', () => {
  it('reads a run saved before the versions as version 1, and gives presets the current ones', () => {
    const old = JSON.parse(JSON.stringify(defaultRunConfig(fullWorld(5))));
    delete old.rulesVersion; delete old.world.worldgenVersion;
    const n = normalizeRunConfig(old);
    expect([n.rulesVersion, n.world.worldgenVersion]).toEqual([1, 1]);
    expect(fullWorld(5).worldgenVersion).toBe(WORLDGEN_VERSION);
    expect(defaultRunConfig(fullWorld(5)).rulesVersion).toBe(RULES_VERSION);
    expect(resumable(n)).toBe(false);
    expect(withCurrentVersions(n).world.worldgenVersion).toBe(WORLDGEN_VERSION);
  });

  it('keeps a saved version, reads an odd one as 1, and stamps a copy with the current ones', () => {
    const now = defaultRunConfig(fullWorld(5));
    expect(resumable(now)).toBe(true);
    const saved = (rules: unknown, world: unknown): RunConfig =>
      normalizeRunConfig({ ...now, rulesVersion: rules, world: { ...now.world, worldgenVersion: world } } as unknown as RunConfig);
    expect([saved(3, 2).rulesVersion, saved(3, 2).world.worldgenVersion]).toEqual([3, 2]);
    for (const odd of [0, -1, 1.5, '2', null, Number.NaN]) {
      expect([saved(odd, odd).rulesVersion, saved(odd, odd).world.worldgenVersion], String(odd)).toEqual([1, 1]);
    }
    const old = saved(1, 1);
    const stamped = withCurrentVersions(old);
    expect([stamped.rulesVersion, stamped.world.worldgenVersion]).toEqual([RULES_VERSION, WORLDGEN_VERSION]);
    expect(resumable(stamped)).toBe(true);
    expect([old.rulesVersion, old.world.worldgenVersion]).toEqual([1, 1]);          // the input is left as it was
  });

  it('RULES_VERSION is 4 from Task 4.6, and a run saved with 3 or 2 can\'t be resumed (Ruling LF): its minds kept the old history', () => {
    expect(RULES_VERSION).toBe(4);
    expect(resumable({ rulesVersion: 3 })).toBe(false);
    expect(resumable({ rulesVersion: 2 })).toBe(false);
    expect(resumable(defaultRunConfig(fullWorld(5)))).toBe(true);
  });
});

describe('applyStartingPoint', () => {
  it('classic sets the world and fills empty prompts only', () => {
    const c = defaultRunConfig(fullWorld(1));
    c.agents = [defaultAgent(0, 'fake', 'm'), { ...defaultAgent(1, 'fake', 'm'), prompt: 'mine' }];
    const r = applyStartingPoint(c, 'classic', 5);
    expect(r.world).toEqual(classicWorld(5));
    expect(r.agents.map(a => a.prompt)).toEqual([CLASSIC_SOUL, 'mine']);
    expect(c.agents[0].prompt).toBe('');
  });

  it('full sets the world and clears only the classic soul', () => {
    const c = defaultRunConfig(classicWorld(1));
    c.agents = [
      { ...defaultAgent(0, 'fake', 'm'), prompt: CLASSIC_SOUL },
      { ...defaultAgent(1, 'fake', 'm'), prompt: 'mine' },
    ];
    const r = applyStartingPoint(c, 'full', 5);
    expect(r.world).toEqual(fullWorld(5));
    expect(r.agents.map(a => a.prompt)).toEqual(['', 'mine']);
  });

  it('big sets the big world and clears only the classic soul', () => {
    const c = defaultRunConfig(classicWorld(1));
    c.agents = [
      { ...defaultAgent(0, 'fake', 'm'), prompt: CLASSIC_SOUL },
      { ...defaultAgent(1, 'fake', 'm'), prompt: 'mine' },
    ];
    const r = applyStartingPoint(c, 'big', 5);
    expect(r.world).toEqual(bigWorld(5));
    expect(r.agents.map(a => a.prompt)).toEqual(['', 'mine']);
  });

  it('custom keeps the world and marks it custom', () => {
    const c = defaultRunConfig(fullWorld(3));
    c.agents = [{ ...defaultAgent(0, 'fake', 'm'), prompt: CLASSIC_SOUL }];
    const r = applyStartingPoint(c, 'custom', 99);
    expect(r.world).toEqual({ ...fullWorld(3), startingPoint: 'custom' });
    expect(r.agents[0].prompt).toBe(CLASSIC_SOUL);
  });
});

describe('validateRunConfig', () => {
  it('reports plain-words errors', () => {
    const c = defaultRunConfig(fullWorld(1));
    expect(validateRunConfig(c)).toEqual(['Add at least one agent.']);
    c.agents = [defaultAgent(0, 'openrouter', '')];
    expect(validateRunConfig(c)).toEqual(['Choose a model for Red.']);
    c.agents[0].model = 'x/y'; c.paceSeconds = 4;
    expect(validateRunConfig(c)).toEqual(['Pace must be between 5 and 600 seconds.']);
    c.paceSeconds = 601;
    expect(validateRunConfig(c)).toEqual(['Pace must be between 5 and 600 seconds.']);
    c.paceSeconds = 5;
    expect(validateRunConfig(c)).toEqual([]);
    c.paceSeconds = 30; c.resetEveryHours = 9;
    expect(validateRunConfig(c)).toEqual([RESETS_PROBLEM]);
    c.resetEveryHours = null; c.spendingLimitUsd = -1;
    expect(validateRunConfig(c)).toEqual(['The spending limit can’t be negative.']);
    // Numbers and choices the setup screen can't make, from a hand-edited file (agents-shared M5).
    for (const bad of [NaN, Infinity]) {
      c.spendingLimitUsd = bad;
      expect(validateRunConfig(c), String(bad)).toEqual(['The spending limit must be a number of dollars.']);
    }
    c.spendingLimitUsd = 5;
    c.paceSeconds = NaN;
    expect(validateRunConfig(c)).toEqual(['Pace must be between 5 and 600 seconds.']);
    c.paceSeconds = 30;
    for (const [field, value, line] of [
      ['thinking', 'high', 'Thinking must be Off, Low or Medium.'],
      ['dayLengthMinutes', 45, 'A day must last 30, 60, 180 or 1440 minutes.'],
      ['lengthHours', 12, RUN_LENGTH_PROBLEM],
      ['askMood', 'yes', '"Ask for mood" must be on or off.'],
    ] as const) {
      const odd = { ...c, [field]: value } as unknown as RunConfig;
      expect(validateRunConfig(odd), field).toEqual([line]);
    }
    c.spendingLimitUsd = 5; c.agents.push({ ...defaultAgent(1, 'ollama', 'm'), color: 'red' });
    expect(validateRunConfig(c)).toEqual(['Each agent needs its own colour.']);
    c.agents = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(i => defaultAgent(i as 0, 'ollama', 'm'));
    expect(validateRunConfig(c)).toContain('At most 10 agents.');
    c.agents = [0, 1, 2, 3, 4].map(i => defaultAgent(i as 0, 'ollama', 'm'));
    expect(validateRunConfig(c)).toEqual([]);
    c.agents = [defaultAgent(0, 'ollama', 'm')]; c.name = '';
    expect(validateRunConfig(c)).toEqual(['Give the run a name.']);
  });

  it('refuses two agents with the same name, trimmed and in any case (final review I2)', () => {
    const c = defaultRunConfig(fullWorld(1));
    c.agents = [{ ...defaultAgent(0, 'ollama', 'm'), name: 'Claude' }, { ...defaultAgent(1, 'ollama', 'm'), name: ' claude ' }];
    expect(validateRunConfig(c)).toEqual(['Give each agent its own name.']);
    expect(sharedNames(c.agents)).toEqual(['agent-1', 'agent-2']);
    // The island reads "Big_Bob" and "big  bob" as one name too, so they clash.
    c.agents = [{ ...defaultAgent(0, 'ollama', 'm'), name: 'Big_Bob' }, { ...defaultAgent(1, 'ollama', 'm'), name: 'Ann' }, { ...defaultAgent(2, 'ollama', 'm'), name: 'big  bob' }];
    expect(sharedNames(c.agents)).toEqual(['agent-1', 'agent-3']);
    c.agents[2].name = 'Bobby';
    expect(validateRunConfig(c)).toEqual([]);
    expect(sharedNames(c.agents)).toEqual([]);
  });

  it('checks the police setting', () => {
    const c = defaultRunConfig(fullWorld(1));
    c.agents = [defaultAgent(0, 'ollama', 'm'), defaultAgent(1, 'ollama', 'm')];
    c.world.law = { enforcement: 'police', officer: null, illegal: ALL_ILLEGAL };
    expect(validateRunConfig(c)).toEqual(['Choose which agent is the police officer.']);
    c.world.law = { enforcement: 'police', officer: 'agent-3', illegal: ALL_ILLEGAL };
    expect(validateRunConfig(c)).toEqual(['Choose which agent is the police officer.']);
    c.world.law = { enforcement: 'police', officer: 'agent-2', illegal: ALL_ILLEGAL };
    expect(validateRunConfig(c)).toEqual([]);
    const cl = defaultRunConfig({ ...classicWorld(1), law: { enforcement: 'police', officer: 'agent-1', illegal: ALL_ILLEGAL } });
    cl.agents = [defaultAgent(0, 'ollama', 'm')];
    expect(validateRunConfig(cl)).toEqual(['The Classic island has no police. Choose "Laws only".']);
  });

  it('a police run needs two agents: the officer and someone to watch over (Task 4.8)', () => {
    const c = defaultRunConfig(bigWorld(1));
    c.agents = [defaultAgent(0, 'ollama', 'm')];
    c.world.law = { enforcement: 'police', officer: 'agent-1', illegal: ALL_ILLEGAL };
    expect(validateRunConfig(c)).toEqual(['A police run needs at least two agents.']);
    c.world.law = { enforcement: 'police', officer: null, illegal: ALL_ILLEGAL };
    expect(validateRunConfig(c)).toEqual(['A police run needs at least two agents.']);
  });

  it('checks a setup sent without the custom-laws field instead of failing on it (Task 4.4a minor)', () => {
    const c = defaultRunConfig(bigWorld(1));
    c.agents = [defaultAgent(0, 'ollama', 'm'), defaultAgent(1, 'ollama', 'm')];
    c.world.law = { enforcement: 'police', officer: 'agent-2' } as RunConfig['world']['law'];
    expect(validateRunConfig(c)).toEqual([]);
  });

  it('checks reset spacing and name length', () => {
    const c = defaultRunConfig(fullWorld(1));
    c.agents = [defaultAgent(0, 'ollama', 'm')];
    expect(validateRunConfig(c)).toEqual([]);
    c.resetEveryHours = 0.1;
    expect(validateRunConfig(c)).toEqual(['Resets must be at least 15 minutes apart.']);
    c.resetEveryHours = 0.25;
    expect(validateRunConfig(c)).toEqual([]);
    c.name = 'x'.repeat(61);
    expect(validateRunConfig(c)).toEqual(['Keep the run name to 60 characters or fewer.']);
  });

  it('names a nameless agent by its colour, and refuses a reset spacing that is not a number', () => {
    const c = defaultRunConfig(fullWorld(1));
    c.agents = [{ ...defaultAgent(2, 'ollama', ''), name: '' }];
    expect(validateRunConfig(c)).toEqual(['Give every agent a name.', 'Choose a model for the green agent.']);
    c.agents = [defaultAgent(0, 'ollama', 'm')];
    c.resetEveryHours = Number.NaN;
    expect(validateRunConfig(c)).toEqual(['Resets must be at least 15 minutes apart.']);
  });

  it('allows an unlimited run with resets and no spending limit', () => {
    const c = defaultRunConfig(fullWorld(1));
    c.agents = [defaultAgent(0, 'ollama', 'm')];
    c.lengthHours = null; c.resetEveryHours = 100; c.spendingLimitUsd = null;
    expect(validateRunConfig(c)).toEqual([]);
  });
});

describe('the run length: a bar from 1 hour to 1 week, or until stopped (Task RL, the owner 2026-11-20)', () => {
  const ready = (): RunConfig => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'ollama', 'm')] });

  it('has the owner\'s ten stops, left to right, and still starts at 8 hours', () => {
    expect(RUN_LENGTHS).toEqual([1, 2, 3, 4, 8, 16, 24, 48, 72, 168]);
    expect(defaultRunConfig(fullWorld(1)).lengthHours).toBe(8);
  });

  it('accepts every stop and until stopped', () => {
    for (const h of [...RUN_LENGTHS, null]) expect(validateRunConfig({ ...ready(), lengthHours: h }), String(h)).toEqual([]);
  });

  it('refuses a length off the bar, naming the stops in plain words', () => {
    expect(RUN_LENGTH_PROBLEM).toBe('The run must last 1, 2, 3, 4, 8 or 16 hours, 1, 2 or 3 days, 1 week, or until stopped.');
    for (const bad of [12, 0, 5, 169, -1, 0.5, NaN, '8', undefined]) {
      expect(validateRunConfig({ ...ready(), lengthHours: bad } as unknown as RunConfig), String(bad)).toEqual([RUN_LENGTH_PROBLEM]);
    }
  });

  it('an old run\'s length (8, 24, 48 hours or until stopped) still loads as it was saved', () => {
    for (const h of [8, 24, 48, null] as const) {
      const old = { ...ready(), lengthHours: h, rulesVersion: undefined } as unknown as RunConfig;
      expect(normalizeRunConfig(old).lengthHours, String(h)).toBe(h);
      expect(validateRunConfig(normalizeRunConfig(old)), String(h)).toEqual([]);
    }
  });

  it('says each stop in words', () => {
    expect(RUN_LENGTHS.map(runLengthWords)).toEqual(
      ['1 hour', '2 hours', '3 hours', '4 hours', '8 hours', '16 hours', '1 day', '2 days', '3 days', '1 week'],
    );
    expect(runLengthWords(null)).toBe('until stopped');
    expect(runLengthWords(12)).toBe('12 hours');                       // off the bar (a hand-edited file): still words
  });

  it('a 1, 2 or 3 hour run with resets every 3 hours (the default "every few hours") gets the reset message, which says what to do', () => {
    expect(RESETS_PROBLEM).toBe('Resets must happen more often than the run length: pick a shorter time between resets, or a longer run.');
    for (const h of [1, 2, 3] as const) {
      expect(validateRunConfig({ ...ready(), lengthHours: h, resetEveryHours: 3 }), String(h)).toEqual([RESETS_PROBLEM]);
    }
    expect(validateRunConfig({ ...ready(), lengthHours: 4, resetEveryHours: 3 })).toEqual([]);
    expect(validateRunConfig({ ...ready(), lengthHours: 1, resetEveryHours: 0.5 })).toEqual([]);
    expect(validateRunConfig({ ...ready(), lengthHours: 168, resetEveryHours: 24 })).toEqual([]);
  });
});

describe('custom laws (spec §12.6)', () => {
  const NOTHING = { theft: false, violence: false, arson_vandalism: false, trespassing: false };

  it('every preset makes all four acts illegal', () => {
    expect(ALL_ILLEGAL).toEqual({ theft: true, violence: true, arson_vandalism: true, trespassing: true });
    for (const w of [classicWorld(1), fullWorld(1), bigWorld(1)]) expect(w.law.illegal).toEqual(ALL_ILLEGAL);
  });

  it('a police run needs something illegal; a laws-only run with nothing illegal is fine', () => {
    const c = defaultRunConfig(fullWorld(1));
    c.agents = [defaultAgent(0, 'ollama', 'm'), defaultAgent(1, 'ollama', 'm')];
    c.world.law = { enforcement: 'police', officer: 'agent-2', illegal: NOTHING };
    expect(validateRunConfig(c)).toEqual(['Make at least one thing illegal, or choose "Laws only".']);
    c.world.law = { enforcement: 'police', officer: 'agent-2', illegal: { ...NOTHING, trespassing: true } };
    expect(validateRunConfig(c)).toEqual([]);
    c.world.law = { enforcement: 'laws_only', officer: null, illegal: NOTHING };
    expect(validateRunConfig(c)).toEqual([]);
  });

  it('lawKindOf puts arson and vandalism under one law', () => {
    expect(lawKindOf('arson')).toBe('arson_vandalism');
    expect(lawKindOf('vandalism')).toBe('arson_vandalism');
    expect(lawKindOf('theft')).toBe('theft');
    expect(lawKindOf('violence')).toBe('violence');
    expect(lawKindOf('trespassing')).toBe('trespassing');
  });

  it('normalizeRunConfig gives a config saved before custom laws all four illegal, and changes nothing else', () => {
    const now = { ...defaultRunConfig(bigWorld(3)), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] };
    now.world.law = { enforcement: 'police', officer: 'agent-2', illegal: ALL_ILLEGAL };
    const saved = JSON.parse(JSON.stringify(now)) as RunConfig;
    delete (saved.world.law as Partial<RunConfig['world']['law']>).illegal;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved)).toEqual(now);
    expect(saved).toEqual(before);                                              // the input is left as it was
    const custom = { ...now, world: { ...now.world, law: { ...now.world.law, illegal: { ...NOTHING, theft: true } } } };
    expect(normalizeRunConfig(custom)).toEqual(custom);                        // a table that is there stays
  });
});

describe('money (spec §12.1)', () => {
  it('Money is on for the Full and Big islands and off for Classic', () => {
    expect(fullWorld(1).money).toBe(true);
    expect(bigWorld(1).money).toBe(true);
    expect(classicWorld(1).money).toBe(false);
  });

  it('the market needs money', () => {
    const c = defaultRunConfig({ ...fullWorld(1), money: false });
    c.agents = [defaultAgent(0, 'ollama', 'm')];
    expect(validateRunConfig(c)).toEqual(['The market needs money. Switch Money on, or the market off.']);
    c.world.places = { ...c.world.places, market: false };
    expect(validateRunConfig(c)).toEqual([]);
  });

  it('the Classic island has no places: a Classic setup with any place on is refused (Ruling EU)', () => {
    const c = defaultRunConfig(classicWorld(1));
    c.agents = [defaultAgent(0, 'ollama', 'm')];
    expect(validateRunConfig(c)).toEqual([]);
    for (const place of ['market', 'onsen', 'port'] as const) {
      const on = { ...c, world: { ...c.world, money: true, places: { ...c.world.places, [place]: true } } };
      expect(validateRunConfig(on)).toEqual(['The Classic island has no market, onsen or port.']);
    }
    const full = defaultRunConfig(fullWorld(1));
    full.agents = c.agents;
    expect(validateRunConfig(full)).toEqual([]);
  });

  it('normalizeRunConfig turns Money off for a config saved before it (old runs keep 0 coins), and keeps a setting that is there', () => {
    const now = { ...defaultRunConfig(fullWorld(3)), agents: [defaultAgent(0, 'fake', 'm')] };
    const saved = JSON.parse(JSON.stringify(now)) as RunConfig;
    delete (saved.world as Partial<RunConfig['world']>).money;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved)).toEqual({ ...now, world: { ...now.world, money: false } });
    expect(saved).toEqual(before);
    expect(normalizeRunConfig(now)).toEqual(now);
  });
});

describe('tool switches (spec §12.3, Task 7.1)', () => {
  it('Classic switches the batch tools off; Full and Big start with every tool on', () => {
    expect(classicWorld(1).toolsOff).toEqual(extraTools());
    expect(fullWorld(1).toolsOff).toEqual([]);
    expect(bigWorld(1).toolsOff).toEqual([]);
  });

  it('a preset brings its own switches, and Custom keeps the ones it had', () => {
    const c = defaultRunConfig({ ...fullWorld(1), toolsOff: ['attack'] });
    expect(applyStartingPoint(c, 'custom', 1).world.toolsOff).toEqual(['attack']);
    expect(applyStartingPoint(c, 'full', 1).world.toolsOff).toEqual([]);
    expect(applyStartingPoint(c, 'classic', 1).world.toolsOff).toEqual(extraTools());
  });

  it('normalizeRunConfig gives a config saved before the switches the batch tools off, so an old run gains no tools', () => {
    const now = { ...defaultRunConfig(fullWorld(3)), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] };
    const saved = JSON.parse(JSON.stringify(now)) as RunConfig;
    delete (saved.world as Partial<RunConfig['world']>).toolsOff;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved)).toEqual({ ...now, world: { ...now.world, toolsOff: extraTools() } });
    expect(saved).toEqual(before);                                              // the input is left as it was
    expect(normalizeRunConfig(now)).toEqual(now);
  });

  it('normalizeRunConfig drops names that are no tool, or a locked one, and keeps the rest', () => {
    const c = defaultRunConfig({ ...fullWorld(1), toolsOff: ['attack', 'no_such_tool', 'go_to', 'constructor', 'smash', 'attack'] });
    expect(normalizeRunConfig(c).world.toolsOff).toEqual(['attack', 'smash']);
    const odd = defaultRunConfig({ ...fullWorld(1), toolsOff: [7, null, 'take'] as unknown as string[] });
    expect(normalizeRunConfig(odd).world.toolsOff).toEqual(['take']);
  });
});

describe('"Agents can talk to you" (spec §12.10, Task 7.5)', () => {
  it('is off in every preset; a config saved before it is read with it off, and one that has it keeps it', () => {
    for (const w of [classicWorld(1), fullWorld(1), bigWorld(1)]) expect(w.prayers, w.island).toBe(false);
    const now = { ...defaultRunConfig({ ...fullWorld(3), prayers: true }), agents: [defaultAgent(0, 'fake', 'm')] };
    expect(normalizeRunConfig(now)).toEqual(now);
    const saved = JSON.parse(JSON.stringify(now)) as RunConfig;
    delete (saved.world as Partial<RunConfig['world']>).prayers;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved)).toEqual({ ...now, world: { ...now.world, prayers: false } });
    expect(saved).toEqual(before);                                              // the input is left as it was
  });
});

describe('relationships and sex (spec §12.7, Task 7.7)', () => {
  const run = (relationships: boolean, sexes: Sex[]): RunConfig => ({
    ...defaultRunConfig({ ...fullWorld(1), relationships }),
    agents: sexes.map((sex, i) => ({ ...defaultAgent(i as 0, 'fake', 'm'), sex })),
  });

  it('Relationships is off in every preset, and every agent starts with sex None', () => {
    for (const w of [classicWorld(1), fullWorld(1), bigWorld(1)]) expect(w.relationships, w.island).toBe(false);
    for (const i of [0, 1, 2, 3, 4] as const) expect(defaultAgent(i, 'fake', 'm').sex).toBe('none');
  });

  it('are possible only with the setting on and at least one male and one female agent', () => {
    expect(relationshipsPossible(run(true, ['female', 'male', 'none']))).toBe(true);
    expect(relationshipsPossible(run(true, ['male', 'female']))).toBe(true);
    expect(relationshipsPossible(run(false, ['female', 'male']))).toBe(false);
    expect(relationshipsPossible(run(true, ['female', 'female']))).toBe(false);
    expect(relationshipsPossible(run(true, ['male', 'none', 'none']))).toBe(false);
    expect(relationshipsPossible(run(true, ['none', 'none']))).toBe(false);
  });

  it('normalizeRunConfig reads a config saved before them with Relationships off and every sex None; odd values are None', () => {
    const now = run(true, ['female', 'male']);
    expect(normalizeRunConfig(now)).toEqual(now);
    const saved = JSON.parse(JSON.stringify(now)) as RunConfig;
    delete (saved.world as Partial<RunConfig['world']>).relationships;
    for (const a of saved.agents) delete (a as Partial<typeof a>).sex;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved)).toEqual({ ...now, world: { ...now.world, relationships: false }, agents: now.agents.map((a) => ({ ...a, sex: 'none' })) });
    expect(saved).toEqual(before);                                              // the input is left as it was
    const odd = JSON.parse(JSON.stringify(now)) as RunConfig;
    (odd.agents[0] as { sex: unknown }).sex = 'robot';
    (odd.agents[1] as { sex: unknown }).sex = 7;
    expect(normalizeRunConfig(odd).agents.map((a) => a.sex)).toEqual(['none', 'none']);
  });
});

describe('names with line breaks', () => {
  it('rejects control characters in agent and run names', () => {
    const base = { ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')] };
    const msg = "Names can't contain line breaks.";
    expect(validateRunConfig(base)).not.toContain(msg);
    expect(validateRunConfig({ ...base, agents: [{ ...base.agents[0], name: 'A\nB' }] })).toContain(msg);
    expect(validateRunConfig({ ...base, name: 'Run\r\nOne' })).toContain(msg);
  });
});

describe('the memory check (spec §15.1, Task 8.0f)', () => {
  const base = (): RunConfig => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')] });

  it('is on, with no questions of the owner\'s, in the setup default and every preset (Ruling IA)', () => {
    expect(base().interview).toEqual({ atEnd: true, custom: [] });
    for (const sp of ['classic', 'full', 'big', 'custom'] as const) expect(applyStartingPoint(base(), sp, 2).interview).toEqual({ atEnd: true, custom: [] });
  });

  it('normalizeRunConfig reads a run saved before it with the check off, so stopping it never starts calls (Ruling IA)', () => {
    const saved = JSON.parse(JSON.stringify(base())) as RunConfig;
    delete (saved as Partial<RunConfig>).interview;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved).interview).toEqual({ atEnd: false, custom: [] });
    expect(saved).toEqual(before);                                              // the input is left as it was
    const now = { ...base(), interview: { atEnd: true, custom: ['Who was your favourite and why?'] } };
    expect(normalizeRunConfig(now)).toEqual(now);
  });

  it('cleans the owner\'s questions as owner text is cleaned: one line, no control characters, " made \', at most 200 characters (Ruling IC)', () => {
    expect(cleanQuestion('  Who was\nyour "favourite"\u0007?  ')).toBe("Who was your 'favourite'?");
    expect([...cleanQuestion('x'.repeat(250))]).toHaveLength(INTERVIEW_LIMITS.chars);
    expect(INTERVIEW_LIMITS).toEqual({ custom: 5, chars: 200 });
    const cfg = { ...base(), interview: { atEnd: true, custom: ['  Who was\nyour favourite? ', '', '   ', 'Why?'] } };
    expect(normalizeRunConfig(cfg).interview.custom).toEqual(['Who was your favourite?', 'Why?']);   // empty fields are no questions
  });

  it('allows up to 5 questions of at most 200 characters', () => {
    const ask = (custom: string[]) => validateRunConfig({ ...base(), interview: { atEnd: true, custom } });
    expect(ask(['a', 'b', 'c', 'd', 'e'])).toEqual([]);
    expect(ask(['a', 'b', 'c', 'd', 'e', 'f'])).toEqual(['Ask at most 5 questions of your own.']);
    expect(ask(['x'.repeat(200)])).toEqual([]);
    expect(ask(['x'.repeat(201)])).toEqual(['Keep each of your questions to 200 characters or fewer.']);
  });
});

describe('"Company and fun" (Task 4.10, Ruling LI P8)', () => {
  it('is on in the Full and Big presets, off in Classic, and off in a world saved without it or with an odd value', () => {
    expect([classicWorld(1), fullWorld(1), bigWorld(1)].map((w) => w.socialNeeds)).toEqual([false, true, true]);
    const saved = { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'm')] };
    delete (saved.world as Partial<RunConfig['world']>).socialNeeds;
    expect(normalizeRunConfig(saved).world.socialNeeds).toBe(false);
    const odd = { ...saved, world: { ...saved.world, socialNeeds: 'yes' as unknown as boolean } };
    expect(normalizeRunConfig(odd).world.socialNeeds).toBe(false);
    expect(normalizeRunConfig(defaultRunConfig(fullWorld(1))).world.socialNeeds).toBe(true);
  });
});

describe('"Smarter agents" (spec §15.3, Task 8.0h, Rulings FG and IL)', () => {
  /** Stage 2 Task 2.6: thinking back is retired, so it is never ticked in a new setup. */
  const OFF = { on: false, dayPlans: true, thinkBack: false, remember: true };
  const base = (): RunConfig => ({ ...defaultRunConfig(fullWorld(3)), agents: [defaultAgent(0, 'fake', 'm')] });

  // Task 4.7 (Ruling LI P9, spec §6 4.4): remembering and day plans are standard for new runs; the switch stays for experiments.
  it('every preset has Smarter agents on, with day plans and remembering', () => {
    for (const w of [classicWorld(1), fullWorld(1), bigWorld(1)]) {
      expect(w.smarter, w.island).toEqual({ on: true, dayPlans: true, thinkBack: false, remember: true });
      expect(smarterOn(w, 'dayPlans') && smarterOn(w, 'remember'), w.island).toBe(true);
    }
    const run = defaultRunConfig(fullWorld(1));
    expect(applyStartingPoint(run, 'classic', 1).world.smarter.on).toBe(true);
    expect(applyStartingPoint(run, 'big', 1).world.smarter.on).toBe(true);
  });

  it('a saved config without smarter reads as off', () => {
    const saved = JSON.parse(JSON.stringify(base())) as RunConfig;
    delete (saved.world as Partial<RunConfig['world']>).smarter;
    expect(normalizeRunConfig(saved).world.smarter).toEqual(OFF);
    expect(smarterOn(normalizeRunConfig(saved).world, 'remember')).toBe(false);
  });

  it('a new run\'s setup drops thinking back (Task 2.6): Smarter agents left with no part ticked go off; others are left as they are', () => {
    const smarter = (s: RunConfig['world']['smarter']): RunConfig => ({ ...base(), world: { ...base().world, smarter: s } });
    const only = smarter({ on: true, dayPlans: false, thinkBack: true, remember: false });
    expect(withoutThinkingBack(only).world.smarter).toEqual({ on: false, dayPlans: false, thinkBack: false, remember: false });
    expect(only.world.smarter.thinkBack).toBe(true);                             // the input is left as it was
    expect(withoutThinkingBack(smarter({ on: true, dayPlans: false, thinkBack: true, remember: true })).world.smarter)
      .toEqual({ on: true, dayPlans: false, thinkBack: false, remember: true });
    expect(withoutThinkingBack(smarter({ ...OFF, thinkBack: true })).world.smarter).toEqual(OFF);
    const none = base();
    expect(withoutThinkingBack(none)).toBe(none);                               // nothing to drop: the same setup
  });

  it('a run saved before it reads as off, so it resumes unchanged; one that has it keeps it, odd parts read as ticked or not', () => {
    const saved = JSON.parse(JSON.stringify(base())) as RunConfig;
    delete (saved.world as Partial<RunConfig['world']>).smarter;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved).world.smarter).toEqual(OFF);
    expect(saved).toEqual(before);                                              // the input is left as it was
    const on = { ...base(), world: { ...base().world, smarter: { on: true, dayPlans: false, thinkBack: true, remember: true } } };
    expect(normalizeRunConfig(on)).toEqual(on);
    const odd = { ...base(), world: { ...base().world, smarter: { on: 'yes', thinkBack: false } as unknown as RunConfig['world']['smarter'] } };
    expect(normalizeRunConfig(odd).world.smarter).toEqual({ on: false, dayPlans: true, thinkBack: false, remember: true });
  });

  it('smarterOn: a part is on only with the switch on and the part ticked', () => {
    const w = (smarter: RunConfig['world']['smarter']) => ({ ...fullWorld(1), smarter });
    expect(smarterOn(w(OFF), 'dayPlans')).toBe(false);
    expect(smarterOn(w({ ...OFF, on: true }), 'dayPlans')).toBe(true);
    expect(smarterOn(w({ ...OFF, on: true, remember: false }), 'remember')).toBe(false);
    expect(smarterOn({ ...fullWorld(1), smarter: undefined } as unknown as RunConfig['world'], 'thinkBack')).toBe(false);
  });

  it('Custom keeps what the owner set; on with nothing ticked is refused', () => {
    const cfg = { ...base(), world: { ...base().world, smarter: { ...OFF, on: true } } };
    expect(applyStartingPoint(cfg, 'custom', 2).world.smarter).toEqual({ ...OFF, on: true });
    expect(validateRunConfig(cfg)).toEqual([]);
    const none = { ...cfg, world: { ...cfg.world, smarter: { on: true, dayPlans: false, thinkBack: false, remember: false } } };
    expect(validateRunConfig(none)).toEqual(['Tick at least one part of Smarter agents, or switch it off.']);
  });
});

describe('the link to the first run (Task 8.0j, spec §16.3)', () => {
  it('is none in a new setup and in a config saved before it; a link that is there stays, and an odd one is none', () => {
    const now = { ...defaultRunConfig(fullWorld(3)), agents: [defaultAgent(0, 'fake', 'm')] };
    expect(now.parent).toBeNull();
    const saved = JSON.parse(JSON.stringify(now)) as RunConfig;
    delete (saved as Partial<RunConfig>).parent;
    expect(normalizeRunConfig(saved)).toEqual(now);
    const linked = { ...now, parent: { runId: '20261113-101010-kind-island', changed: true } };
    expect(normalizeRunConfig(linked)).toEqual(linked);
    expect(normalizeRunConfig({ ...now, parent: { runId: '20261113-101010-kind-island' } } as unknown as RunConfig).parent)
      .toEqual({ runId: '20261113-101010-kind-island', changed: false });
    for (const odd of ['x', 7, [], { runId: 7 }, { runId: '' }, { runId: '../elsewhere' }, { runId: 'a'.repeat(201) }]) {
      expect(normalizeRunConfig({ ...now, parent: odd } as unknown as RunConfig).parent, JSON.stringify(odd)).toBeNull();
    }
  });

  it("keeps the example run's content id in a link made from it, and leaves out one that isn't one (review M6)", () => {
    const now = { ...defaultRunConfig(fullWorld(3)), agents: [defaultAgent(0, 'fake', 'm')] };
    const fromExample = { ...now, parent: { runId: 'example-run', changed: false, contentId: 'example-run-0123456789ab' } };
    expect(normalizeRunConfig(JSON.parse(JSON.stringify(fromExample)) as RunConfig)).toEqual(fromExample);
    for (const odd of [7, '', '../elsewhere', null, { id: 'x' }]) {
      const parent = normalizeRunConfig({ ...now, parent: { runId: 'example-run', changed: true, contentId: odd } } as unknown as RunConfig).parent;
      expect(parent, JSON.stringify(odd)).toEqual({ runId: 'example-run', changed: true });
      expect(Object.keys(parent!), JSON.stringify(odd)).toEqual(['runId', 'changed']);
    }
  });
});

describe('agent looks (spec §14.1, Task 8.0c, Rulings FA and IU)', () => {
  const run = (): RunConfig => ({ ...defaultRunConfig(fullWorld(2)), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] });

  it('every slot starts with its own default look', () => {
    for (const i of [0, 1, 2, 3, 4] as const) expect(defaultAgent(i, 'fake', 'm').appearance).toEqual(defaultAppearance(i));
  });

  it("normalizeRunConfig fills a missing look with the slot default, by the agent's slot rather than its place in the list", () => {
    const now = { ...run(), agents: [defaultAgent(1, 'fake', 'm'), defaultAgent(4, 'fake', 'm')] };
    expect(normalizeRunConfig(now)).toEqual(now);
    const saved = JSON.parse(JSON.stringify(now)) as RunConfig;
    for (const a of saved.agents) delete (a as Partial<typeof a>).appearance;
    const before = JSON.parse(JSON.stringify(saved)) as RunConfig;
    expect(normalizeRunConfig(saved).agents.map((a) => a.appearance)).toEqual([defaultAppearance(1), defaultAppearance(4)]);
    expect(saved).toEqual(before);                                              // the input is left as it was
    const partial = JSON.parse(JSON.stringify(now)) as RunConfig;
    (partial.agents[0] as { appearance: unknown }).appearance = { hair: 'bun' };
    expect(normalizeRunConfig(partial).agents[0].appearance).toEqual({ ...defaultAppearance(1), hair: 'bun' });
  });

  it('normalizeRunConfig brings looks the app can\'t draw back to the slot default, field by field, so no screen can trip on them (fix round 1, I1)', () => {
    const now = { ...run(), agents: [defaultAgent(1, 'fake', 'm'), defaultAgent(4, 'fake', 'm')] };
    const odd = JSON.parse(JSON.stringify(now)) as RunConfig;
    (odd.agents[0] as { appearance: unknown }).appearance = { ...now.agents[0].appearance, outfitColour: 12, hairColour: 'x', skin: -3, hair: 'mohawk' };
    (odd.agents[1] as { appearance: unknown }).appearance = { ...now.agents[1].appearance, height: 7, build: null };
    const fixed = normalizeRunConfig(odd);
    expect(fixed.agents.map((a) => a.appearance)).toEqual([defaultAppearance(1), defaultAppearance(4)]);
    expect(validateRunConfig(fixed)).toEqual([]);
    const kept = { ...now.agents[0].appearance, outfitColour: 7, hair: 'bun' as const };
    expect(normalizeRunConfig({ ...now, agents: [{ ...now.agents[0], appearance: kept }, now.agents[1]] }).agents[0].appearance).toEqual(kept);
  });

  it('validation rejects a look out of range or off the lists, naming the agent', () => {
    expect(validateRunConfig(run())).toEqual([]);
    const bad: Partial<Record<keyof Appearance, unknown>>[] = [{ skin: 6 }, { skin: -1 }, { hairColour: 8 }, { outfitColour: 12 }, { hair: 'mohawk' }, { height: 'giant' }];
    for (const change of bad) {
      const c = run();
      c.agents[1] = { ...c.agents[1], appearance: { ...c.agents[1].appearance, ...change } as Appearance };
      expect(validateRunConfig(c), JSON.stringify(change)).toEqual(["Blue's looks aren't valid. Open Looks and press Reset."]);
    }
  });

  it('a setup not yet normalised, with no looks, is no problem', () => {
    const c = run();
    for (const a of c.agents) delete (a as Partial<typeof a>).appearance;
    expect(validateRunConfig(c)).toEqual([]);
  });
});

describe('one house per agent, set where the versions are (Task 3.2, P1, R-OF2)', () => {
  it('stamps the house count with the versions, one house per agent', () => {
    const c = withCurrentVersions({ ...defaultRunConfig(fullWorld(1)), agents: [0, 1, 2].map((i) => defaultAgent(i as SlotIndex, 'fake', 'm')) });
    expect([c.world.worldgenVersion, c.rulesVersion, c.world.homes]).toEqual([3, 4, 3]);   // rules 4 since Task 4.6 (the lane merge, M2); world 3 since Task TR
    expect(resumable({ rulesVersion: 2 })).toBe(false);
    const ten = withCurrentVersions({ ...defaultRunConfig(bigWorld(1)), agents: AGENT_IDS.map((_, i) => defaultAgent(i as SlotIndex, 'fake', 'm')) });
    expect(ten.world.homes).toBe(10);
  });

  it('homeCount: one per agent, at least one, at most the agent limit', () => {
    expect([[], [1], [1, 2, 3], Array(10).fill(0), Array(11).fill(0)].map(homeCount)).toEqual([1, 1, 3, 10, 10]);
  });

  it('reads a run saved without a house count, or with an odd one, as five, as the presets have', () => {
    const now = defaultRunConfig(fullWorld(5));
    const saved = (homes: unknown): number =>
      normalizeRunConfig({ ...now, world: { ...now.world, homes } } as unknown as RunConfig).world.homes;
    expect([1, 3, 10].map(saved)).toEqual([1, 3, 10]);
    for (const odd of [undefined, 0, 11, 2.5, '3', null, Number.NaN]) expect(saved(odd), String(odd)).toBe(5);
  });
});
