import { describe, expect, it } from 'vitest';
import { OPENROUTER_PRICES_UNREAD, RESETS_PROBLEM, RUN_LENGTH_PROBLEM, SAME_NAME, UNKNOWN_PRICE, type RunConfig } from '../../../shared/config';
import {
  addAgent, initialSetup, keyProblems, setAgentModel, setAgentProvider, setAgentName, setEnforcement, setIllegal, setRunField, setSmarter, setGoal,
  setupProblems, setStartingPoint, LIMIT_UNREADABLE,
} from './setupModel';
import { extrasSummary, listProblems, problemTarget, withoutModelAsks } from './startProblems';

/** A setup ready to start: one agent with a model. */
const ready = (): RunConfig => setAgentModel(initialSetup(), 'agent-1', 'some/model');
/** The one problem a setup has, and where Start sends the owner for it. */
const only = (c: RunConfig) => {
  const problems = setupProblems(c);
  expect(problems).toHaveLength(1);
  return { problem: problems[0], target: problemTarget(problems[0], c) };
};

describe('Start reasons go to their field (audit P1-1b)', () => {
  it('a ready setup has none', () => {
    expect(setupProblems(ready())).toEqual([]);
  });

  it('the run name, the spending limit, pace, resets and run settings: fields of The run', () => {
    expect(only(setRunField(ready(), 'name', '')).target).toEqual({ field: 'run-name', fold: false });
    expect(only(setRunField(ready(), 'name', 'x'.repeat(61))).target).toEqual({ field: 'run-name', fold: false });
    expect(only(setRunField(ready(), 'name', 'a\nb')).target).toEqual({ field: 'run-name', fold: false });
    expect(only(setRunField(ready(), 'spendingLimitUsd', -5)).target).toEqual({ field: 'limit', fold: false });
    expect(only(setRunField(ready(), 'spendingLimitUsd', NaN))).toEqual({ problem: LIMIT_UNREADABLE, target: { field: 'limit', fold: false } });
    expect(only(setRunField(ready(), 'resetEveryHours', 0.1)).target).toEqual({ field: 'reset-hours', fold: false });
    expect(only(setRunField(setRunField(ready(), 'lengthHours', 8), 'resetEveryHours', 9)).target).toEqual({ field: 'reset-hours', fold: false });
    expect(only(setRunField(ready(), 'paceSeconds', 1)).target).toEqual({ field: 'pace', fold: false });
    expect(only(setRunField(ready(), 'interview', { atEnd: true, custom: ['x'.repeat(500)] })).target).toEqual({ field: 'memory-check', fold: false });
  });

  it('the run length: a length off the bar goes to the bar; a 1 to 3 hour run with resets every 3 hours goes to the reset hours (Task RL)', () => {
    expect(only(setRunField(ready(), 'lengthHours', 12 as RunConfig['lengthHours']))).toEqual({ problem: RUN_LENGTH_PROBLEM, target: { field: 'run-length', fold: false } });
    for (const h of [1, 2, 3] as const) {
      expect(only(setRunField(setRunField(ready(), 'lengthHours', h), 'resetEveryHours', 3)), String(h))
        .toEqual({ problem: RESETS_PROBLEM, target: { field: 'reset-hours', fold: false } });
    }
  });

  it("an agent's name and model: that agent's own fields", () => {
    const two = setAgentModel(addAgent(ready()), 'agent-2', 'm');
    expect(only(setAgentName(two, 'agent-2', '')).target).toEqual({ field: 'agent-name:agent-2', fold: false });
    expect(only(setAgentName(two, 'agent-2', 'Red'))).toEqual({ problem: SAME_NAME, target: { field: 'agent-name:agent-1', fold: false } });
    expect(only(setAgentModel(two, 'agent-2', '')).target).toEqual({ field: 'agent-model:agent-2', fold: false });
    const unnamed = setAgentModel(setAgentName(two, 'agent-2', ''), 'agent-2', '');
    const problems = setupProblems(unnamed);
    expect(problems).toContain('Choose a model for the blue agent.');
    expect(problemTarget('Choose a model for the blue agent.', unnamed)).toEqual({ field: 'agent-model:agent-2', fold: false });
    expect(problemTarget('Give every agent a name.', unnamed)).toEqual({ field: 'agent-name:agent-2', fold: false });
  });

  it('the law and Smarter agents live in the folded rules, so Start opens them first', () => {
    const police = setEnforcement(addAgent(setAgentModel(ready(), 'agent-1', 'm')), 'police');
    const withModels = setAgentModel(police, 'agent-2', 'm');
    expect(only(withModels).target).toEqual({ field: 'law-officer', fold: true });
    const noActs = (['theft', 'violence', 'arson_vandalism', 'trespassing'] as const).reduce((c, k) => setIllegal(c, k, false), { ...withModels, world: { ...withModels.world, law: { ...withModels.world.law, officer: 'agent-1' } } } as RunConfig);
    expect(only(noActs).target).toEqual({ field: 'law-illegal', fold: true });
    expect(only(setEnforcement(ready(), 'police')).target).toEqual({ field: 'law-enforcement', fold: true });
    expect(only(setSmarter(ready(), { on: true, dayPlans: false, thinkBack: false, remember: false })).target).toEqual({ field: 'smarter', fold: true });
    const custom = setStartingPoint(ready(), 'custom');
    // setMoney(false) takes the market with it, so a market without money comes only from a saved setup.
    const noMoney = { ...custom, world: { ...custom.world, money: false, places: { ...custom.world.places, market: true } } };
    expect(only(noMoney).target).toEqual({ field: 'money', fold: true });
  });

  it("the goal's problems go to the goal", () => {
    const c = setGoal(ready(), { id: 'custom', n: null, place: null, text: '' });
    expect(only(c).target).toEqual({ field: 'goal', fold: false });
  });

  // Task TR (fix round 1): a setup copied from a run made on world version 2 ("Run again with a change") is checked as the
  // run Start will make (this app's versions), so a meeting place new islands don't have is named before Start, at the goal.
  it('a goal place the new run\'s island has no more (the running track) is named before Start, at the goal', () => {
    const old = { ...ready(), world: { ...ready().world, worldgenVersion: 2 } };
    const c = setGoal(old, { id: 'together', n: null, place: 'running track', text: null });
    expect(only(c)).toEqual({ problem: 'Choose a place on this island for the goal.', target: { field: 'goal', fold: false } });
    expect(setupProblems(setGoal(old, { id: 'together', n: null, place: 'pier', text: null }))).toEqual([]);
  });

  it("a key, a price or a model list: that agent's provider or model, or the limit", () => {
    const c = ready();
    const [key] = keyProblems(c, { openrouter: false, anthropic: true, openai: true, ollama: true, fake: true });
    expect(problemTarget(key, c)).toEqual({ field: 'agent-provider:agent-1', fold: false });
    expect(problemTarget(UNKNOWN_PRICE('some/model'), c)).toEqual({ field: 'agent-model:agent-1', fold: false });
    expect(problemTarget(OPENROUTER_PRICES_UNREAD, c)).toEqual({ field: 'limit', fold: false });
    // a grouped key line goes to the first agent who uses that provider
    const many = setAgentProvider(addAgent(addAgent(c)), 'agent-1', 'anthropic');
    const [grouped] = keyProblems(many, { openrouter: false, anthropic: true, openai: true, ollama: true, fake: true });
    expect(grouped).toBe('2 agents need an OpenRouter key. Add it in Settings.');
    expect(problemTarget(grouped, many)).toEqual({ field: 'agent-provider:agent-2', fold: false });
    const [down] = listProblems(c, { 'agent-1': "Ollama isn't running at http://127.0.0.1:11434." });
    expect(down).toBe("Red's models didn't load: Ollama isn't running.");
    expect(problemTarget(down, c)).toEqual({ field: 'agent-model:agent-1', fold: false });
  });

  it("a problem it doesn't know goes nowhere (it is shown as plain words)", () => {
    expect(problemTarget('Something new the app says.', ready())).toBeNull();
  });
});

describe("a model list that didn't load is a Start reason (audit P1-3)", () => {
  it("names the agent, says why in short for Ollama, and says nothing while a list loads or after it loaded", () => {
    const c = addAgent(ready());
    expect(listProblems(c, { 'agent-1': null })).toEqual([]);
    expect(listProblems(c, {})).toEqual([]);
    expect(listProblems(c, { 'agent-2': 'Could not reach OpenRouter.' })).toEqual(["Blue's models didn't load. Press Check again under its Model."]);
  });
});

describe('the folded rules say what they hold now (audit P1-1a)', () => {
  it('the defaults: laws only, Smarter agents on (Task 4.7), every tool on', () => {
    expect(extrasSummary(ready(), 0)).toBe('Laws only · Smarter agents on · All tools on');
  });

  it('whatever is on, in a few words', () => {
    let c = setAgentModel(addAgent(ready()), 'agent-2', 'm');
    c = setEnforcement(c, 'police');
    c = { ...c, world: { ...c.world, law: { ...c.world.law, officer: 'agent-2' }, relationships: true, prayers: true, noticeLooks: true } };
    c = setSmarter(c, { on: true });
    expect(extrasSummary(c, 3)).toBe('Police: Blue · Relationships · Agents can talk to you · Agents notice looks · Smarter agents on · 3 tools off');
    expect(extrasSummary(setStartingPoint(ready(), 'custom'), 1)).toBe('Your island settings · Laws only · Smarter agents on · 1 tool off');
    expect(extrasSummary(setSmarter(ready(), { on: false }), 0)).toBe('Laws only · Smarter agents off · All tools on');
  });
});

describe("an agent whose model list failed isn't also asked to choose a model (audit P1-3)", () => {
  it('drops "Choose a model for Red." while the list of Red failed, and keeps every other reason', () => {
    const c = addAgent(initialSetup());
    const problems = setupProblems(c);
    expect(problems).toEqual(['Choose a model for Red.', 'Choose a model for Blue.']);
    expect(withoutModelAsks(problems, c, { 'agent-1': 'down', 'agent-2': null })).toEqual(['Choose a model for Blue.']);
    expect(withoutModelAsks(problems, c, {})).toEqual(problems);
  });
});
