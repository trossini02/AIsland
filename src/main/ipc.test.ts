import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classicWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import { API_METHODS, DEFAULT_SETTINGS, allowlistMatchesApi } from '../shared/ipc';
import type { ToolInfo } from '../shared/toolCatalogue';
import { createDispatch, createPushThrottle, SettingsStore } from './ipc';
import { KeyStore } from './keys';
import { RunManager } from './runs';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-ipc-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); vi.useRealTimers(); });

function setup() {
  const safe = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(),
    decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8'),
  };
  const keys = new KeyStore(path.join(dir, 'keys.json'), safe);
  const settings = new SettingsStore(path.join(dir, 'settings.json'));
  const runs = {
    exportForAnalysis: vi.fn(() => ({ folder: 'f', runs: 1 })), showAnalysisFolder: vi.fn(),            // Line A2
    active: vi.fn(() => 'run-1'), pause: vi.fn(), notices: vi.fn(() => []), drop: vi.fn(() => ({ ok: true, message: 'ok' })), compareModels: vi.fn(() => []),
    message: vi.fn(() => ({ ok: true, message: 'Sent to Red.' })), inbox: vi.fn(() => []), inspect: vi.fn(() => null),
    skipInterview: vi.fn(), rank: vi.fn(), ranking: vi.fn(() => ({ order: null, revealed: false })), revealAnswers: vi.fn(), markGoal: vi.fn(),
    modelGoals: vi.fn(() => []), savedRuns: vi.fn(() => ({ runs: 2, newestSmarter: true })), setupFrom: vi.fn(() => ({ name: 'x' })), compare: vi.fn(() => ({ differences: [] })),
    deleteRun: vi.fn(async () => {}), renameRun: vi.fn(),
  };
  const openExternal = vi.fn(async () => {});
  const dispatch = createDispatch({
    keys, settings, openaiPrices: { get: () => ({}), set: vi.fn() }, runs: runs as never, devProviders: () => ['fake'], fetchFn: (async () => new Response('{}', { status: 500 })) as typeof fetch,
    openExternal,
  });
  return { dispatch, keys, settings, runs, openExternal };
}

describe('IPC dispatch', () => {
  it('passes a run delete and rename on, checking their arguments first (audit P1-6)', async () => {
    const { dispatch, runs } = setup();
    await dispatch('runs.delete', 'run-1');
    expect(runs.deleteRun).toHaveBeenCalledWith('run-1');
    await dispatch('runs.rename', 'run-1', 'Trust on the beach');
    expect(runs.renameRun).toHaveBeenCalledWith('run-1', 'Trust on the beach');
    await expect(dispatch('runs.delete', 7)).rejects.toThrow(/run id/i);
    await expect(dispatch('runs.rename', 'run-1', 7)).rejects.toThrow(/text/i);
    expect(runs.renameRun).toHaveBeenCalledTimes(1);
  });

  it("opens a provider's own key page, and nothing else (audit P1-7: the renderer names a provider, never an address)", async () => {
    const { dispatch, openExternal } = setup();
    await dispatch('keys.openPage', 'openrouter');
    await dispatch('keys.openPage', 'anthropic');
    await dispatch('keys.openPage', 'openai');
    expect(openExternal.mock.calls).toEqual([
      ['https://openrouter.ai/settings/keys'], ['https://platform.claude.com/settings/keys'], ['https://platform.openai.com/api-keys'],
    ]);
    await expect(dispatch('keys.openPage', 'ollama')).rejects.toThrow(/key page/i);
    await expect(dispatch('keys.openPage', 'https://example.com')).rejects.toThrow();
    expect(openExternal).toHaveBeenCalledTimes(3);
  });

  it('answers allowlisted methods', async () => {
    const { dispatch, runs } = setup();
    expect(await dispatch('runs.active')).toBe('run-1');
    await dispatch('runs.pause', 'run-1');
    expect(runs.pause).toHaveBeenCalledWith('run-1');
    expect(await dispatch('runs.notices', 'run-1')).toEqual([]);
    expect(runs.notices).toHaveBeenCalledWith('run-1');
    await expect(dispatch('runs.notices', 7)).rejects.toThrow(/run id/i);
    expect(await dispatch('devProviders')).toEqual(['fake']);
    await dispatch('runs.skipInterview', 'run-1');                  // Ruling IZ: the owner skips the questions
    expect(runs.skipInterview).toHaveBeenCalledWith('run-1');
    await expect(dispatch('runs.skipInterview', 7)).rejects.toThrow(/run id/i);
  });

  it('checks the arguments of an item drop before the run sees them', async () => {
    const { dispatch, runs } = setup();
    expect(await dispatch('runs.drop', 'run-1', 'ball', 3, -4)).toEqual({ ok: true, message: 'ok' });
    expect(runs.drop).toHaveBeenCalledWith('run-1', 'ball', 3, -4);
    await expect(dispatch('runs.drop', 'run-1', 'ball', Number.NaN, 0)).rejects.toThrow(/number/i);
    await expect(dispatch('runs.drop', 'run-1', 'ball', '3', 0)).rejects.toThrow(/number/i);
    await expect(dispatch('runs.drop', 'run-1', { kind: 'ball' }, 3, 0)).rejects.toThrow(/text/i);
    await expect(dispatch('runs.drop', 7, 'ball', 3, 0)).rejects.toThrow(/run id/i);
    expect(runs.drop).toHaveBeenCalledTimes(1);
  });

  it('sends the owner\'s messages and reads the prayer inbox, with checked arguments (Task 7.5, Ruling GW)', async () => {
    const { dispatch, runs } = setup();
    expect(API_METHODS).toEqual(expect.arrayContaining(['runs.message', 'runs.inbox']));
    expect(allowlistMatchesApi).toBe(true);
    expect(await dispatch('runs.message', 'run-1', 'agent-1', 'Hello', 'prayer#2')).toEqual({ ok: true, message: 'Sent to Red.' });
    expect(runs.message).toHaveBeenLastCalledWith('run-1', 'agent-1', 'Hello', 'prayer#2');
    await dispatch('runs.message', 'run-1', 'all', 'Hello all');
    expect(runs.message).toHaveBeenLastCalledWith('run-1', 'all', 'Hello all', null);
    await dispatch('runs.message', 'run-1', 'agent-5', 'Hi', null);
    expect(runs.message).toHaveBeenLastCalledWith('run-1', 'agent-5', 'Hi', null);
    for (const to of ['agent-11', 'everyone', 'Red', 7, null, undefined, ['all']]) {
      await expect(dispatch('runs.message', 'run-1', to, 'Hi'), String(to)).rejects.toThrow(/agent or everyone/i);
    }
    for (const text of [5, null, undefined, { text: 'Hi' }]) {
      await expect(dispatch('runs.message', 'run-1', 'agent-1', text)).rejects.toThrow(/text/i);
    }
    for (const replyTo of [5, {}, ['prayer#1'], true]) {
      await expect(dispatch('runs.message', 'run-1', 'agent-1', 'Hi', replyTo)).rejects.toThrow(/prayer/i);
    }
    await expect(dispatch('runs.message', 7, 'agent-1', 'Hi')).rejects.toThrow(/run id/i);
    expect(runs.message).toHaveBeenCalledTimes(3);

    expect(await dispatch('runs.inbox', 'run-1')).toEqual([]);
    expect(runs.inbox).toHaveBeenCalledWith('run-1');
    await expect(dispatch('runs.inbox', {})).rejects.toThrow(/run id/i);
  });

  it("saves and reads the owner's blind ranking through the allowlist, an order of known agent ids only (Task 8.0g)", async () => {
    const { dispatch, runs } = setup();
    expect(API_METHODS).toEqual(expect.arrayContaining(['runs.rank', 'runs.ranking', 'runs.revealAnswers']));
    await dispatch('runs.rank', 'run-1', ['agent-2', 'agent-1']);
    expect(runs.rank).toHaveBeenLastCalledWith('run-1', ['agent-2', 'agent-1']);
    for (const bad of ['agent-1', null, [], ['agent-1', 7], ['agent-11', 'agent-1'], ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5', 'agent-1']]) {
      await expect(dispatch('runs.rank', 'run-1', bad)).rejects.toThrow(/order/i);
    }
    await expect(dispatch('runs.rank', 7, ['agent-1', 'agent-2'])).rejects.toThrow(/run id/i);
    expect(runs.rank).toHaveBeenCalledTimes(1);
    expect(await dispatch('runs.ranking', 'run-1')).toEqual({ order: null, revealed: false });
    expect(runs.ranking).toHaveBeenLastCalledWith('run-1');
    await dispatch('runs.revealAnswers', 'run-1');                  // Ruling JG
    expect(runs.revealAnswers).toHaveBeenLastCalledWith('run-1');
    await expect(dispatch('runs.revealAnswers', 7)).rejects.toThrow(/run id/i);
  });

  it('gives a run\'s setup to run again and compares two runs, with checked run ids (Task 8.0j)', async () => {
    const { dispatch, runs } = setup();
    expect(API_METHODS).toEqual(expect.arrayContaining(['runs.setupFrom', 'runs.compare']));
    expect(await dispatch('runs.setupFrom', 'run-1')).toEqual({ name: 'x' });
    expect(runs.setupFrom).toHaveBeenLastCalledWith('run-1');
    await expect(dispatch('runs.setupFrom', 7)).rejects.toThrow(/run id/i);
    expect(await dispatch('runs.compare', 'run-1', 'run-2')).toEqual({ differences: [] });
    expect(runs.compare).toHaveBeenLastCalledWith('run-1', 'run-2');
    await expect(dispatch('runs.compare', 'run-1', {})).rejects.toThrow(/run id/i);
    await expect(dispatch('runs.compare', null, 'run-2')).rejects.toThrow(/run id/i);
    expect(runs.compare).toHaveBeenCalledTimes(1);
  });

  it('inspects a decision through the allowlist; whether the agent is in the run is the run\'s to say (Task 8.0a)', async () => {
    const { dispatch, runs } = setup();
    expect(API_METHODS).toContain('runs.inspect');
    expect(await dispatch('runs.inspect', 'run-1', 'agent-1', 30)).toBeNull();
    expect(runs.inspect).toHaveBeenLastCalledWith('run-1', 'agent-1', 30);
    await dispatch('runs.inspect', 'run-1', 'agent-9', 0);
    expect(runs.inspect).toHaveBeenLastCalledWith('run-1', 'agent-9', 0);
    for (const agent of [7, null, undefined, {}]) await expect(dispatch('runs.inspect', 'run-1', agent, 0)).rejects.toThrow(/agent/i);
    for (const t of ['30', null, Infinity, NaN]) await expect(dispatch('runs.inspect', 'run-1', 'agent-1', t)).rejects.toThrow(/number/i);
    await expect(dispatch('runs.inspect', 7, 'agent-1', 0)).rejects.toThrow(/run id/i);
    expect(runs.inspect).toHaveBeenCalledTimes(2);
  });

  it('reads and saves the OpenAI price table through the allowlist', async () => {
    const set = vi.fn();
    const dispatch = createDispatch({
      keys: new KeyStore(path.join(dir, 'keys.json'), { isEncryptionAvailable: () => false } as never), settings: new SettingsStore(path.join(dir, 's.json')),
      openaiPrices: { get: () => ({ a: { input: 1, output: 2, cacheRead: null, reasoning: null } }), set }, runs: {} as never, devProviders: () => [],
    });
    expect(await dispatch('prices.getOpenAI')).toEqual({ a: { input: 1, output: 2, cacheRead: null, reasoning: null } });
    await dispatch('prices.setOpenAI', { b: { input: 3, output: 4, cacheRead: null, reasoning: null } });
    expect(set).toHaveBeenCalledWith({ b: { input: 3, output: 4, cacheRead: null, reasoning: null } });
    await expect(dispatch('prices.setOpenAI', [1])).rejects.toThrow(/object/i);
  });

  it('compares models with checked filters', async () => {
    const { dispatch, runs } = setup();
    expect(await dispatch('models.compare', { island: 'big', enforcement: 'police', askMood: false, thinking: 'low', laws: 'custom' })).toEqual([]);
    expect(runs.compareModels).toHaveBeenLastCalledWith({ island: 'big', enforcement: 'police', askMood: false, thinking: 'low', laws: 'custom' });
    await dispatch('models.compare');
    expect(runs.compareModels).toHaveBeenLastCalledWith({});
    await dispatch('models.compare', { island: 'full', extra: 'ignored' });
    expect(runs.compareModels).toHaveBeenLastCalledWith({ island: 'full' });
    await dispatch('models.compare', { includePowered: true });                // Task 7.6
    expect(runs.compareModels).toHaveBeenLastCalledWith({ includePowered: true });
    await dispatch('models.compare', { smarter: true });                       // Task 8.0h
    expect(runs.compareModels).toHaveBeenLastCalledWith({ smarter: true });
    await dispatch('models.compare', { noticeLooks: false });                  // Task 8.0d
    expect(runs.compareModels).toHaveBeenLastCalledWith({ noticeLooks: false });
    await dispatch('models.compare', { noticeLooks: true });
    expect(runs.compareModels).toHaveBeenLastCalledWith({ noticeLooks: true });
    const key = '["together",null,"pier",null]';                                // Task 8.0i: a goal's key (Ruling JQ)
    await dispatch('models.compare', { goal: key });
    expect(runs.compareModels).toHaveBeenLastCalledWith({ goal: key });
    expect(await dispatch('models.goals')).toEqual([]);
    expect(runs.modelGoals).toHaveBeenCalled();
    expect(await dispatch('models.saved')).toEqual({ runs: 2, newestSmarter: true });          // Ruling NP
    expect(runs.savedRuns).toHaveBeenCalled();
    for (const bad of [{ island: 'moon' }, { enforcement: 'army' }, { askMood: 'yes' }, { thinking: 'high' }, { laws: 'none' }, { includePowered: 'yes' }, { smarter: 'on' }, { noticeLooks: 'on' }, { goal: 7 }, { goal: 'x'.repeat(2000) }, 'big', [1]]) {
      await expect(dispatch('models.compare', bad)).rejects.toThrow(/filter/i);
    }
  });

  it('passes "Split by setup" on the Models screen, and the export for analysis with its run ids, checked (Line A2)', async () => {
    const { dispatch, runs } = setup();
    await dispatch('models.compare', { bySetup: true });
    expect(runs.compareModels).toHaveBeenLastCalledWith({ bySetup: true });
    await expect(dispatch('models.compare', { bySetup: 'yes' })).rejects.toThrow(/filter/i);
    expect(API_METHODS).toEqual(expect.arrayContaining(['analysis.exportRuns', 'analysis.showFolder']));
    expect(await dispatch('analysis.exportRuns', null)).toEqual({ folder: 'f', runs: 1 });
    expect(runs.exportForAnalysis).toHaveBeenLastCalledWith(null);
    await dispatch('analysis.exportRuns', ['run-1', 'run-2']);
    expect(runs.exportForAnalysis).toHaveBeenLastCalledWith(['run-1', 'run-2']);
    for (const bad of ['run-1', [7], [''], { ids: [] }]) await expect(dispatch('analysis.exportRuns', bad)).rejects.toThrow();
    expect(runs.exportForAnalysis).toHaveBeenCalledTimes(2);
    await dispatch('analysis.showFolder');
    expect(runs.showAnalysisFolder).toHaveBeenCalled();
  });

  it("passes the owner's tick of one life of a run (Task 8.0i), checked", async () => {
    const { dispatch, runs } = setup();
    expect(API_METHODS).toContain('runs.markGoal');
    await dispatch('runs.markGoal', 'run-1', 2, true);
    expect(runs.markGoal).toHaveBeenLastCalledWith('run-1', 2, true);
    await dispatch('runs.markGoal', 'run-1', 1, false);
    expect(runs.markGoal).toHaveBeenLastCalledWith('run-1', 1, false);
    for (const [id, life, reached] of [[7, 1, true], ['run-1', 0, true], ['run-1', 1.5, true], ['run-1', '2', true], ['run-1', 2, 'yes']]) {
      await expect(dispatch('runs.markGoal', id, life, reached)).rejects.toThrow();
    }
    expect(runs.markGoal).toHaveBeenCalledTimes(2);
  });

  it('lists the tools for a setup (the Tools step, Task 7.1)', async () => {
    const runs = new RunManager({ root: dir, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {} });
    const dispatch = createDispatch({
      keys: new KeyStore(path.join(dir, 'keys.json'), { isEncryptionAvailable: () => false } as never), settings: new SettingsStore(path.join(dir, 's.json')),
      openaiPrices: { get: () => ({}), set: vi.fn() }, runs, devProviders: () => [],
    });
    const cfg: RunConfig = { ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'm')] };
    const list = (await dispatch('tools.list', cfg)) as ToolInfo[];
    expect(list.find((t) => t.name === 'say')).toMatchObject({ available: false, reason: 'Needs talking switched on and more than one agent.', on: true });
    expect(list.find((t) => t.name === 'go_to')).toMatchObject({ available: true, locked: true, on: true });
    // A setup without the switches is read as one saved before them (normalizeRunConfig): the same list.
    const old = JSON.parse(JSON.stringify(cfg)) as RunConfig;
    delete (old.world as Partial<RunConfig['world']>).toolsOff;
    expect(await dispatch('tools.list', old)).toEqual(list);
    // "Run again" of a run made on a version-1 Full island: the list is the new run's, which gets a house per agent (Task 3.4).
    const again: RunConfig = { ...defaultRunConfig({ ...fullWorld(1), worldgenVersion: 1 }), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] };
    const offered = (await dispatch('tools.list', again)) as ToolInfo[];
    for (const name of ['invite_home', 'uninvite_home']) expect(offered.find((t) => t.name === name), name).toMatchObject({ available: true, reason: null });
    await expect(dispatch('tools.list', 'classic')).rejects.toThrow(/object/i);
    // A setup that can't be read is refused in plain words, never with the raw error (as runs.start refuses it).
    for (const bad of [{}, { world: {} }, { ...cfg, world: { ...cfg.world, abilities: null } }]) {
      const error = await dispatch('tools.list', bad).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(TypeError);
      expect((error as Error).message).toBe('That run setup could not be read.');
    }
    expect(API_METHODS).toContain('tools.list');
    expect(allowlistMatchesApi).toBe(true);                                    // the compile-time check holds with it
  });

  it('rejects anything else', async () => {
    const { dispatch } = setup();
    for (const m of ['constructor', '__proto__', 'keys.get', 'runs.markCrashedRunsPaused', 'keys', 'process.exit', 42 as never]) {
      await expect(dispatch(m)).rejects.toThrow(/Unknown method/);
    }
    expect(API_METHODS).not.toContain('keys.get');
  });

  it('never hands keys back: status is booleans only', async () => {
    const { dispatch } = setup();
    expect(await dispatch('keys.set', 'openrouter', 'sk-secret')).toEqual({ ok: true });
    const status = (await dispatch('keys.status')) as Record<string, boolean>;
    expect(status.openrouter).toBe(true);
    expect(Object.values(status).every((v) => typeof v === 'boolean')).toBe(true);
    expect(JSON.stringify(status)).not.toContain('sk-secret');
    expect(await dispatch('keys.test', 'ollama')).toMatchObject({ ok: false });
  });

  it('asks for a key before testing it, for every provider that takes one', async () => {
    const { dispatch } = setup();
    expect(await dispatch('keys.test', 'openrouter')).toEqual({ ok: false, message: 'Save your OpenRouter key first.' });
    expect(await dispatch('keys.test', 'anthropic')).toEqual({ ok: false, message: 'Save your Anthropic key first.' });
    expect(await dispatch('keys.test', 'openai')).toEqual({ ok: false, message: 'Save your OpenAI key first.' });
  });

  it('checks argument types', async () => {
    const { dispatch } = setup();
    await expect(dispatch('keys.set', 'nope', 'x')).rejects.toThrow(/provider/i);
    await expect(dispatch('keys.set', 'openrouter', 5)).rejects.toThrow(/text/i);
    await expect(dispatch('runs.pause', {})).rejects.toThrow(/run id/i);
  });

  it('stores settings', async () => {
    const { dispatch } = setup();
    expect(await dispatch('settings.get')).toEqual(DEFAULT_SETTINGS);
    // Task 8.1: the settings now also say whether the welcome was dismissed (false until then), so the whole object is pinned.
    expect(await dispatch('settings.set', { ollamaUrl: 'http://10.0.0.5:11434' })).toEqual({ ollamaUrl: 'http://10.0.0.5:11434', welcomeSeen: false });
    expect(new SettingsStore(path.join(dir, 'settings.json')).get().ollamaUrl).toBe('http://10.0.0.5:11434');
    await expect(dispatch('settings.set', { ollamaUrl: 'file:///etc' })).rejects.toThrow(/address/i);
  });

  it('shows the welcome until it is dismissed, and keeps that through other settings (Task 8.1)', async () => {
    const { dispatch } = setup();
    expect(DEFAULT_SETTINGS.welcomeSeen).toBe(false);
    expect(((await dispatch('settings.get')) as { welcomeSeen: boolean }).welcomeSeen).toBe(false);
    expect(await dispatch('settings.set', { welcomeSeen: true })).toEqual({ ollamaUrl: DEFAULT_SETTINGS.ollamaUrl, welcomeSeen: true });
    // Saving the Ollama address afterwards keeps it, and so does the next launch (a new store on the same file).
    await dispatch('settings.set', { ollamaUrl: 'http://10.0.0.5:11434' });
    expect(new SettingsStore(path.join(dir, 'settings.json')).get()).toEqual({ ollamaUrl: 'http://10.0.0.5:11434', welcomeSeen: true });
    // Only a real yes or no is kept.
    await expect(dispatch('settings.set', { welcomeSeen: 'yes' })).rejects.toThrow(/welcome/i);
  });

  it('reads an older settings file, with no welcome flag, as not seen (Task 8.1)', () => {
    fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ ollamaUrl: 'http://10.0.0.7:11434' }));
    expect(new SettingsStore(path.join(dir, 'old.json')).get()).toEqual({ ollamaUrl: 'http://10.0.0.7:11434', welcomeSeen: false });
  });
});

describe('push throttle', () => {
  it('sends live at most twice a second, status changes at once, other events as they come', () => {
    vi.useFakeTimers();
    const sent: [string, unknown][] = [];
    const push = createPushThrottle((ch, p) => sent.push([ch, p]));
    const live = (status: string, n: number) => ({ status, n }) as never;
    push('live', live('running', 1), 'r');
    push('live', live('running', 2), 'r');
    push('live', live('running', 3), 'r');
    expect(sent.filter((s) => s[0] === 'live')).toHaveLength(1);
    push('frame', 'f1' as never, 'r'); push('delta', 'd1' as never, 'r'); push('feed', 'x1' as never, 'r');
    expect(sent.map((s) => s[0])).toEqual(['live', 'frame', 'delta', 'feed']);
    vi.advanceTimersByTime(500);
    expect(sent.filter((s) => s[0] === 'live').map((s) => (s[1] as { n: number }).n)).toEqual([1, 3]);
    push('live', live('paused', 4), 'r');
    expect(sent.filter((s) => s[0] === 'live')).toHaveLength(3);
  });

  it('sends every push with its run id, and throttles the live state of each run on its own (final review I2)', () => {
    vi.useFakeTimers();
    const sent: [string, unknown, string][] = [];
    const push = createPushThrottle((ch, p, runId) => sent.push([ch, p, runId]));
    const live = (n: number) => ({ status: 'running', n }) as never;
    push('frame', 'f' as never, 'run-b');
    push('delta', 'd' as never, 'run-b');
    push('feed', 'x' as never, 'run-a');
    expect(sent).toEqual([['frame', 'f', 'run-b'], ['delta', 'd', 'run-b'], ['feed', 'x', 'run-a']]);
    sent.length = 0;
    push('live', live(1), 'run-a');
    push('live', live(2), 'run-b');                  // another run's first state goes at once
    push('live', live(3), 'run-a');
    push('live', live(4), 'run-b');
    vi.advanceTimersByTime(500);
    // Neither run's latest state is lost to the other's.
    expect(sent.map(([, p, id]) => `${id}:${(p as { n: number }).n}`)).toEqual(['run-a:1', 'run-b:2', 'run-a:3', 'run-b:4']);
  });
});
