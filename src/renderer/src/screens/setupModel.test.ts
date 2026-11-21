import { describe, expect, it } from 'vitest';
import { CLASSIC_SOUL, OPENROUTER_PRICES_UNREAD, UNKNOWN_PRICE, validateRunConfig, type RunConfig } from '../../../shared/config';
import { defaultAppearance } from '../../../shared/appearance';
import { extraTools } from '../../../shared/toolCatalogue';
import { pickPersonality } from '../personalities';
import {
  MAX_AGENTS, NAME_MAX, addAgent, cleanName, initialSetup, keyProblems, priceProblems, removeAgent, setAgentField, setAgentModel, setAgentName, setAgentPrompt,
  setAgentProvider, setBuildCraft, setDailyEvent, setDeath, setEnforcement, setHurtSelf, setIllegal, setIsland, setMoney, setOfficer, setPlace, setRunField,
  setStartingPoint, setTalk, setToolOn, setVital, setZombies, jailRunTime, hasPlaces, setSex, setPowers, setRelationships, setPrayers,
  setToolGroupOn, chooseTools, switchableTools, setSmarter, setGoal, copyPromptToAll, setPrompts, samePrompt, toolChoicesOf, setAppearance, setNoticeLooks,
  limitFromBox, setupProblems, LIMIT_UNREADABLE, setSocialNeeds, lengthStop,
  type ToolChoices,
} from './setupModel';

describe('setupModel', () => {
  it('starts on the Full island with one agent and no model', () => {
    const c = initialSetup();
    expect(c.world.startingPoint).toBe('full');
    expect(c.agents).toHaveLength(1);
    expect(c.agents[0]).toMatchObject({ provider: 'openrouter', model: '', prompt: '' });
  });

  it('Classic fills the soul, and Full clears it only while it is unchanged', () => {
    const c = setStartingPoint(initialSetup(), 'classic');
    expect(c.world.island).toBe('classic');
    expect(c.agents[0].prompt).toBe(CLASSIC_SOUL);
    expect(setStartingPoint(c, 'full').agents[0].prompt).toBe('');
    const edited = setAgentPrompt(c, 'agent-1', 'Be brave.');
    expect(setStartingPoint(edited, 'full').agents[0].prompt).toBe('Be brave.');
  });

  it('Custom keeps the world and lets you pick the island', () => {
    const c = setIsland(setStartingPoint(initialSetup(), 'custom'), 'classic');
    expect(c.world.startingPoint).toBe('custom');
    expect(c.world.island).toBe('classic');
  });

  it('changing the provider clears the model, changing the model keeps the provider', () => {
    let c = setAgentModel(initialSetup(), 'agent-1', 'some/model');
    expect(c.agents[0].model).toBe('some/model');
    c = setAgentProvider(c, 'agent-1', 'ollama');
    expect(c.agents[0]).toMatchObject({ provider: 'ollama', model: '' });
  });

  it('only touches the agent with that id', () => {
    const c = initialSetup();
    c.agents.push({ ...c.agents[0], id: 'agent-2', color: 'blue', name: 'Blue' });
    const next = setAgentModel(c, 'agent-2', 'm');
    expect(next.agents[0].model).toBe('');
    expect(next.agents[1].model).toBe('m');
  });

  it('sets a run field', () => {
    expect(setRunField(initialSetup(), 'paceSeconds', 45).paceSeconds).toBe(45);
  });

  it('agent names lose line breaks and control characters and stop at 24 characters', () => {
    expect(cleanName('Ann\nBob\u0007')).toBe('AnnBob');
    expect(cleanName('  Rex  ')).toBe('Rex');
    expect(cleanName('x'.repeat(40))).toHaveLength(24);
    expect(setAgentName(initialSetup(), 'agent-1', 'A\r\nB').agents[0].name).toBe('AB');
  });

  it('a name pasted with a line break is rejected by validation', () => {
    const c = initialSetup();
    c.agents[0] = { ...c.agents[0], model: 'm', name: 'A\nB' };
    expect(validateRunConfig(c)).toContain("Names can't contain line breaks.");
  });
});

describe('setupModel: several agents (Stage 2)', () => {
  const colours = (c: RunConfig) => c.agents.map((a) => a.color);

  // Task 3.11: the cap went from 5 to 10 (R-OF3), each agent in its own slot's colour.
  it('adds agents up to ten, in slot order, agent-10 last', () => {
    let c = initialSetup();
    for (let i = 0; i < 9; i++) c = addAgent(c);
    expect(MAX_AGENTS).toBe(10);
    expect(c.agents.map((a) => a.id)).toEqual(Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`));
    expect(colours(c)).toEqual(['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'teal', 'brown', 'grey']);
    expect(c.agents.map((a) => a.name)).toEqual(['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink', 'Teal', 'Brown', 'Grey']);
    expect(validateRunConfig({ ...c, agents: c.agents.map((a) => ({ ...a, model: 'm' })) })).toEqual([]);
    expect(addAgent(c)).toBe(c);                                     // an 11th does nothing
    // A freed slot is taken back in its place, and agent-10 stays last: it sorts by its slot, not as text.
    c = addAgent(removeAgent(c, 'agent-3'));
    expect(c.agents.map((a) => a.id).slice(-3)).toEqual(['agent-8', 'agent-9', 'agent-10']);
    expect(c.agents[2]).toMatchObject({ id: 'agent-3', name: 'Green' });
  });

  it('removeAgent frees that slot, and the next agent added takes it back in its place', () => {
    let c = addAgent(addAgent(initialSetup()));
    c = removeAgent(c, 'agent-2');
    expect(colours(c)).toEqual(['red', 'green']);
    c = addAgent(c);
    expect(colours(c)).toEqual(['red', 'blue', 'green']);
    expect(c.agents[1]).toMatchObject({ id: 'agent-2', name: 'Blue' });
  });

  it('never removes the last agent', () => {
    const c = initialSetup();
    expect(removeAgent(c, 'agent-1').agents).toHaveLength(1);
  });

  it('a new agent starts with the last agent\'s model and its own fresh settings', () => {
    let c = setAgentProvider(initialSetup(), 'agent-1', 'fake');
    c = setAgentModel(c, 'agent-1', 'fake');
    c = setAgentPrompt(setAgentField(c, 'agent-1', 'onReset', 'from_scratch'), 'agent-1', 'Be brave.');
    const blue = addAgent(c).agents[1];
    expect(blue).toMatchObject({ provider: 'fake', model: 'fake', prompt: '', onReset: 'keep_notebook' });
    expect(addAgent(setStartingPoint(c, 'classic')).agents[1].prompt).toBe(CLASSIC_SOUL);
  });

  it('removing the police officer clears the choice', () => {
    let c = addAgent(initialSetup());
    c = { ...c, world: { ...c.world, law: { ...c.world.law, enforcement: 'police', officer: 'agent-2' } } };
    expect(removeAgent(c, 'agent-2').world.law.officer).toBeNull();
  });

  it('setAgentField sets one agent\'s memory setting', () => {
    const c = setAgentField(addAgent(initialSetup()), 'agent-2', 'onReset', 'from_scratch');
    expect(c.agents.map((a) => a.onReset)).toEqual(['keep_notebook', 'from_scratch']);
  });

  it('setTalk switches talking on and off', () => {
    const c = setStartingPoint(initialSetup(), 'custom');
    expect(setTalk(c, false).world.abilities.talk).toBe(false);
    expect(setTalk(setTalk(c, false), true).world.abilities.talk).toBe(true);
  });

  it('setBuildCraft switches building and crafting on and off, and leaves talking as it was (Task 6.4)', () => {
    const c = setStartingPoint(initialSetup(), 'custom');
    expect(c.world.abilities).toEqual({ talk: true, buildCraft: true });          // kept from the Full island
    expect(setBuildCraft(c, false).world.abilities).toEqual({ talk: true, buildCraft: false });
    expect(setBuildCraft(setBuildCraft(c, false), true).world.abilities.buildCraft).toBe(true);
    const classic = setIsland(c, 'classic');
    expect(setBuildCraft(setBuildCraft(classic, false), true).world.abilities).toEqual({ talk: true, buildCraft: true });
  });

  it('Custom sets each vital, the hurt-themselves rule, death, zombies and each daily event on its own (Task 3.8)', () => {
    let c = setStartingPoint(initialSetup(), 'custom');
    expect(c.world.vitals).toEqual({ hunger: true, thirst: true, sleep: true, health: true });   // kept from the Full island
    c = setVital(c, 'thirst', false);
    expect(c.world.vitals).toEqual({ hunger: true, thirst: false, sleep: true, health: true });
    c = setHurtSelf(c, true);
    expect(c.world.rules).toEqual({ hurtSelf: true });
    c = setDeath(c, 'out_until_reset');
    expect(c.world.death).toBe('out_until_reset');
    c = setZombies(c, true);
    expect(c.world.events.zombies).toBe(true);
    c = setDailyEvent(c, 'fog', false);
    expect(c.world.events.daily).toEqual({ storm: true, crate: true, heatwave: true, fog: false, fish_run: true, shooting_stars: true });
    expect(c.world.startingPoint).toBe('custom');
    expect(c.world.island).toBe('full');
  });

  it('cleanName never splits an emoji in half', () => {
    const name = cleanName('😀'.repeat(30));
    expect([...name]).toHaveLength(NAME_MAX);
    expect(name).toBe('😀'.repeat(NAME_MAX));
  });

  it('says which agent needs a key, in plain words', () => {
    let c = addAgent(addAgent(initialSetup()));
    c = setAgentProvider(c, 'agent-2', 'anthropic');
    c = setAgentProvider(c, 'agent-3', 'ollama');
    const none = { openrouter: false, ollama: false, anthropic: false, openai: false, fake: false };
    expect(keyProblems(c, none)).toEqual([
      'Red needs an OpenRouter key. Add it in Settings.',
      'Blue needs an Anthropic key. Add it in Settings.',
    ]);
    expect(keyProblems(setAgentProvider(c, 'agent-1', 'openai'), { ...none, anthropic: true })).toEqual([
      'Red needs an OpenAI key. Add it in Settings.',
    ]);
    expect(keyProblems(c, null)).toEqual([]);              // still loading: nothing to say yet
  });

  // Ruling OR: one missing key is one line, however many agents use it.
  it('says a missing key once for all the agents that use it', () => {
    let c = initialSetup();
    for (let i = 1; i < 10; i++) c = addAgent(c);
    const none = { openrouter: false, ollama: false, anthropic: false, openai: false, fake: false };
    expect(keyProblems(c, none)).toEqual(['10 agents need an OpenRouter key. Add it in Settings.']);
    c = setAgentProvider(setAgentProvider(c, 'agent-9', 'anthropic'), 'agent-10', 'anthropic');
    expect(keyProblems(c, none)).toEqual([
      '8 agents need an OpenRouter key. Add it in Settings.',
      '2 agents need an Anthropic key. Add it in Settings.',
    ]);
  });
});

describe('setupModel: the law (Task 4.8)', () => {
  it('says how long the 3 island-clock hours of jail last in run time, for each day length (Ruling EF)', () => {
    expect(jailRunTime(30)).toBe('3.75 minutes of the run with a 30-minute day');
    expect(jailRunTime(60)).toBe('7.5 minutes of the run with a 60-minute day');
    expect(jailRunTime(180)).toBe('22.5 minutes of the run with a 3-hour day');
    expect(jailRunTime(1440)).toBe('3 hours of the run with a 24-hour day');
  });

  const police = (c: RunConfig) => setOfficer(setEnforcement(c, 'police'), 'agent-2');

  it('sets the enforcement and the officer; laws only forgets the officer', () => {
    let c = police(addAgent(setStartingPoint(initialSetup(), 'big')));
    expect(c.world.law).toMatchObject({ enforcement: 'police', officer: 'agent-2' });
    c = setEnforcement(c, 'laws_only');
    expect(c.world.law).toMatchObject({ enforcement: 'laws_only', officer: null });
  });

  it('switches each of the four acts on and off on its own', () => {
    let c = setIllegal(initialSetup(), 'theft', false);
    expect(c.world.law.illegal).toEqual({ theft: false, violence: true, arson_vandalism: true, trespassing: true });
    c = setIllegal(setIllegal(c, 'arson_vandalism', false), 'theft', true);
    expect(c.world.law.illegal).toEqual({ theft: true, violence: true, arson_vandalism: false, trespassing: true });
  });

  it('keeps the law when another island is picked, except that the Classic island has no police', () => {
    const c = setIllegal(police(addAgent(initialSetup())), 'violence', false);
    const big = setStartingPoint(c, 'big');
    expect(big.world.island).toBe('big');
    expect(big.world.law).toEqual(c.world.law);
    expect(setStartingPoint(c, 'custom').world.law).toEqual(c.world.law);
    const classic = setStartingPoint(c, 'classic');
    expect(classic.world.law).toEqual({ enforcement: 'laws_only', officer: null, illegal: c.world.law.illegal });
    const customClassic = setIsland(setStartingPoint(c, 'custom'), 'classic');
    expect(customClassic.world.law).toEqual({ enforcement: 'laws_only', officer: null, illegal: c.world.law.illegal });
    expect(setIsland(setStartingPoint(c, 'custom'), 'big').world.law).toEqual(c.world.law);
  });
});

describe('setupModel: places and money (Task 5.4)', () => {
  const custom = () => setStartingPoint(initialSetup(), 'custom');
  const ready = (c: RunConfig): RunConfig => ({ ...c, agents: c.agents.map((a) => ({ ...a, model: 'm' })) });

  it('switches each place on and off on its own', () => {
    let c = custom();
    expect(c.world.places).toEqual({ market: true, onsen: true, port: true });   // kept from the Full island
    c = setPlace(c, 'onsen', false);
    expect(c.world.places).toEqual({ market: true, onsen: false, port: true });
    c = setPlace(setPlace(c, 'port', false), 'onsen', true);
    expect(c.world.places).toEqual({ market: true, onsen: true, port: false });
  });

  it('switching Money off switches the market off; the market needs money to come back on', () => {
    let c = setMoney(custom(), false);
    expect(c.world.money).toBe(false);
    expect(c.world.places).toEqual({ market: false, onsen: true, port: true });
    expect(validateRunConfig(ready(c))).toEqual([]);
    expect(setPlace(c, 'market', true).world.places.market).toBe(false);
    c = setMoney(c, true);
    expect(c.world.places.market).toBe(false);                 // Money on again leaves the choice to the owner
    c = setPlace(c, 'market', true);
    expect(c.world.places.market).toBe(true);
    expect(validateRunConfig(ready(c))).toEqual([]);
  });

  it('the Classic island has no market, onsen or port: picking it switches them off, and they stay off there', () => {
    expect([hasPlaces('classic'), hasPlaces('full'), hasPlaces('big')]).toEqual([false, true, true]);
    const c = setIsland(custom(), 'classic');
    expect(c.world.places).toEqual({ market: false, onsen: false, port: false });
    expect(setPlace(c, 'port', true).world.places.port).toBe(false);
    expect(c.world.money).toBe(true);                          // money works without a market: agents can still pay and trade
    expect(setPlace(setIsland(c, 'big'), 'port', true).world.places.port).toBe(true);
  });

  it('leaving the Classic island brings its places back: all on, the market only with Money on', () => {
    const classic = setIsland(custom(), 'classic');
    expect(setIsland(classic, 'full').world.places).toEqual({ market: true, onsen: true, port: true });
    expect(setIsland(setMoney(classic, false), 'big').world.places).toEqual({ market: false, onsen: true, port: true });
    // Between the Full and Big islands, the owner's own choice stays.
    const chosen = setPlace(custom(), 'onsen', false);
    expect(setIsland(chosen, 'big').world.places).toEqual({ market: true, onsen: false, port: true });
  });
});

describe('setupModel: tool switches (Task 7.1)', () => {
  it('switches a tool off and on again for the whole run; a locked tool stays on', () => {
    const c = initialSetup();
    expect(c.world.toolsOff).toEqual([]);
    const off = setToolOn(c, 'attack', false);
    expect(off.world.toolsOff).toEqual(['attack']);
    expect(c.world.toolsOff).toEqual([]);                      // the setup it came from is left as it was
    expect(setToolOn(off, 'attack', false).world.toolsOff).toEqual(['attack']);
    expect(setToolOn(setToolOn(off, 'smash', false), 'attack', true).world.toolsOff).toEqual(['smash']);
    expect(setToolOn(c, 'go_to', false)).toBe(c);
    expect(setToolOn(c, 'go_to', false).world.toolsOff).toEqual([]);
  });
});

describe('setupModel: Stage 7 (Task 7.9)', () => {
  it('sets one agent\'s sex, and leaves the others as they were', () => {
    let c = addAgent(initialSetup());
    expect(c.agents.map((a) => a.sex)).toEqual(['none', 'none']);
    c = setSex(setSex(c, 'agent-1', 'female'), 'agent-2', 'male');
    expect(c.agents.map((a) => a.sex)).toEqual(['female', 'male']);
    expect(setSex(c, 'agent-1', 'none').agents.map((a) => a.sex)).toEqual(['none', 'male']);
  });

  it('sets one agent\'s powers, each once and in the order of the list on the card', () => {
    let c = addAgent(initialSetup());
    c = setPowers(c, 'agent-2', ['sway_mood', 'read_mind', 'sway_mood']);
    expect(c.agents.map((a) => a.powers)).toEqual([[], ['read_mind', 'sway_mood']]);
    expect(setPowers(c, 'agent-2', []).agents[1].powers).toEqual([]);
  });

  it('switches Relationships and "Agents can talk to you" on and off, and both start off', () => {
    const c = initialSetup();
    expect([c.world.relationships, c.world.prayers]).toEqual([false, false]);
    expect(setRelationships(c, true).world.relationships).toBe(true);
    expect(setPrayers(c, true).world.prayers).toBe(true);
    expect(setPrayers(setPrayers(c, true), false).world.prayers).toBe(false);
  });

  it('keeps both switches when another starting point is picked, as it keeps the law', () => {
    const c = setPrayers(setRelationships(initialSetup(), true), true);
    for (const sp of ['classic', 'big', 'custom'] as const) {
      const next = setStartingPoint(c, sp);
      expect([next.world.relationships, next.world.prayers]).toEqual([true, true]);
    }
  });

  it('"Agents notice looks" (Task 8.0d): off by default, on and off again, and another starting point keeps it', () => {
    const c = initialSetup();
    expect(c.world.noticeLooks).toBe(false);
    const on = setNoticeLooks(c, true);
    expect(on.world.noticeLooks).toBe(true);
    expect(setNoticeLooks(on, false).world.noticeLooks).toBe(false);
    for (const sp of ['classic', 'full', 'big', 'custom'] as const) expect(setStartingPoint(on, sp).world.noticeLooks, sp).toBe(true);
  });

  it('"Company and fun" (Task 4.10): on with the Full and Big cards, off with Classic, and the Vitals check switches it', () => {
    const c = initialSetup();
    expect(c.world.socialNeeds).toBe(true);
    expect(setSocialNeeds(c, false).world.socialNeeds).toBe(false);
    expect(setSocialNeeds(setSocialNeeds(c, false), true).world.socialNeeds).toBe(true);
    expect(setStartingPoint(c, 'classic').world.socialNeeds).toBe(false);
    expect(setStartingPoint(setStartingPoint(c, 'classic'), 'big').world.socialNeeds).toBe(true);
    expect(setStartingPoint(setSocialNeeds(c, false), 'custom').world.socialNeeds).toBe(false);   // Custom keeps what it was given
  });

  it('Smarter agents (Task 8.0h): on by default (Task 4.7); off and on again ticks nothing new; a part can be unticked; another starting point keeps it all', () => {
    const c = initialSetup();
    // Stage 2 Task 2.6: thinking back is retired, so it is never ticked. Task 4.7 (Ruling LI P9): on in every preset.
    expect(c.world.smarter).toEqual({ on: true, dayPlans: true, thinkBack: false, remember: true });
    const off = setSmarter(c, { on: false });
    expect(off.world.smarter).toEqual({ on: false, dayPlans: true, thinkBack: false, remember: true });
    for (const sp of ['classic', 'full', 'big', 'custom'] as const) expect(setStartingPoint(off, sp).world.smarter, sp).toEqual(off.world.smarter);
    const on = setSmarter(off, { on: true });
    expect(on.world.smarter).toEqual({ on: true, dayPlans: true, thinkBack: false, remember: true });
    const noPlans = setSmarter(on, { dayPlans: false });
    expect(noPlans.world.smarter).toEqual({ on: true, dayPlans: false, thinkBack: false, remember: true });
    for (const sp of ['classic', 'full', 'big', 'custom'] as const) expect(setStartingPoint(noPlans, sp).world.smarter, sp).toEqual(noPlans.world.smarter);
  });

  it('switches a whole group of tools on or off, leaving locked tools and superpowers alone', () => {
    const c = initialSetup();
    const off = setToolGroupOn(c, 'look', false);
    expect(off.world.toolsOff).toEqual(['check_map', 'examine', 'listen', 'read_book']);   // look_around is locked
    expect(setToolGroupOn(off, 'look', true).world.toolsOff).toEqual([]);
    expect(setToolGroupOn(setToolOn(c, 'kick', false), 'look', true).world.toolsOff).toEqual(['kick']);
    expect(setToolGroupOn(c, 'powers', false).world.toolsOff).toEqual([]);
    expect(setToolGroupOn(c, 'move', false).world.toolsOff).toEqual(['climb_tree', 'dive', 'follow', 'hide', 'jump', 'sit']);
  });
});

describe("setupModel: the owner's tool switches across starting points (Task 7.9, Ruling HU)", () => {
  const extras = extraTools();
  /** The owner, as the New run screen keeps it: the setup, and every switch it flipped, remembered apart from the card's. */
  function owner(c: RunConfig = initialSetup()) {
    let choices: ToolChoices = {};
    let config = c;
    return {
      flip(names: string[], on: boolean) { choices = chooseTools(choices, names, on); config = names.reduce((x, n) => setToolOn(x, n, on), config); },
      pick(sp: RunConfig['world']['startingPoint']) { config = setStartingPoint(config, sp, choices); },
      get off() { return config.world.toolsOff; },
    };
  }
  const without = (names: string[], drop: string) => names.filter((n) => n !== drop);

  it("Classic, then Custom, then Full or Big: the Classic card's batch tools come back on, and the owner's kick stays off", () => {
    const o = owner();
    o.flip(['kick'], false);
    o.pick('classic');
    expect(o.off).toEqual(extras);                           // kick is a batch tool: off either way
    o.pick('custom');
    expect(o.off).toEqual(extras);                           // Custom shows the same list
    o.pick('full');
    expect(o.off).toEqual(['kick']);
    o.pick('custom');
    o.pick('big');
    expect(o.off).toEqual(['kick']);
    const fresh = owner();
    fresh.pick('classic');
    fresh.pick('custom');
    fresh.pick('big');
    expect(fresh.off).toEqual([]);                            // the owner switched nothing: Big has every tool on
  });

  it('Full, then Classic, then Full: a batch tool the owner switched off stays off', () => {
    const o = owner();
    o.flip(['kick'], false);
    o.pick('classic');
    o.pick('full');
    expect(o.off).toEqual(['kick']);
  });

  it('a batch tool the owner switched on stays on wherever the Classic card switches the batch tools off', () => {
    const o = owner(setStartingPoint(initialSetup(), 'classic'));
    o.flip(['kick'], true);
    expect(o.off).toEqual(without(extras, 'kick'));
    o.pick('full');
    expect(o.off).toEqual([]);
    o.pick('classic');
    expect(o.off).toEqual(without(extras, 'kick'));
  });

  it('keeps any other switch the owner flipped, through every card', () => {
    const o = owner();
    o.flip(['attack'], false);
    o.pick('big');
    expect(o.off).toEqual(['attack']);
    o.pick('classic');
    expect(o.off).toEqual([...extras, 'attack'].sort());
    o.pick('full');
    expect(o.off).toEqual(['attack']);
    o.flip(['attack'], true);
    o.pick('big');
    expect(o.off).toEqual([]);
  });

  it("remembers only tools with a switch, and a group's switches are its own tools that have one", () => {
    expect(chooseTools({}, ['go_to', 'read_mind', 'kick'], false)).toEqual({ kick: false });
    expect(chooseTools({ kick: false }, ['kick', 'tag'], true)).toEqual({ kick: true, tag: true });
    expect(switchableTools('look')).toEqual(['examine', 'check_map', 'read_book', 'listen']);
    expect(switchableTools('powers')).toEqual([]);
  });

  it("without the owner's switches a card gives its own list, as before", () => {
    expect(setStartingPoint(initialSetup(), 'classic').world.toolsOff).toEqual(extras);
    expect(setStartingPoint(setStartingPoint(initialSetup(), 'classic'), 'full').world.toolsOff).toEqual([]);
  });
});

describe('the goal and one prompt for everyone (Task 8.0i, spec §16.1-§16.2)', () => {
  const three = (): RunConfig => addAgent(addAgent(setAgentPrompt(initialSetup(), 'agent-1', 'kind')));

  it(`"Use for every agent" gives every agent that agent's prompt, and the old prompts can be put back`, () => {
    const c = setAgentPrompt(three(), 'agent-3', 'curious');
    const before = Object.fromEntries(c.agents.map((a) => [a.id, a.prompt]));
    const all = copyPromptToAll(c, 'agent-1');
    expect(all.agents.map((a) => a.prompt)).toEqual(['kind', 'kind', 'kind']);
    expect(copyPromptToAll(c, 'agent-3').agents.map((a) => a.prompt)).toEqual(['curious', 'curious', 'curious']);
    expect(setPrompts(all, before).agents.map((a) => a.prompt)).toEqual(['kind', '', 'curious']);
    expect(setPrompts(removeAgent(all, 'agent-2'), before).agents.map((a) => a.prompt)).toEqual(['kind', 'curious']);   // only agents still there
    expect(all.agents.map((a) => a.name)).toEqual(c.agents.map((a) => a.name));                                       // nothing else changes
  });

  it('"Use for every agent" and its Undo reach all ten agents (the lane merge: ten cards, Task 3.11)', () => {
    let c = initialSetup();
    while (c.agents.length < 10) c = addAgent(c);
    c = setAgentPrompt(c, 'agent-10', 'calm');
    const before = Object.fromEntries(c.agents.map((a) => [a.id, a.prompt]));
    const all = copyPromptToAll(c, 'agent-10');
    expect(all.agents.map((a) => a.prompt)).toEqual(Array(10).fill('calm'));
    expect(samePrompt(all)).toBe(true);
    expect(setPrompts(all, before).agents.map((a) => a.prompt)).toEqual(c.agents.map((a) => a.prompt));
    // A ready-made personality on the tenth card (Task 4.11), over its own words, and its Undo: agent-10 alone changes.
    const picked = pickPersonality('calm', 'maker', null);
    const made = setAgentPrompt(c, 'agent-10', picked.prompt);
    expect(made.agents.map((a) => a.prompt)).toEqual([...c.agents.slice(0, 9).map((a) => a.prompt), picked.prompt]);
    expect(picked.undo?.words).toBe('calm');
    expect(setAgentPrompt(made, 'agent-10', picked.undo!.words).agents.map((a) => a.prompt)).toEqual(c.agents.map((a) => a.prompt));
  });

  it('says when every agent has the same prompt (two or more agents, and some words)', () => {
    expect(samePrompt(three())).toBe(false);
    expect(samePrompt(copyPromptToAll(three(), 'agent-1'))).toBe(true);
    expect(samePrompt(initialSetup())).toBe(false);
    expect(samePrompt(addAgent(initialSetup()))).toBe(false);
  });

  it('sets the goal, or none; another starting point keeps it', () => {
    const c = setGoal(initialSetup(), { id: 'fish', n: 3, place: null, text: null });
    expect(c.goal).toEqual({ id: 'fish', n: 3, place: null, text: null });
    expect(setGoal(c, null).goal).toBeNull();
    for (const sp of ['classic', 'full', 'big', 'custom'] as const) expect(setStartingPoint(c, sp).goal, sp).toEqual(c.goal);
    expect(initialSetup().goal).toBeNull();
    expect(validateRunConfig({ ...c, agents: c.agents.map((a) => ({ ...a, model: 'm' })) })).toEqual([]);
  });
});

describe('a setup opened again with "Run again with a change" (Task 8.0j)', () => {
  it("reads the owner's tool switches back from the setup, so picking another card keeps them", () => {
    const full = setToolOn(setToolOn(initialSetup(), 'attack', false), 'kick', false);
    expect(toolChoicesOf(full)).toEqual({ attack: false, kick: false });
    expect(setStartingPoint(full, 'big', toolChoicesOf(full)).world.toolsOff).toEqual(['attack', 'kick']);
    const classic = setToolOn(setStartingPoint(initialSetup(), 'classic'), 'kick', true);
    expect(toolChoicesOf(classic)).toEqual({ kick: true });
    expect(setStartingPoint(classic, 'classic', toolChoicesOf(classic)).world.toolsOff).toEqual(extraTools().filter((n) => n !== 'kick'));
    const custom = setStartingPoint(setToolOn(initialSetup(), 'attack', false), 'custom');
    expect(toolChoicesOf(custom)).toEqual({ attack: false });
    expect(toolChoicesOf(initialSetup())).toEqual({});
  });
});

describe('setupModel: looks (Task 8.0c)', () => {
  it("sets one agent's looks and leaves the others as they were; a new agent wears its slot's default", () => {
    let c = addAgent(initialSetup());
    expect(c.agents.map((a) => a.appearance)).toEqual([defaultAppearance(0), defaultAppearance(1)]);
    const mine = { ...defaultAppearance(0), hair: 'ponytail' as const, outfit: 'dress' as const };
    c = setAppearance(c, 'agent-1', mine);
    expect(c.agents.map((a) => a.appearance)).toEqual([mine, defaultAppearance(1)]);
    c = removeAgent(addAgent(removeAgent(c, 'agent-2')), 'agent-1');
    expect(c.agents.map((a) => [a.id, a.appearance])).toEqual([['agent-2', defaultAppearance(1)]]);
  });
});

describe('setupModel: a spending limit needs known prices (final review C1)', () => {
  it('names each model whose price is unknown while a limit is set, as Start will refuse it', () => {
    let c = setAgentModel(setAgentProvider(initialSetup(), 'agent-1', 'openai'), 'agent-1', 'gpt-new');
    c = { ...c, spendingLimitUsd: 5 };
    expect(priceProblems(c, ['agent-1'])).toEqual(["We don't know what gpt-new costs, so the spending limit can't protect you. Pick a model with a known price."]);
    expect(priceProblems(c, [])).toEqual([]);
    expect(priceProblems({ ...c, spendingLimitUsd: null }, ['agent-1'])).toEqual([]);
    expect(priceProblems(c, null)).toEqual([]);                    // no estimate yet: Start still asks the app
  });

  it('says OpenRouter’s price list couldn’t be read, not that its models have no price, as Start does (final fix report)', () => {
    let c = setAgentModel(setAgentProvider(initialSetup(), 'agent-1', 'openrouter'), 'agent-1', 'maker/model');
    c = setAgentModel(setAgentProvider(addAgent(c), 'agent-2', 'openai'), 'agent-2', 'gpt-new');
    c = { ...c, spendingLimitUsd: 5 };
    expect(priceProblems(c, ['agent-1', 'agent-2'], true)).toEqual([OPENROUTER_PRICES_UNREAD, UNKNOWN_PRICE('gpt-new')]);
    expect(priceProblems(c, ['agent-1', 'agent-2'], false)).toEqual([UNKNOWN_PRICE('maker/model'), UNKNOWN_PRICE('gpt-new')]);
  });
});

describe('setupModel: the spending limit box (Bug check 2026-11-14 I1)', () => {
  // The box is a number input: it gives '' both when it is empty and when it can't read what is typed ("1e", "5." on an
  // Italian keyboard, "-"), and only its validity tells them apart. What it reads ("3,50" as 3.5) it gives as a number.
  it('reads an empty box as no limit, and a number as that number', () => {
    expect(limitFromBox('', false)).toBeNull();
    expect(limitFromBox('3.5', false)).toBe(3.5);
    expect(limitFromBox('0', false)).toBe(0);
    expect(limitFromBox('7', false)).toBe(7);
  });

  it("never reads a box it can't read as no limit: New run then says the limit isn't a number, and how to fix it", () => {
    const limit = limitFromBox('', true);
    expect(limit).not.toBeNull();
    const c = { ...setAgentModel(initialSetup(), 'agent-1', 'x/y'), spendingLimitUsd: limit };
    expect(setupProblems(c)).toEqual([LIMIT_UNREADABLE]);
    expect(LIMIT_UNREADABLE).toBe('The spending limit isn’t a number. Fix it, or empty the box for no limit.');
    // The setup check itself keeps its own words, for a hand-edited file (agents-shared M5).
    expect(validateRunConfig(c)).toEqual(['The spending limit must be a number of dollars.']);
  });

  it("lists the setup check's problems as they are for any other limit", () => {
    const c = setAgentModel(initialSetup(), 'agent-1', 'x/y');
    for (const limit of [null, 0, 5, -1, Infinity]) {
      expect(setupProblems({ ...c, spendingLimitUsd: limit }), String(limit)).toEqual(validateRunConfig({ ...c, spendingLimitUsd: limit }));
    }
    expect(setupProblems({ ...c, spendingLimitUsd: -1 })).toEqual(['The spending limit can’t be negative.']);
  });
});

describe('setupModel: the run length bar (Task RL)', () => {
  it('puts each stop at its own place on the bar, 1 hour at the left end and 1 week at the right', () => {
    expect([1, 2, 3, 4, 8, 16, 24, 48, 72, 168].map(lengthStop)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('puts a length off the bar (a hand-edited 12) at the nearest stop, never off the bar', () => {
    expect(lengthStop(12)).toBe(4);                                   // as near 8 as 16: the shorter
    expect(lengthStop(21)).toBe(6);
    expect(lengthStop(500)).toBe(9);
    expect(lengthStop(0)).toBe(0);
    expect(lengthStop(Number.NaN)).toBe(4);                           // unreadable: the default's stop, 8 hours
  });
});
