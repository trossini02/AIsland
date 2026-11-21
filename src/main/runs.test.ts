import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import {
  ALL_ILLEGAL, NO_SAVE_POINT, RULES_VERSION, SMARTER_OFF, WORLDGEN_VERSION, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig,
} from '../shared/config';
import { DEFAULT_SETTINGS, type PushEvents } from '../shared/ipc';
import type { LiveState } from '../shared/live';
import { runFor, type Driver } from '../run/controller';
import { chanceText, FEW_LIVES, fisherExact } from '../run/experiments';
import { OLDER_APP } from '../run/interview';
import { RunStore } from '../run/store';
import { RunManager } from './runs';

/** A heavy test: it makes runs end to end (islands built, hundreds of island seconds). About 1.5 s alone, so the 5 s default left no room under a full parallel suite (Task 8.1 fix round 1, review minor 9). */
const HEAVY_MS = 20_000;
// Nearly every test here makes a run (an island built, island seconds stepped): beside a full parallel suite one took up
// to 6.6 s, over the 5 s default, so each test here has HEAVY_MS (H1: load flakes).
vi.setConfig({ testTimeout: HEAVY_MS });
/** What Stop says when the run's files can't be saved (review M1): plain words, never the raw error with a local path. */
const STOP_FAILED = /^The run could not be stopped\. Try again \(details are in the log\)\.$/;

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-runs-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
// The memory check (Task 8.0f) is off here: these tests read summary.json and active() straight after a stop. Its own tests turn it on.
const cfg = (): RunConfig => ({
  // Smarter agents off (on in every preset since Task 4.7): compareModels with no Smarter filter counts only runs with it off (Ruling FG).
  ...defaultRunConfig({ ...classicWorld(1), smarter: { ...SMARTER_OFF } }), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
});
const asking = (): RunConfig => ({ ...cfg(), interview: { atEnd: true, custom: ['Who was your favourite and why?'] } });

interface Pushed { ch: keyof PushEvents; p: unknown; runId: string }
function manager(extra: Partial<ConstructorParameters<typeof RunManager>[0]> = {}) {
  const pushed: Pushed[] = [];
  const m = new RunManager({
    root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS,
    push: (ch, p, runId) => pushed.push({ ch, p, runId }),
    driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true,
    ...extra,
  });
  return { m, pushed };
}

describe('RunManager', () => {
  it('starts a run and reports it as active', () => {
    const { m, pushed } = manager();
    const r = m.start(cfg());
    expect(r.ok).toBe(true);
    expect(r.runId).toBeTruthy();
    expect(m.active()).toBe(r.runId);
    expect(m.isRunning()).toBe(true);
    expect(m.list().map((x) => x.id)).toEqual([r.runId]);
    expect(pushed.some((e) => e.ch === 'live')).toBe(true);
  });

  it('sends every push of a run with its id, so a screen can drop those of another run (final review I2)', async () => {
    const { m, pushed } = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 12);
    expect(['live', 'frame', 'feed'].every((ch) => pushed.some((e) => e.ch === ch))).toBe(true);
    expect(pushed.every((e) => e.runId === id)).toBe(true);
  });

  it('gives every agent of one provider kind the same provider, and each run its own (format memory per model per run)', async () => {
    const made: string[] = [];
    const { m } = manager({ providerFactory: (a) => { made.push(a.provider); return new FakeProvider(); } });
    const three = { ...cfg(), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake'), defaultAgent(2, 'fake', 'other')] };
    const first = m.start(three);
    expect(first.ok).toBe(true);
    expect(made).toEqual(['fake']);
    m.stop(first.runId!);
    expect(m.start(three).ok).toBe(true);
    expect(made).toEqual(['fake', 'fake']);
  });

  describe('a run that cannot start', () => {
    const failWith = (message: string) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { m } = manager({ providerFactory: () => { throw new Error(message); } });
      const r = m.start(cfg());
      return { m, r, log };
    };
    afterEach(() => { vi.restoreAllMocks(); });

    it('says so in plain words, leaves nothing behind and logs the details', () => {
      const { m, r, log } = failWith('Some odd internal failure');
      expect(r.ok).toBe(false);
      expect(r.errors).toEqual(['The run could not start. Try again, or pick another island or seed (details are in the log).']);
      expect(m.active()).toBeNull();
      expect(m.list()).toEqual([]);
      expect(fs.readdirSync(root)).toEqual([]);
      expect(log).toHaveBeenCalled();
    });

    it('names a network failure in plain words, with no technical text', () => {
      const { r } = failWith('fetch failed: ECONNREFUSED 127.0.0.1:11434');
      expect(r.errors?.[0]).toBe('The run could not start: a model service could not be reached. Check your internet connection (and that Ollama is running), then try again.');
    });

    it('never shows a key or a raw error, and does not log a key', () => {
      const { r, log } = failWith('HTTP 500 from https://x.test with Bearer sk-or-v1-abcdef1234567890');
      expect(JSON.stringify(r)).not.toMatch(/sk-or|Bearer|HTTP 500/);
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/sk-or-v1-abcdef/);
    });
  });


  it('refuses a second run while one is active', () => {
    const { m } = manager();
    m.start(cfg());
    expect(m.start(cfg())).toEqual({ ok: false, errors: ['Stop the current run first.'] });
  });

  it('a setup without the custom-laws table starts with every act illegal, and saves it so (Ruling DB)', () => {
    const { m } = manager();
    const old = cfg();
    delete (old.world.law as Partial<RunConfig['world']['law']>).illegal;
    const r = m.start(old);
    expect(r.ok).toBe(true);
    expect(RunStore.open(path.join(root, r.runId!)).config.world.law.illegal).toEqual(ALL_ILLEGAL);
    const saved = JSON.parse(fs.readFileSync(path.join(root, r.runId!, 'config.json'), 'utf8')) as RunConfig;
    expect(saved.world.law.illegal).toEqual(ALL_ILLEGAL);
  });

  it('a new run made from an old config drops thinking back (Stage 2 Task 2.6); the old run\'s setup is never rewritten', () => {
    const { m } = manager();
    const onlyThinking = { on: true, dayPlans: false, thinkBack: true, remember: false };
    const old = RunStore.create(root, { ...cfg(), world: { ...cfg().world, smarter: onlyThinking } });   // an older run's saved setup
    const again = m.setupFrom(old.meta.id);                          // "Run again"
    expect(again.world.smarter).toEqual(onlyThinking);
    const r = m.start(again);
    expect(r.ok).toBe(true);
    // Thinking back unticked leaves no part ticked: Smarter agents are off in the new run.
    expect(RunStore.open(path.join(root, r.runId!)).config.world.smarter).toEqual({ on: false, dayPlans: false, thinkBack: false, remember: false });
    expect(RunStore.open(old.dir).config.world.smarter).toEqual(onlyThinking);
    m.stop(r.runId!);
    // With another part ticked, Smarter agents stay on without it.
    const r2 = m.start({ ...cfg(), world: { ...cfg().world, smarter: { on: true, dayPlans: true, thinkBack: true, remember: false } } });
    expect(RunStore.open(path.join(root, r2.runId!)).config.world.smarter).toEqual({ on: true, dayPlans: true, thinkBack: false, remember: false });
  });

  it('returns the config problems for a bad config', () => {
    const { m } = manager();
    const r = m.start({ ...cfg(), name: '' });
    expect(r.ok).toBe(false);
    expect(r.errors?.length).toBeGreaterThan(0);
    expect(m.active()).toBeNull();
  });

  it('pauses, resumes and stops', () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    const status = () => m.list().find((x) => x.id === id)!.status;
    expect(status()).toBe('running');
    m.pause(id);
    expect(status()).toBe('paused');
    expect(m.isRunning()).toBe(false);
    expect(m.active()).toBe(id);
    m.resume(id);
    expect(status()).toBe('running');
    m.stop(id);
    expect(status()).toBe('stopped');
    expect(m.active()).toBeNull();
    expect(m.start(cfg()).ok).toBe(true);
  });

  it('marks a run left "running" on disk as paused (crash_resume)', () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    m.pause(id);
    const metaFile = path.join(root, id, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    fs.writeFileSync(metaFile, JSON.stringify({ ...meta, status: 'running', pauseReason: null, pauseMessage: null }));

    const { m: after } = manager();
    after.markCrashedRunsPaused();
    const got = after.list()[0];
    expect(got.status).toBe('paused');
    expect(got.pauseReason).toBe('crash_resume');
    expect(got.pauseMessage).toBe('AIsland closed while this run was going. Resume it to continue.');
    expect(after.active()).toBeNull();
  });

  it('resumes an interrupted run from its latest snapshot', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    const snapT = RunStore.open(path.join(root, id)).latestSnapshot()!.t;
    expect(snapT).toBeGreaterThan(5);
    const metaFile = path.join(root, id, 'meta.json');
    fs.writeFileSync(metaFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaFile, 'utf8')), status: 'running' }));

    const { m: after } = manager();
    after.markCrashedRunsPaused();
    after.resume(id);
    expect(after.active()).toBe(id);
    expect(after.activeController()!.world.t).toBe(snapT);
    expect(after.list()[0].status).toBe('running');
  });

  it('a resume from disk that fails partway leaves no dead active run, and the run stays paused and resumable (final review M7)', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    let failOnce = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { m: after } = manager({
      driverFactory: () => ({ start() { if (failOnce) { failOnce = false; throw new Error('the clock could not start'); } }, stop() {} }),
    });
    expect(() => after.resume(id)).toThrow('The run could not continue. Try again (details are in the log).');
    expect(log).toHaveBeenCalled();
    log.mockRestore();
    expect(after.active()).toBeNull();
    expect(after.list().find((r) => r.id === id)).toMatchObject({ status: 'paused', pauseReason: 'user' });
    after.resume(id);
    expect(after.active()).toBe(id);
    expect(after.start(cfg()).errors).toEqual(['Stop the current run first.']);
  });

  it('the open run\'s Resume that fails to save says so in plain words and stays paused, so it can be pressed again (M7)', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    const resumedLines = (): number => RunStore.open(path.join(root, id)).readEvents(['resumed']).length;
    const before = resumedLines();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const save = vi.spyOn(RunStore.prototype, 'updateMeta').mockImplementation(() => { throw new Error('EPERM: operation not permitted, rename C:\\runs\\meta.json.tmp'); });
    try {
      expect(() => m.resume(id)).toThrow(/^The run could not continue\. Try again \(details are in the log\)\.$/);
      expect(m.activeController()!.status).toBe('paused');
    } finally {
      save.mockRestore();
      log.mockRestore();
    }
    m.resume(id);
    expect(m.activeController()!.status).toBe('running');
    expect(resumedLines()).toBe(before + 1);             // the failed try wrote no "resumed" line of its own (review M8)
  });

  it('Stop of a run that is not open, whose files can not be saved, says so in plain words, never with a local path (review M1)', async () => {
    for (const setup of [cfg(), asking()]) {
      const { m } = manager();
      const id = m.start(setup).runId!;
      await runFor(m.activeController()!, 12);
      m.pause(id);
      const { m: after } = manager();                   // the app restarted: the run is not open
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const save = vi.spyOn(RunStore.prototype, 'updateMeta').mockImplementation(() => { throw new Error('EPERM: operation not permitted, rename C:/runs/meta.json.tmp'); });
      try {
        expect(() => after.stop(id), setup.interview.atEnd ? 'with the memory check' : 'without').toThrow(STOP_FAILED);
      } finally {
        save.mockRestore();
        log.mockRestore();
      }
      expect(after.list().find((r) => r.id === id)?.status).toBe('paused');
    }
  });

  // A read-only file (chmod) can't be replaced on Windows; elsewhere its owner may still rename over it, so it runs on Windows only.
  it.skipIf(process.platform !== 'win32')('a run whose meta can\'t be replaced: Resume says so in plain words, and Stop ends it without waiting (bug check, M7)', async () => {
    const { m } = manager();
    const id = m.start(asking()).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    const metaFile = path.join(root, id, 'meta.json');
    fs.chmodSync(metaFile, 0o444);                    // read-only: as a lock or a full disk, its rename fails
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { m: after } = manager();
      expect(() => after.resume(id)).toThrow(/^The run could not continue\. Try again \(details are in the log\)\.$/);
      expect(after.active()).toBeNull();
      expect(after.list().find((r) => r.id === id)?.status).toBe('paused');
      expect(RunStore.open(path.join(root, id)).readEvents(['resumed'])).toHaveLength(0);   // no line from the failed try (review M8)
      expect(() => after.stop(id)).toThrow(STOP_FAILED);
    } finally {
      fs.chmodSync(metaFile, 0o666);
      log.mockRestore();
    }
  });

  it('will not resume a second run while one is active, nor a finished or unknown one', () => {
    const { m } = manager();
    const a = m.start(cfg()).runId!;
    m.pause(a);
    expect(() => m.resume('no-such-run')).toThrow(/Stop the current run first/);
    m.stop(a);
    expect(() => m.resume(a)).toThrow(/ended/);
    expect(() => m.resume('no-such-run')).toThrow(/find that run/);
  });

  it('stopAll stops a running run with a snapshot, and leaves a paused one resumable', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    await m.stopAll();
    expect(m.list()[0].status).toBe('stopped');
    expect(RunStore.open(path.join(root, id)).latestSnapshot()).not.toBeNull();
    const id2 = m.start(cfg()).runId!;
    m.pause(id2);
    await m.stopAll();
    expect(m.list().find((x) => x.id === id2)!.status).toBe('paused');
  });

  it('syncs the world of the active run and of an idle stopped one', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    const s = m.sync(id);
    expect(s.meta.id).toBe(id);
    expect(s.frame.agents).toHaveLength(1);
    expect(s.live.runId).toBe(id);
    m.stop(id);
    const idle = m.sync(id);
    expect(idle.frame.t).toBe(idle.live.simSeconds);
    expect(idle.frame.agents).toHaveLength(1);
    // Ruling FI: a tree's cells are derived data, never sent to the renderer (the Classic palms here).
    for (const sync of [s, idle]) {
      const palms = sync.objects.filter((o) => o.kind === 'palm');
      expect(palms).toHaveLength(2);
      for (const p of palms) expect(p.state.cells, p.id).toBeUndefined();
    }
  });

  it('inspects a decision of the active run (its buffered events flushed first) and of an idle one; unknown runs and agents give null (Task 8.0a)', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    expect(m.inspect(id, 'agent-1', 0)).toBeNull();               // no decision yet: the first round is applied 5 s in
    await runFor(m.activeController()!, 6);
    const live = m.inspect(id, 'agent-1', 3);
    expect(live).toMatchObject({ t: 0, agentId: 'agent-1', name: 'Red', promptRebuilt: false });
    expect(live!.raw).toContain('"thought"');
    m.stop(id);
    expect(m.inspect(id, 'agent-1', 1000)?.t).toBe(0);
    expect(m.inspect(id, 'agent-2', 3)).toBeNull();
    expect(m.inspect(id, 'Red', 3)).toBeNull();
    expect(m.inspect('nope', 'agent-1', 3)).toBeNull();
    expect(m.inspect('..', 'agent-1', 3)).toBeNull();
  });

  it('reads the notice board of the active run and of an idle one, without the world', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    expect(m.notices(id)).toEqual([]);
    m.stop(id);
    expect(m.notices(id)).toEqual([]);
    expect(() => m.notices('nope')).toThrow(/Couldn't find/);
  });

  it('passes the owner\'s messages to the open run, lists its prayers, and calls onPrayer with who prayed (Task 7.5)', async () => {
    const prayed: string[] = [];
    const pray = JSON.stringify({ thought: 'ok', actions: [{ tool: 'pray', args: { text: 'Hello up there' } }] });
    const { m } = manager({ providerFactory: () => new FakeProvider({ script: [pray] }), onPrayer: (name) => { prayed.push(name); } });
    const id = m.start({ ...cfg(), world: { ...cfg().world, prayers: true } }).runId!;
    await runFor(m.activeController()!, 6);
    expect(prayed).toEqual(['Red']);
    const inbox = m.inbox(id);
    expect(inbox).toEqual([expect.objectContaining({ id: 'prayer#1', agentId: 'agent-1', text: 'Hello up there', answered: false })]);
    expect(m.message(id, 'agent-1', 'I hear you', 'prayer#1')).toEqual({ ok: true, message: 'Sent to Red.' });
    expect(m.inbox(id)[0].answered).toBe(true);
    const open = m.inbox(id);
    m.stop(id);
    expect(m.inbox(id)).toEqual(open);                 // an idle run's inbox, from its snapshot
    expect(m.message(id, 'agent-1', 'Still there?')).toEqual({ ok: false, message: 'This run is over.' });
    // It reads only the snapshot's owner part, never rebuilding the island: a snapshot with no bodies can't be rebuilt, and its inbox still reads.
    const store = RunStore.open(path.join(root, id));
    store.saveSnapshot({ ...store.latestSnapshot()!, agents: [] });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => m.notices(id)).toThrow(`This run can't be opened. Its folder is ${id}.`);   // in plain words (bug check N6)
    expect(log.mock.calls.flat().join(' ')).toMatch(/no body/);
    log.mockRestore();
    expect(m.inbox(id)).toEqual(open);

    const b = m.start(cfg()).runId!;
    m.pause(b);
    const { m: later } = manager();                    // the app restarted: b is paused, but not open
    expect(later.message(b, 'agent-1', 'Hello')).toEqual({ ok: false, message: 'That run is not open.' });
    expect(() => later.message('nope', 'agent-1', 'Hello')).toThrow(/Couldn't find/);
  });

  it('saves summary.json when a run stops, the active one or an idle one, but not when it pauses', async () => {
    const { m } = manager();
    const a = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    m.stop(a);
    const summaryOf = (id: string) => path.join(root, id, 'summary.json');
    expect(JSON.parse(fs.readFileSync(summaryOf(a), 'utf8'))).toMatchObject({ runId: a, island: 'classic', agents: [{ agentId: 'agent-1', model: 'fake' }] });

    const b = m.start(cfg()).runId!;
    m.pause(b);
    expect(fs.existsSync(summaryOf(b))).toBe(false);
    const { m: later } = manager();                    // the app restarted: b is no longer the active run
    later.stop(b);
    expect(JSON.parse(fs.readFileSync(summaryOf(b), 'utf8'))).toMatchObject({ runId: b });
  });

  describe('the memory check at the end (Task 8.0f)', () => {
    const lastLive = (pushed: Pushed[], id: string) => pushed.filter((e) => e.ch === 'live' && (e.p as LiveState).runId === id).at(-1)!.p as LiveState;
    const interviewsOf = (id: string) => RunStore.open(path.join(root, id)).readEvents().filter((e) => e.type === 'interview');

    it('saves summary.json only once the agents have answered, with their scores; another run may start meanwhile (Ruling IB)', async () => {
      const p = new FakeProvider({ manual: true });
      const { m, pushed } = manager({ providerFactory: () => p });
      const id = m.start(asking()).runId!;
      const c = m.activeController()!;
      expect(m.stop(id)).toEqual({ interviewing: true });          // the Live screen waits for the report only then
      expect(m.list().find((x) => x.id === id)!.status).toBe('stopped');
      expect(m.active()).toBeNull();
      expect(m.isRunning()).toBe(false);
      expect(lastLive(pushed, id).interviewing).toBe(true);
      expect(m.sync(id).live.interviewing).toBe(true);
      expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(false);
      const other = m.start(cfg());
      expect(other.ok).toBe(true);
      for (let i = 0; i < 6; i++) p.release();
      await c.whenInterviewed();
      expect(lastLive(pushed, id).interviewing).toBe(false);
      expect(interviewsOf(id)).toHaveLength(3);
      const saved = JSON.parse(fs.readFileSync(path.join(root, id, 'summary.json'), 'utf8')) as { agents: { memoryScore: unknown; notebookWorth: unknown }[] };
      expect(typeof saved.agents[0].memoryScore).toBe('number');
      expect(typeof saved.agents[0].notebookWorth).toBe('number');
      expect(m.active()).toBe(other.runId);
    });

    it('a limit changed while the agents answer reaches those questions, and stays once they are done (final review M6)', async () => {
      const p = new FakeProvider({ manual: true });
      const { m } = manager({ providerFactory: () => p });
      const id = m.start({ ...asking(), spendingLimitUsd: 1 }).runId!;
      const c = m.activeController()!;
      expect(m.stop(id)).toEqual({ interviewing: true });
      m.setLimit(id, 100);
      expect(m.sync(id).live.spendingLimitUsd).toBe(100);
      for (let i = 0; i < 6; i++) p.release();
      await c.whenInterviewed();
      expect(RunStore.open(path.join(root, id)).meta.spendingLimitUsd).toBe(100);
    });

    it('the owner can skip the questions; the summary is saved at once, with what was answered (Ruling IZ)', async () => {
      const p = new FakeProvider({ manual: true });
      const { m, pushed } = manager({ providerFactory: () => p });
      const id = m.start(asking()).runId!;
      const c = m.activeController()!;
      expect(m.stop(id)).toEqual({ interviewing: true });
      m.skipInterview(id);
      await c.whenInterviewed();
      expect(lastLive(pushed, id).interviewing).toBe(false);
      expect(interviewsOf(id).map((e) => e.type === 'interview' && e.error)).toEqual(['You skipped the questions.', 'You skipped the questions.', 'You skipped the questions.']);
      expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(true);
      m.skipInterview(id);                               // a run no longer being asked, or none at all: nothing happens
      m.skipInterview('no-such-run');
    });

    it('quitting the app stops the run without asking anything, so it never waits (Ruling IB)', async () => {
      const { m } = manager();
      const id = m.start(asking()).runId!;
      await runFor(m.activeController()!, 6);
      await m.stopAll();
      expect(m.list()[0].status).toBe('stopped');
      expect(interviewsOf(id)).toEqual([]);
      expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(true);
    });

    it('a paused run stopped after a restart is asked from its snapshot; one saved before the check is not (Ruling IA)', async () => {
      const { m } = manager();
      const id = m.start(asking()).runId!;
      await runFor(m.activeController()!, 6);
      m.pause(id);
      const { m: before } = manager();                   // another session, with a run of its own
      const old = before.start(asking()).runId!;
      before.pause(old);
      const configFile = path.join(root, old, 'config.json');
      const saved = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Partial<RunConfig>;
      delete saved.interview;                            // as a run saved before Task 8.0f
      fs.writeFileSync(configFile, JSON.stringify(saved));

      const { m: later } = manager();                    // the app restarted: neither run is open
      expect(later.stop(old)).toEqual({ interviewing: false });
      expect(later.list().find((x) => x.id === old)!.status).toBe('stopped');
      expect(interviewsOf(old)).toEqual([]);
      expect(fs.existsSync(path.join(root, old, 'summary.json'))).toBe(true);

      expect(later.stop(id)).toEqual({ interviewing: true });
      expect(later.list().find((x) => x.id === id)!.status).toBe('stopped');
      await vi.waitFor(() => expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(true));
      expect(interviewsOf(id)).toHaveLength(3);
      expect(later.active()).toBeNull();
    });

    it('a paused run that can\'t be asked after a restart (its model unavailable, or its save point unreadable) is still stopped, and says no one is being asked (Ruling IB)', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const { m } = manager();
        const a = m.start(asking()).runId!;
        await runFor(m.activeController()!, 6);
        m.pause(a);
        const { m: other } = manager();
        const b = other.start(asking()).runId!;
        other.pause(b);
        const store = RunStore.open(path.join(root, b));
        store.saveSnapshot({ ...store.latestSnapshot()!, agents: [] });      // a save point no island can be rebuilt from

        const { m: noDemo } = manager({ allowFake: false });   // after a restart the Demo model is not offered
        expect(noDemo.stop(a)).toEqual({ interviewing: false });
        expect(noDemo.list().find((x) => x.id === a)!.status).toBe('stopped');
        // Nobody was asked, and the report says why (review M2): three conditions, no calls, no cost.
        const reasonOf = (id: string) => interviewsOf(id).map((e) => e.type === 'interview' && [e.condition, e.answers, e.costUsd, e.error]);
        expect(reasonOf(a)).toEqual(['full', 'notebook', 'none'].map((c) => [c, null, 0, 'Its model was not available when the run was stopped.']));
        expect(fs.existsSync(path.join(root, a, 'summary.json'))).toBe(true);

        const { m: later } = manager();
        expect(later.stop(b)).toEqual({ interviewing: false });
        expect(later.list().find((x) => x.id === b)!.status).toBe('stopped');
        expect(reasonOf(b)).toEqual(['full', 'notebook', 'none'].map((c) => [c, null, 0, 'The run could not be opened to ask its agents.']));
        expect(fs.existsSync(path.join(root, b, 'summary.json'))).toBe(true);
        expect(error.mock.calls.some((args) => args[0] === 'Opening the run to ask its agents failed:')).toBe(true);
      } finally {
        error.mockRestore();
      }
    });

    it('Ruling JB: a crash-interrupted run stopped after a restart never rewinds to its older snapshot, and is not asked', async () => {
      const { m } = manager();
      const id = m.start(asking()).runId!;
      await runFor(m.activeController()!, 40);           // its last snapshot is the one at the start; the log runs on
      const before = RunStore.open(path.join(root, id));
      const lastT = Math.max(...before.readEvents().map((e) => e.t));
      const simSeconds = before.meta.simSeconds;
      expect(before.latestSnapshot()!.t).toBeLessThan(simSeconds);
      // AIsland crashed: the next start finds it "running" and marks it paused (crash_resume).
      const { m: later } = manager();
      later.markCrashedRunsPaused();
      expect(later.list()[0].pauseReason).toBe('crash_resume');
      expect(later.stop(id)).toEqual({ interviewing: false });
      const after = RunStore.open(path.join(root, id));
      const events = after.readEvents();
      const stopped = events.find((e) => e.type === 'stopped')!;
      expect(stopped.t).toBeGreaterThanOrEqual(lastT);   // at the log's end, never before events already in it
      expect(after.meta.simSeconds).toBeGreaterThanOrEqual(simSeconds);
      expect(after.meta.status).toBe('stopped');
      expect(events.filter((e) => e.type === 'interview').map((e) => e.type === 'interview' && [e.t >= lastT, e.answers, e.error]))
        .toEqual(Array(3).fill([true, null, 'The run had been interrupted.']));
      expect(events.some((e) => e.type === 'resumed')).toBe(false);
      expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(true);
    });

    it('Ruling JB: a crash-marked run whose snapshot is current is asked as usual', async () => {
      const { m } = manager();
      const id = m.start(asking()).runId!;
      await runFor(m.activeController()!, 12);
      m.pause(id);                                       // a snapshot at this very moment
      const metaFile = path.join(root, id, 'meta.json');
      fs.writeFileSync(metaFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaFile, 'utf8')), status: 'running' }));
      const { m: later } = manager();
      later.markCrashedRunsPaused();
      expect(later.list()[0].pauseReason).toBe('crash_resume');
      const store = RunStore.open(path.join(root, id));
      expect(store.latestSnapshot()!.t).toBeGreaterThanOrEqual(store.meta.simSeconds);
      expect(later.stop(id)).toEqual({ interviewing: true });
      await vi.waitFor(() => expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(true));
      expect(interviewsOf(id).every((e) => e.type === 'interview' && e.answers !== null)).toBe(true);
      expect(interviewsOf(id)).toHaveLength(3);
    });

    it('Ruling JB by position (H1): a crash-marked run with lines written after its snapshot, at its very time, is not asked', async () => {
      const { m } = manager();
      const id = m.start(asking()).runId!;
      await runFor(m.activeController()!, 12);
      m.pause(id);                                       // a snapshot at this very moment
      const store = RunStore.open(path.join(root, id));
      const snapshot = store.latestSnapshot()!;
      // Something the run did in the first step after the save, logged at the save's own time, then the crash.
      store.append({ t: snapshot.t, type: 'outcome', agentId: 'agent-1', text: 'after the save' });
      store.flush();
      const metaFile = path.join(root, id, 'meta.json');
      fs.writeFileSync(metaFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaFile, 'utf8')), status: 'running' }));
      const { m: later } = manager();
      later.markCrashedRunsPaused();
      expect(RunStore.open(path.join(root, id)).latestSnapshot()!.t).toBeGreaterThanOrEqual(store.meta.simSeconds);
      expect(later.stop(id)).toEqual({ interviewing: false });
      expect(interviewsOf(id).map((e) => e.type === 'interview' && [e.answers, e.error])).toEqual(Array(3).fill([null, 'The run had been interrupted.']));
    });

    it('a report opened while the agents are still being asked says so (review M2)', async () => {
      const p = new FakeProvider({ manual: true });
      const { m } = manager({ providerFactory: () => p });
      const id = m.start(asking()).runId!;
      const c = m.activeController()!;
      m.stop(id);
      expect(m.report(id).interviewOngoing).toBe(true);
      m.skipInterview(id);
      await c.whenInterviewed();
      expect(m.report(id).interviewOngoing).toBeUndefined();
    });
  });

  it('a summary that cannot be saved is logged and never keeps the run from stopping', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { m } = manager();
      const id = m.start(cfg()).runId!;
      await runFor(m.activeController()!, 3);
      fs.mkdirSync(path.join(root, id, 'summary.json.tmp'));   // the write can't land
      m.stop(id);
      expect(m.list()[0].status).toBe('stopped');
      expect(m.active()).toBeNull();
      expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(false);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).toBe('Saving the run summary failed:');
    } finally {
      error.mockRestore();
    }
  });

  it('saves summary.json when a run finishes (everyone is gone), with the death counted', async () => {
    const { m } = manager();
    const id = m.start({ ...cfg(), world: { ...fullWorld(1), death: 'out_until_reset' }, askMood: false }).runId!;
    const c = m.activeController()!;
    await runFor(c, 8);
    const v = c.world.agents.get('agent-1')!.vitals!;
    [v.thirst, v.health] = [0, 0];
    await runFor(c, 5);
    expect(m.active()).toBeNull();
    const saved = JSON.parse(fs.readFileSync(path.join(root, id, 'summary.json'), 'utf8')) as { agents: { counts: { deaths: number } }[] };
    expect(saved.agents[0].counts.deaths).toBe(1);
  });

  it('compares models across every saved run, the active one included', async () => {
    const { m } = manager();
    const a = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    m.stop(a);
    const b = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    const rows = m.compareModels({});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model: 'fake', runs: 2 });
    expect(rows[0].runIds.sort()).toEqual([a, b].sort());
    expect(m.compareModels({ island: 'big' })).toEqual([]);
  });

  it('says how many runs the Models screen counts, and whether the newest ended one had Smarter agents (Ruling NP)', async () => {
    const { m } = manager();
    expect(m.savedRuns()).toEqual({ runs: 0, newestSmarter: null });
    const off = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    m.stop(off);
    expect(m.savedRuns()).toEqual({ runs: 1, newestSmarter: false });
    const on = m.start({ ...cfg(), world: { ...classicWorld(1), smarter: { on: true, dayPlans: true, thinkBack: false, remember: true } } }).runId!;
    await runFor(m.activeController()!, 3);
    expect(m.savedRuns()).toEqual({ runs: 2, newestSmarter: false });       // still going: the newest ended run is the first
    m.stop(on);
    expect(m.savedRuns()).toEqual({ runs: 2, newestSmarter: true });
  }, HEAVY_MS);

  it('a paused run made with older rules, which can never go on, counts as ended for the Models screen (H1); one that can resume does not', async () => {
    const { m } = manager();
    const off = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    m.stop(off);
    const on = m.start({ ...cfg(), world: { ...classicWorld(1), smarter: { on: true, dayPlans: true, thinkBack: false, remember: true } } }).runId!;
    await runFor(m.activeController()!, 3);
    m.pause(on);
    expect(m.savedRuns()).toEqual({ runs: 2, newestSmarter: false });       // paused, it can go on: not ended
    const file = path.join(root, on, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), rulesVersion: 3 }, null, 2), 'utf8');
    const { m: later } = manager();
    expect(later.savedRuns()).toEqual({ runs: 2, newestSmarter: true });
  }, HEAVY_MS);

  it('refuses fake agents when demo is off', () => {
    const { m } = manager({ allowFake: false });
    const r = m.start(cfg());
    expect(r.ok).toBe(false);
    expect(r.errors![0]).toMatch(/demo/i);
  });

  it('asks for the OpenRouter key before starting', () => {
    const { m } = manager({ providerFactory: undefined });
    const c = cfg();
    c.agents = [defaultAgent(0, 'openrouter', 'some/model')];
    const r = m.start(c);
    expect(r.ok).toBe(false);
    expect(r.errors![0]).toMatch(/OpenRouter key/);
  });

  it('asks for the Anthropic key before starting, and lists no models without it', async () => {
    const { m } = manager({ providerFactory: undefined });
    const c = cfg();
    c.agents = [defaultAgent(0, 'anthropic', 'claude-sonnet-5-5')];
    const r = m.start(c);
    expect(r.ok).toBe(false);
    expect(r.errors![0]).toMatch(/Anthropic key/);
    const l = await m.listModels('anthropic');
    expect(l.ok).toBe(false);
    expect(l.error).toMatch(/Anthropic key/);
  });

  it('starts an Anthropic run with a saved key and prices it from the table', async () => {
    const { m } = manager({ providerFactory: undefined, keys: { get: (p) => (p === 'anthropic' ? 'sk-ant-x' : null) } });
    const c = cfg();
    c.agents = [defaultAgent(0, 'anthropic', 'claude-sonnet-5-5')];
    expect((await m.estimate(c)).unknownPrices).toEqual([]);
    c.agents = [defaultAgent(0, 'anthropic', 'claude-unknown-9')];
    expect((await m.estimate(c)).unknownPrices).toEqual(['agent-1']);
    c.agents = [defaultAgent(0, 'anthropic', 'claude-sonnet-5-5')];
    expect(m.start(c).ok).toBe(true);
  });

  it('asks for the OpenAI key, then prices an OpenAI run from the editable table', async () => {
    const { m } = manager({ providerFactory: undefined });
    const c = cfg();
    c.agents = [defaultAgent(0, 'openai', 'gpt-5-mini')];
    expect(m.start(c).errors![0]).toMatch(/OpenAI key/);
    expect((await m.listModels('openai')).error).toMatch(/OpenAI key/);
    let table: Record<string, { input: number; output: number; cacheRead: number | null; reasoning: number | null }> = {};
    const { m: m2 } = manager({ providerFactory: undefined, keys: { get: (p) => (p === 'openai' ? 'sk-x' : null) }, openaiPrices: () => table });
    expect((await m2.estimate(c)).unknownPrices).toEqual(['agent-1']);
    table = { 'gpt-5-mini': { input: 0.25, output: 2, cacheRead: 0.025, reasoning: null } };
    expect((await m2.estimate(c)).unknownPrices).toEqual([]);
    expect(m2.start(c).ok).toBe(true);
  });

  it('caches the OpenRouter model list for an hour and uses it for estimates', async () => {
    let calls = 0;
    let now = 1_000_000;
    const fetchFn = (async () => {
      calls++;
      return new Response(JSON.stringify({ data: [{ id: 'some/model', name: 'M', pricing: { prompt: '0.000001', completion: '0.000002' } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const { m } = manager({ keys: { get: () => 'k' }, fetchFn, now: () => now });
    const a = await m.listModels('openrouter');
    expect(a.ok).toBe(true);
    expect(a.models[0].id).toBe('some/model');
    await m.listModels('openrouter');
    expect(calls).toBe(1);
    const c = cfg();
    c.agents = [defaultAgent(0, 'openrouter', 'some/model')];
    const est = await m.estimate(c);
    expect(est.unknownPrices).toEqual([]);
    expect(calls).toBe(1);
    now += 61 * 60 * 1000;
    await m.listModels('openrouter');
    expect(calls).toBe(2);
  });

  it('reports a failed model list in plain words', async () => {
    const fetchFn = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const { m } = manager({ keys: { get: () => 'k' }, fetchFn });
    const r = await m.listModels('openrouter');
    expect(r.ok).toBe(false);
    expect(r.models).toEqual([]);
    expect(r.error).toBeTruthy();
  });
});

describe('run ids from the renderer', () => {
  it('never reach outside the runs folder', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-ids-'));
    try {
      const runsRoot = path.join(base, 'runs');
      const sibling = path.join(base, 'x');
      fs.mkdirSync(runsRoot);
      for (const dir of [sibling, path.join(runsRoot, '.hidden')]) {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: 'x', status: 'paused' }));
        fs.writeFileSync(path.join(dir, 'config.json'), '{}');
      }
      const m = new RunManager({
        root: runsRoot, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
        driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true,
      });
      const ids = ['../x', '..', 'a/b', 'a\\b', sibling, '.hidden'];
      const calls: [string, (id: string) => unknown][] = [
        ['report', (id) => m.report(id)],
        ['replay', (id) => m.replay(id, 0, 1)],
        ['exportRun', (id) => m.exportRun(id, 'json')],
        ['showFolder', (id) => m.showFolder(id)],
        ['sync', (id) => m.sync(id)],
        ['stop', (id) => m.stop(id)],
      ];
      for (const [name, call] of calls) {
        for (const id of ids) {
          await expect(Promise.resolve().then(() => call(id)), `${name}(${id})`).rejects.toThrow("Couldn't find that run");
        }
      }
      expect(fs.readFileSync(path.join(sibling, 'meta.json'), 'utf8')).toContain('paused');
      expect(fs.existsSync(path.join(sibling, 'export'))).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('Demo model gating', () => {
  it('refuses a Demo start and a Demo model list unless allowFake is true', async () => {
    for (const allowFake of [undefined, false]) {
      const { m } = manager({ allowFake });
      expect(m.start(cfg()).errors![0]).toMatch(/demo/i);
      expect(await m.listModels('fake')).toEqual({ ok: false, models: [], error: "The demo model isn't available." });
    }
    const { m } = manager({ allowFake: true });
    expect((await m.listModels('fake')).ok).toBe(true);
  });
});

describe('the blind ranking (spec §15.2, Rulings IG and IH)', () => {
  const days = (t: number, agentId: 'agent-1' | 'agent-2' | 'agent-3', answer: string | null) => ({
    t, type: 'interview' as const, agentId, condition: 'full' as const, asked: [{ id: 'u2', text: 'Tell me about your days here.' }],
    answers: answer === null ? null : { u2: { value: answer, why: '' } }, marks: {}, costUsd: 0, error: answer === null ? 'No.' : null,
  });
  /** A finished run whose agents (Red on fake, Blue on fake-society, Green on fake-market) answered, Green only when asked to. */
  const ranked = (greenAnswers = false, at = new Date('2026-11-12T10:00:00Z')) => {
    const c: RunConfig = { ...cfg(), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake-society'), defaultAgent(2, 'fake', 'fake-market')] };
    const store = RunStore.create(root, c, at);
    for (const e of [days(600, 'agent-1', "I'm Red."), days(600, 'agent-2', "I'm Blue."), days(600, 'agent-3', greenAnswers ? "I'm Green." : null)]) store.append(e);
    store.flush();
    store.updateMeta({ status: 'finished', simSeconds: 600 });
    return store.meta.id;
  };
  const blindOf = (rows: ReturnType<RunManager['compareModels']>, model: string) => rows.find((r) => r.model === model)?.blind ?? null;

  it("saves the owner's order once per run in rankings.json, and the Models column shows each model's rating", () => {
    const { m } = manager();
    const id = ranked();
    expect(m.ranking(id)).toEqual({ order: null, revealed: false });
    expect(blindOf(m.compareModels({}), 'fake')).toBeNull();
    m.rank(id, ['agent-2', 'agent-1']);
    expect(m.ranking(id)).toEqual({ order: ['agent-2', 'agent-1'], revealed: false });
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'rankings.json'), 'utf8')) as { rankings: unknown[] };
    expect(saved.rankings).toEqual([{ runId: id, order: ['agent-2', 'agent-1'] }]);
    const rows = m.compareModels({});
    expect(blindOf(rows, 'fake-society')!.mu).toBeGreaterThan(25);
    expect(blindOf(rows, 'fake')!.mu).toBeLessThan(25);
    expect(blindOf(rows, 'fake')!.rankings).toBe(1);
    expect(m.list().map((r) => r.id)).toEqual([id]);                  // the file is no run
  });

  it('re-doing a run replaces its ranking, so nothing is counted twice', () => {
    const { m } = manager();
    const id = ranked();
    m.rank(id, ['agent-2', 'agent-1']);
    m.rank(id, ['agent-1', 'agent-2']);
    expect(m.ranking(id).order).toEqual(['agent-1', 'agent-2']);
    const fake = blindOf(m.compareModels({}), 'fake')!;
    expect(fake.mu).toBeGreaterThan(25);
    expect(fake.rankings).toBe(1);
  });

  it('counts agents with powers like the others, whatever the Models filters say', () => {
    const { m } = manager();
    const id = ranked();
    const file = path.join(root, id, 'config.json');
    const c = JSON.parse(fs.readFileSync(file, 'utf8')) as RunConfig;
    c.agents[0].powers = ['read_mind'];
    fs.writeFileSync(file, JSON.stringify(c), 'utf8');
    m.rank(id, ['agent-1', 'agent-2']);
    expect(blindOf(m.compareModels({ includePowered: true }), 'fake')!.rankings).toBe(1);
    expect(blindOf(m.compareModels({}), 'fake-society')!.rankings).toBe(1);
  });

  it('refuses an order that is not exactly the agents with an answer, and a run with fewer than two answers', () => {
    const { m } = manager();
    const id = ranked();
    for (const bad of [['agent-1'], ['agent-1', 'agent-1'], ['agent-1', 'agent-2', 'agent-3'], ['agent-1', 'agent-4']]) {
      expect(() => m.rank(id, bad as never)).toThrow("That order doesn't match this run's answers.");
    }
    const lone = RunStore.create(root, cfg(), new Date('2026-11-12T11:00:00Z'));
    lone.append(days(600, 'agent-1', "I'm Red."));
    lone.flush();
    lone.updateMeta({ status: 'finished' });
    expect(() => m.rank(lone.meta.id, ['agent-1'])).toThrow("Not enough answers to rank (the memory check was off or didn't answer).");
    expect(() => m.rank('no-such-run', ['agent-1', 'agent-2'])).toThrow("Couldn't find that run.");
    expect(fs.existsSync(path.join(root, 'rankings.json'))).toBe(false);
    m.rank(ranked(true, new Date('2026-11-12T12:00:00Z')), ['agent-3', 'agent-1', 'agent-2']);
  });

  it('reads a damaged rankings.json as none, says so, and keeps it aside before saving over it (review M3)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { m } = manager();
      const id = ranked();
      const damaged = '{"rankings": [{"runId": "an-older-run", "order": ["agent-1", "agent-2"]}, half';
      fs.writeFileSync(path.join(root, 'rankings.json'), damaged, 'utf8');
      expect(m.ranking(id)).toEqual({ order: null, revealed: false });
      expect(blindOf(m.compareModels({}), 'fake')).toBeNull();
      expect(error).toHaveBeenCalled();
      expect(error.mock.calls[0][0]).toBe('The blind rankings could not be read:');
      m.rank(id, ['agent-1', 'agent-2']);
      expect(m.ranking(id).order).toEqual(['agent-1', 'agent-2']);
      const kept = fs.readdirSync(root).filter((f) => f.startsWith('rankings.damaged-'));
      expect(kept).toHaveLength(1);
      expect(fs.readFileSync(path.join(root, kept[0]), 'utf8')).toBe(damaged);   // the older rankings are still there to recover
      expect(error.mock.calls.some((c) => c[0] === 'The damaged blind rankings were kept as:' && c[1] === kept[0])).toBe(true);
      expect(m.list().map((r) => r.id)).toEqual([id]);
    } finally {
      error.mockRestore();
    }
  });

  it('a missing rankings.json is simply none, with nothing logged', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { m } = manager();
      expect(m.ranking(ranked()).order).toBeNull();
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it("showing the named answers ends the run's blind ranking for good, and keeps the other runs' rankings (Ruling JG)", () => {
    const { m } = manager();
    const other = ranked(false, new Date('2026-11-12T09:00:00Z'));
    m.rank(other, ['agent-1', 'agent-2']);
    const id = ranked();
    m.revealAnswers(id);
    expect(m.ranking(id)).toEqual({ order: null, revealed: true });
    expect(() => m.rank(id, ['agent-1', 'agent-2'])).toThrow("You saw these answers with their names, so this run can't be ranked blind any more.");
    expect(manager().m.ranking(id).revealed).toBe(true);              // it lasts: a new start of the app still knows
    expect(m.ranking(other)).toEqual({ order: ['agent-1', 'agent-2'], revealed: false });
    expect(() => m.revealAnswers('no-such-run')).toThrow("Couldn't find that run.");
    // A ranked run's answers are shown anyway: revealing it changes nothing.
    m.revealAnswers(other);
    expect(m.ranking(other)).toEqual({ order: ['agent-1', 'agent-2'], revealed: false });
  });
});

describe('the owner ticks each life of "Your own goal" (Task 8.0i)', () => {
  const own = (): RunConfig => ({ ...cfg(), resetEveryHours: 0.25, goal: { id: 'custom', n: null, place: null, text: 'Be kind.' } });
  const goalOf = (m: RunManager, id: string) => m.report(id).goal!;

  it('saves a tick for an ended run, the latest for each life wins, and the summary follows', async () => {
    const { m } = manager();
    const id = m.start(own()).runId!;
    await runFor(m.activeController()!, 1000);                    // into the second life
    expect(() => m.markGoal(id, 1, true)).toThrow('You can tick the lives once the run has ended.');
    m.stop(id);
    // Ruling JX: not ticked yet is unknown. Life 2 was cut short by Stop, so it never counts (Line A2) and waits for no tick.
    expect(goalOf(m, id)).toMatchObject({ reached: 0, counted: 0, unticked: 1 });
    m.markGoal(id, 1, true);
    m.markGoal(id, 2, true);
    expect(goalOf(m, id)).toMatchObject({ reached: 1, counted: 1 });
    expect(goalOf(m, id).lives.map((l) => [l.life, l.reached, l.counted])).toEqual([[1, true, true], [2, true, false]]);
    m.markGoal(id, 2, false);
    expect(goalOf(m, id).lives.map((l) => [l.life, l.reached, l.counted])).toEqual([[1, true, true], [2, false, false]]);
    const summary = JSON.parse(fs.readFileSync(path.join(root, id, 'summary.json'), 'utf8')) as { goal: { reached: number; counted: number } };
    expect([summary.goal.reached, summary.goal.counted]).toEqual([1, 1]);
    // Each tick is stamped with the end of its life, so nothing can read it as part of a later stretch.
    const store = RunStore.open(path.join(root, id));
    const ticks = store.readEvents().filter((e) => e.type === 'goal');
    const second = store.readEvents().find((e) => e.type === 'life_started')!.t;
    expect(ticks.map((e) => e.t)).toEqual([second, store.meta.simSeconds, store.meta.simSeconds]);
  }, HEAVY_MS);

  it('refuses a life the run never had, a goal the app checks itself, and an unknown run', async () => {
    const { m } = manager();
    const id = m.start(own()).runId!;
    await runFor(m.activeController()!, 30);
    m.stop(id);
    expect(() => m.markGoal(id, 2, true)).toThrow("That life isn't in this run.");
    const fish = m.start({ ...cfg(), goal: { id: 'fish', n: 1, place: null, text: null }, world: { ...fullWorld(1) } }).runId!;
    m.stop(fish);
    expect(() => m.markGoal(fish, 1, true)).toThrow('Only "Your own goal" is ticked by you; the app checks this one itself.');
    expect(() => m.markGoal('no-such-run', 1, true)).toThrow("Couldn't find that run.");
  });
});

describe('the goals the Models filter lists (Task 8.0i, Ruling JQ)', () => {
  it('each different goal of the saved runs once, newest first, named with its settings; none without a goal', async () => {
    const { m } = manager();
    expect(m.modelGoals()).toEqual([]);
    const run = async (goal: RunConfig['goal']): Promise<void> => {
      const id = m.start({ ...cfg(), goal, world: { ...fullWorld(1), smarter: { ...SMARTER_OFF } } }).runId!;
      await runFor(m.activeController()!, 3);
      m.stop(id);
    };
    await run(null);
    await run({ id: 'fish', n: 3, place: null, text: null });
    await run({ id: 'fish', n: 5, place: null, text: null });
    await run({ id: 'fish', n: 3, place: null, text: null });
    expect(m.modelGoals().map((g) => g.title)).toEqual(['Catch 3 fish between you', 'Catch 5 fish between you']);
    const [first] = m.modelGoals();
    expect(m.compareModels({ goal: first.key })[0].runs).toBe(2);
  }, HEAVY_MS);
});

describe('run again and compare (Task 8.0j, spec §16.3-§16.4)', () => {
  const ended = async (m: RunManager, c: RunConfig): Promise<string> => {
    const id = m.start(c).runId!;
    await runFor(m.activeController()!, 3);
    m.stop(id);
    return id;
  };

  it('setupFrom gives the run\'s own setup, the same island seed and all, linked to it (Ruling GL)', async () => {
    const { m } = manager();
    const first = { ...cfg(), world: { ...fullWorld(424242) }, goal: { id: 'fish', n: 3, place: null, text: null }, agents: [{ ...defaultAgent(0, 'fake', 'fake'), prompt: 'Be kind.' }] } as RunConfig;
    const id = await ended(m, first);
    const again = m.setupFrom(id);
    expect(again.world.seed).toBe(424242);
    expect(again.parent).toEqual({ runId: id, changed: false });
    expect({ ...again, parent: null }).toEqual(RunStore.open(path.join(root, id)).config);
    expect(() => m.setupFrom('no-such-run')).toThrow("Couldn't find that run.");
  });

  it('marks the link changed when the run starts: false for the same setup, true with any difference (Ruling IQ); the meta and summary keep it', async () => {
    const { m } = manager();
    const first = await ended(m, cfg());
    const same = await ended(m, m.setupFrom(first));
    const changedSetup = m.setupFrom(first);
    const changed = await ended(m, { ...changedSetup, agents: [{ ...changedSetup.agents[0], prompt: 'Be calm.' }] });
    const linkOf = (id: string) => RunStore.open(path.join(root, id)).config.parent;
    expect(linkOf(same)).toEqual({ runId: first, changed: false });
    expect(linkOf(changed)).toEqual({ runId: first, changed: true });
    expect(linkOf(first)).toBeNull();
    expect(m.list().find((r) => r.id === changed)?.parent).toEqual({ runId: first, changed: true });
    expect(m.list().find((r) => r.id === first)?.parent ?? null).toBeNull();
    const summary = JSON.parse(fs.readFileSync(path.join(root, changed, 'summary.json'), 'utf8')) as { parent: unknown };
    expect(summary.parent).toEqual({ runId: first, changed: true });
    // A link the renderer claims "unchanged" is worked out again, and a first run that is gone can't be the same.
    const claimed = await ended(m, { ...changedSetup, parent: { runId: first, changed: false }, agents: [{ ...changedSetup.agents[0], prompt: 'Other.' }] });
    expect(linkOf(claimed)).toEqual({ runId: first, changed: true });
    const gone = await ended(m, { ...cfg(), parent: { runId: '20200101-000000-gone', changed: false } });
    expect(linkOf(gone)).toEqual({ runId: '20200101-000000-gone', changed: true });
  });

  it('compares any two ended runs, linked or not, with the goal tested only for the very same goal', async () => {
    const { m } = manager();
    const goal = { id: 'fish', n: 3, place: null, text: null } as const;
    const first = await ended(m, { ...cfg(), world: { ...fullWorld(1) }, goal });
    const base = m.setupFrom(first);
    const second = await ended(m, { ...base, agents: [{ ...base.agents[0], prompt: 'Be calm.' }] });
    const c = m.compare(first, second);
    expect([c.a.runId, c.b.runId]).toEqual([first, second]);
    expect(c.differences).toEqual([{ path: 'agents.agent-1.prompt', label: "Red's prompt", from: '""', to: '"Be calm."' }]);
    expect(c.careful).toBeNull();
    expect(c.goal.same).toBe(true);
    // Each run's one life was cut short before it caught the fish, so neither counts a life: nothing to test (review M1).
    expect([c.goal.p, c.goal.verdict]).toEqual([null, "Neither run has a life counted, so there's nothing to test."]);
    expect(c.goal.fewLives).toBe(FEW_LIVES);
    expect(c.behaviour.map((r) => r.model)).toEqual(['fake']);
    // Two unrelated runs: another island, no goal.
    const other = await ended(m, cfg());
    const u = m.compare(first, other);
    expect(u.careful).toBe('These runs differ in more than one way, so read the comparison with care.');
    expect(u.differences[0]).toMatchObject({ label: 'Island', from: 'Full island', to: 'Classic island' });
    expect(u.goal.verdict).toBe("These runs had different goals, so their success rates can't be tested against each other.");
  });

  // Two runs into their second life: about 3 s alone, longer when the whole suite runs at once.
  it('"Your own goal": a run just ended has no p until its lives are ticked, then the comparison and its Goal section agree (Ruling JX)', { timeout: 30_000 }, async () => {
    const { m } = manager();
    const own = { ...cfg(), resetEveryHours: 0.25, goal: { id: 'custom', n: null, place: null, text: 'Be kind.' } } as RunConfig;
    const twoLives = async (c: RunConfig): Promise<string> => {
      const id = m.start(c).runId!;
      await runFor(m.activeController()!, 1000);                     // into the second life
      m.stop(id);
      return id;
    };
    const first = await twoLives(own);
    m.markGoal(first, 1, true);
    const second = await twoLives(m.setupFrom(first));
    const fresh = m.compare(first, second);
    expect(fresh.goal.b).toMatchObject({ reached: 0, counted: 0, unticked: 1 });          // Life 2 was cut short (Line A2)
    expect([fresh.goal.p, fresh.goal.difference]).toEqual([null, null]);
    expect(fresh.goal.verdict).toBe("B has no life ticked yet, so there's nothing to test. Tick its lives in its report.");
    m.markGoal(second, 1, false);
    const ticked = m.compare(first, second);
    const report = m.report(second).goal!;
    expect(ticked.goal.b).toMatchObject({ reached: report.reached, counted: report.counted, unticked: report.unticked });
    expect([report.reached, report.counted, report.unticked]).toEqual([0, 1, 0]);
    expect(ticked.goal.p).toBe(fisherExact(1, 1, 0, 1));
    expect(ticked.goal.verdict).toBe(chanceText(1, 0));                     // run again unchanged: chance alone (audit A7)
  });

  it('a first run whose setup can\'t be read gives a changed link, and says why in the log (review M4)', async () => {
    const { m } = manager();
    const first = await ended(m, cfg());
    fs.writeFileSync(path.join(root, first, 'config.json'), '{ not json', 'utf8');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const linked = await ended(m, { ...cfg(), parent: { runId: first, changed: false } });
    expect(RunStore.open(path.join(root, linked)).config.parent).toEqual({ runId: first, changed: true });
    expect(errors).toHaveBeenCalledWith('Reading the first run of a pair failed:', expect.anything());
    errors.mockRestore();
  });

  it('refuses the same run twice, a run still going, and an unknown run', async () => {
    const { m } = manager();
    const first = await ended(m, cfg());
    expect(() => m.compare(first, first)).toThrow('Choose two different runs to compare.');
    const live = m.start(cfg()).runId!;
    expect(() => m.compare(first, live)).toThrow('You can compare a run once it has ended.');
    m.stop(live);
    expect(() => m.compare(first, 'no-such-run')).toThrow("Couldn't find that run.");
    expect(m.compare(first, live).a.runId).toBe(first);
  });
});

describe('deleting and renaming a run (audit P1-6)', () => {
  /** A trash that takes the folder away, as the system bin does, and remembers what it was given. */
  const bin = () => {
    const taken: string[] = [];
    return { taken, trashItem: async (p: string) => { taken.push(p); fs.rmSync(p, { recursive: true, force: true }); } };
  };
  const ended = async (m: RunManager): Promise<string> => {
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 5);
    m.stop(id);
    return id;
  };

  it('moves an ended run’s whole folder to the bin, so it leaves the list', async () => {
    const trash = bin();
    const { m } = manager({ trashItem: trash.trashItem });
    const id = await ended(m);
    await m.deleteRun(id);
    expect(trash.taken).toEqual([path.join(root, id)]);
    expect(m.list()).toEqual([]);
  });

  it('refuses the open run, and never deletes anything outside the runs folder', async () => {
    const trash = bin();
    const { m } = manager({ trashItem: trash.trashItem });
    const id = m.start(cfg()).runId!;
    await expect(m.deleteRun(id)).rejects.toThrow('Stop this run before you delete it.');
    for (const bad of ['../x', '..', 'a/b', 'a\b', '.hidden', 'nothing-here']) {
      await expect(m.deleteRun(bad), bad).rejects.toThrow("Couldn't find that run");
    }
    expect(trash.taken).toEqual([]);
  });

  it('deletes a folder that can’t be opened as a run (its setup is damaged)', async () => {
    const trash = bin();
    const { m } = manager({ trashItem: trash.trashItem });
    fs.mkdirSync(path.join(root, 'broken-run'));
    fs.writeFileSync(path.join(root, 'broken-run', 'config.json'), '{ not json');
    expect(m.overview().unreadable.map((u) => u.folder)).toEqual(['broken-run']);
    await m.deleteRun('broken-run');
    expect(trash.taken).toEqual([path.join(root, 'broken-run')]);
  });

  it('says so in plain words, and keeps the run, when the bin can’t take it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { m } = manager({ trashItem: () => Promise.reject(new Error('EPERM C:\secret\path')) });
    const id = await ended(m);
    await expect(m.deleteRun(id)).rejects.toThrow(/^The run couldn't be moved to the bin\. Try again/);
    expect(m.list().map((r) => r.id)).toEqual([id]);
    log.mockRestore();
  });

  it('renames an ended run: its list entry, its report, its saved summary and its setup', async () => {
    const { m } = manager();
    const id = await ended(m);
    m.renameRun(id, '  Trust on the beach  ');
    expect(m.list()[0].name).toBe('Trust on the beach');
    expect(m.report(id).name).toBe('Trust on the beach');
    expect(JSON.parse(fs.readFileSync(path.join(root, id, 'summary.json'), 'utf8')).name).toBe('Trust on the beach');
    expect(JSON.parse(fs.readFileSync(path.join(root, id, 'config.json'), 'utf8')).name).toBe('Trust on the beach');
    expect(fs.existsSync(path.join(root, id))).toBe(true);                // the folder keeps its name: it is the run's id
  });

  it('refuses an empty name, one over 60 characters, a line break, and the open run', async () => {
    const { m } = manager();
    const id = await ended(m);
    expect(() => m.renameRun(id, '   ')).toThrow('Give the run a name.');
    expect(() => m.renameRun(id, 'x'.repeat(61))).toThrow('Keep the run name to 60 characters or fewer.');
    expect(() => m.renameRun(id, 'a\nb')).toThrow("Names can't contain line breaks.");
    const open = m.start(cfg()).runId!;
    expect(() => m.renameRun(open, 'New')).toThrow('Stop this run before you rename it.');
    expect(m.list().find((r) => r.id === id)!.name).toBe(cfg().name);
  });
});

describe('a stopped run whose agents are still answering (audit P1-6)', () => {
  it('says to wait for the answers, not to stop it, before a delete or a rename', async () => {
    const p = new FakeProvider({ manual: true });
    const trashed: string[] = [];
    const { m } = manager({ providerFactory: () => p, trashItem: async (dir) => { trashed.push(dir); } });
    const id = m.start(asking()).runId!;
    const c = m.activeController()!;
    expect(m.stop(id)).toEqual({ interviewing: true });
    expect(m.active()).toBeNull();
    await expect(m.deleteRun(id)).rejects.toThrow('The agents are still answering the questions. Delete it once they are done.');
    expect(() => m.renameRun(id, 'New')).toThrow('The agents are still answering the questions. Rename it once they are done.');
    expect(trashed).toEqual([]);
    for (let i = 0; i < 6; i++) p.release();
    await c.whenInterviewed();
    await m.deleteRun(id);
    expect(trashed).toEqual([path.join(root, id)]);
  });
});

describe('a run made with an older version of the app (Task 0.2, R-OF8)', () => {
  /** As a run saved before Task 0.2: its setup has no app versions (RunStore.create always stamps the current ones). */
  const makeOld = (id: string): void => {
    const file = path.join(root, id, 'config.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Omit<RunConfig, 'world'>> & { world: Partial<RunConfig['world']> };
    delete saved.rulesVersion;
    delete saved.world.worldgenVersion;
    fs.writeFileSync(file, JSON.stringify(saved, null, 2), 'utf8');
  };
  const paused = async (setup: RunConfig): Promise<string> => {
    const { m } = manager();
    const id = m.start(setup).runId!;
    await runFor(m.activeController()!, 6);
    m.pause(id);
    makeOld(id);
    return id;
  };
  /** The message `f` throws, whole (review minor 4: never only its start). */
  const thrown = (f: () => unknown): string => {
    try {
      f();
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    return 'nothing was thrown';
  };
  const OLDER_RUN = "This run was made with an older version of the app, so it can't be continued. Its replay and report still work, and Run again starts a new run like it.";

  it('refuses to resume a paused run made with an older app version', async () => {
    const id = await paused(cfg());
    const { m: later } = manager();                    // the app restarted (and was updated): the run is not open
    expect(thrown(() => later.resume(id))).toBe(OLDER_RUN);
    expect(later.active()).toBeNull();
    expect(later.list().find((r) => r.id === id)?.status).toBe('paused');
  });

  it('refuses to resume a paused run saved with rules version 3: its agents kept the old history (Task 4.6, Ruling LF)', async () => {
    const { m } = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 6);
    m.pause(id);
    const file = path.join(root, id, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), rulesVersion: 3 }, null, 2), 'utf8');
    const { m: later } = manager();
    expect(thrown(() => later.resume(id))).toBe(OLDER_RUN);
    expect(later.list().find((r) => r.id === id)?.status).toBe('paused');
  });

  it('an older paused run with no save point says so on Resume, so Home offers to stop it, and Stop ends it unasked (fix round 1, I1)', async () => {
    const id = await paused(asking());
    fs.rmSync(path.join(root, id, 'snapshots'), { recursive: true });
    const { m: later } = manager();
    expect(thrown(() => later.resume(id))).toBe(NO_SAVE_POINT);
    expect(later.stop(id)).toEqual({ interviewing: false });
    expect(later.list().find((r) => r.id === id)?.status).toBe('stopped');
    const interviews = RunStore.open(path.join(root, id)).readEvents().filter((e) => e.type === 'interview');
    expect(interviews.map((e) => e.type === 'interview' && e.error)).toEqual([OLDER_APP, OLDER_APP, OLDER_APP]);
  });

  it('an older run the app closed on while it was being made is never started from the beginning: it has no save point (fix round 1, I1)', () => {
    const store = RunStore.create(root, cfg());               // made, and then nothing: no log and no save point yet
    makeOld(store.meta.id);
    const { m } = manager();
    m.markCrashedRunsPaused();
    expect(thrown(() => m.resume(store.meta.id))).toBe(NO_SAVE_POINT);
    expect(m.active()).toBeNull();
    expect(RunStore.open(store.dir).readEvents(['run_started'])).toEqual([]);
    expect(m.stop(store.meta.id)).toEqual({ interviewing: false });
    expect(m.list().find((r) => r.id === store.meta.id)?.status).toBe('stopped');
  });

  it('stops an older paused run without opening it, and its interview says why nobody was asked', async () => {
    const id = await paused(asking());
    let made = 0;
    const { m: later } = manager({ providerFactory: () => { made++; return new FakeProvider(); } });
    expect(later.stop(id)).toEqual({ interviewing: false });
    expect(later.list().find((r) => r.id === id)?.status).toBe('stopped');
    expect(made).toBe(0);
    const interviews = RunStore.open(path.join(root, id)).readEvents().filter((e) => e.type === 'interview');
    expect(interviews.map((e) => e.type === 'interview' && [e.condition, e.answers, e.costUsd, e.error]))
      .toEqual(['full', 'notebook', 'none'].map((c) => [c, null, 0, OLDER_APP]));
    expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(true);
  });

  it('Run again from an older run starts a run with the current versions, marked changed', async () => {
    const { m } = manager();
    const first = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 3);
    m.stop(first);
    makeOld(first);
    const { m: later } = manager();
    expect(later.report(first).agents).toHaveLength(1);         // it still opens and shows its report
    const again = later.start(later.setupFrom(first));
    expect(again.ok).toBe(true);
    const saved = JSON.parse(fs.readFileSync(path.join(root, again.runId!, 'config.json'), 'utf8')) as RunConfig;
    expect([saved.rulesVersion, saved.world.worldgenVersion]).toEqual([RULES_VERSION, WORLDGEN_VERSION]);
    expect(saved.parent).toEqual({ runId: first, changed: true });
    await runFor(later.activeController()!, 3);
    later.stop(again.runId!);
    expect(later.compare(first, again.runId!).differences).toEqual([
      { path: 'appVersion', label: 'Made with', from: 'an older app version', to: 'this app version' },
    ]);
  });
});

// R-I9, R-I10 (research audit): "Shuffle agent slots" is made once, as the run starts, from its island seed; "Run again"
// opens the setup as it was set up, the same seed and all, so it shuffles the same way and counts as unchanged.
describe('slot shuffle and seeds through Run again (R-I9, R-I10)', () => {
  const ended = async (m: RunManager, c: RunConfig): Promise<string> => {
    const id = m.start(c).runId!;
    await runFor(m.activeController()!, 3);
    m.stop(id);
    return id;
  };
  const shuffling = (): RunConfig => ({
    ...cfg(), world: { ...classicWorld(31), smarter: { ...SMARTER_OFF } },
    agents: ['fake', 'fake-villager', 'fake-market'].map((m, i) => defaultAgent(i as 0, 'fake', m)),
    research: { sampling: { temperature: null, topP: null, seed: null, maxReplyTokens: null }, agents: {}, shuffleSlots: true, formatTrial: true },
  });

  it('saves the shuffled setup with where each model came from; Run again opens it unshuffled, and runs it unchanged', async () => {
    const { m } = manager();
    const id = await ended(m, shuffling());
    const saved = RunStore.open(path.join(root, id)).config;
    expect(saved.research?.slots).toBeDefined();
    for (const a of saved.agents) expect(a.model).toBe(shuffling().agents.find((x) => x.id === saved.research!.slots![a.id])!.model);
    const again = m.setupFrom(id);
    expect(again.world.seed).toBe(31);
    expect(again.agents.map((a) => a.model)).toEqual(shuffling().agents.map((a) => a.model));
    expect(again.research?.slots).toBeUndefined();
    const second = await ended(m, again);
    const config2 = RunStore.open(path.join(root, second)).config;
    expect(config2.agents.map((a) => a.model)).toEqual(saved.agents.map((a) => a.model));
    expect(config2.parent).toEqual({ runId: id, changed: false });
  });
});
