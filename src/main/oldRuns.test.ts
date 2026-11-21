import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { SMARTER_OFF, classicWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../shared/config';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import type { RunMeta } from '../shared/events';
import { runFor, type Driver } from '../run/controller';
import { RunStore, SETUP_DAMAGED, SETUP_MISSING, SETUP_UNKNOWN } from '../run/store';
import { SimClock } from '../sim/clock';
import { withoutCopies } from '../run/models';
import { loadSummaries } from '../run/summary';
import { RunManager } from './runs';

/**
 * Final review (Ruling KK item 6): a run folder whose meta, config or log is missing or damaged, or was saved in an old
 * shape, never breaks the run list, a report or the Models screen. It is listed by its folder name as one that can't be
 * opened. Each fixture is a copy of a real run's folder with one thing broken.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-old-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const cfg = (): RunConfig => ({
  // Smarter agents off (on in every preset since Task 4.7): compareModels with no Smarter filter counts only runs with it off (Ruling FG).
  ...defaultRunConfig({ ...classicWorld(1), smarter: { ...SMARTER_OFF } }), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
});
const manager = () => new RunManager({
  root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
  driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true,
});

/** One real, stopped run, and copies of its folder each with one thing broken; returns the good run's id. */
async function fixtures(): Promise<string> {
  const m = manager();
  const id = m.start(cfg()).runId!;
  await runFor(m.activeController()!, 40);
  m.stop(id);
  const good = path.join(root, id);
  const copy = (name: string, change: (dir: string) => void): void => {
    const dir = path.join(root, name);
    fs.cpSync(good, dir, { recursive: true });
    fs.rmSync(path.join(dir, 'summary.json'), { force: true });
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ ...meta, id: name }));
    change(dir);
  };
  const json = (dir: string, file: string, change: (v: Record<string, any>) => unknown): void => {
    const v = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Record<string, any>;
    fs.writeFileSync(path.join(dir, file), JSON.stringify(change(v)));
  };
  fs.mkdirSync(path.join(root, 'zz-empty-folder'));
  copy('zz-no-meta', (d) => fs.rmSync(path.join(d, 'meta.json')));
  copy('zz-bad-meta', (d) => fs.writeFileSync(path.join(d, 'meta.json'), '{"id": "zz-bad-meta", "name": '));
  copy('zz-old-meta', (d) => json(d, 'meta.json', (m) => { delete m.agents; return m; }));
  copy('zz-no-config', (d) => fs.rmSync(path.join(d, 'config.json')));
  copy('zz-bad-config', (d) => fs.writeFileSync(path.join(d, 'config.json'), 'not json'));
  // A setup from before Stage 4 has no law: reading it the way newer runs are read would throw.
  copy('zz-old-config', (d) => json(d, 'config.json', (c) => { delete c.world.law; return c; }));
  // Left "running" by a crash, with a setup that can't be read: what the app checks first when it opens.
  copy('zz-crashed-bad-config', (d) => {
    json(d, 'meta.json', (m) => ({ ...m, status: 'running' }));
    fs.writeFileSync(path.join(d, 'config.json'), '{');
  });
  // A damaged log is still a run: its unreadable lines are skipped.
  copy('zz-bad-events', (d) => fs.writeFileSync(path.join(d, 'events.jsonl'), '\u0000\u0001garbage\n{"t": 1, "type": \n'));
  copy('zz-no-events', (d) => fs.rmSync(path.join(d, 'events.jsonl')));
  return id;
}

// Since Task 8.4 (final review M4, bug check N7): a missing, damaged or old meta is rebuilt from the setup and the log, so
// those runs open; a folder with no run file at all isn't listed. Only a setup that can't be read keeps a run from opening.
const BROKEN = ['zz-bad-config', 'zz-crashed-bad-config', 'zz-no-config', 'zz-old-config'];
const REBUILT = ['zz-bad-meta', 'zz-no-meta', 'zz-old-meta'];

describe('old or unreadable run folders (final review, Ruling KK item 6)', () => {
  it('the run list shows every readable run, and names each folder that can’t be opened', async () => {
    const good = await fixtures();
    const m = manager();
    expect(m.list().map((r) => r.id).sort()).toEqual([good, 'zz-bad-events', 'zz-no-events', ...REBUILT].sort());
    expect(m.unreadable()).toEqual(BROKEN);
    for (const id of REBUILT) expect(m.list().find((r) => r.id === id), id).toMatchObject({ status: 'stopped', agents: [{ id: 'agent-1' }] });
  }, 20_000);

  it('opening the app with a crashed run whose setup can’t be read goes on, and marks the readable ones paused', async () => {
    await fixtures();
    const m = manager();
    expect(() => m.markCrashedRunsPaused()).not.toThrow();
    const crashed = JSON.parse(fs.readFileSync(path.join(root, 'zz-crashed-bad-config', 'meta.json'), 'utf8')) as { status: string };
    expect(crashed.status).toBe('running');                // left as it was: nothing could be read to pause it
  }, 20_000);

  it('a report opens for a readable run with a damaged or missing log, and says plainly when a run can’t be opened', async () => {
    const good = await fixtures();
    const m = manager();
    expect(m.report(good).agents).toHaveLength(1);
    expect(m.report('zz-bad-events').agents).toHaveLength(1);
    expect(m.report('zz-no-events').agents).toHaveLength(1);
    for (const id of REBUILT) expect(m.report(id).agents, id).toHaveLength(1);
    for (const id of ['zz-bad-config', 'zz-no-config', 'zz-old-config']) {
      expect(() => m.report(id), id).toThrow(`This run can't be opened. Its folder is ${id}.`);
    }
  }, 20_000);

  it('the Models screen counts the readable runs and leaves the others out', async () => {
    const good = await fixtures();
    const m = manager();
    const rows = m.compareModels({});
    expect(rows.map((r) => r.model)).toEqual(['fake']);
    // Each readable folder is read; the folders are copies of one run, so the Models screen counts each copy once (audit A8).
    const read = loadSummaries(root);
    expect(read.map((s) => s.runId).sort()).toEqual([good, 'zz-bad-events', 'zz-no-events', ...REBUILT].sort());
    expect(rows[0].runIds.sort()).toEqual(withoutCopies(read).map((s) => s.runId).sort());
    expect(rows[0].runIds).toContain(good);
  }, 20_000);
});

describe('runs after a crash or a hand edit (bug check N1, N2, N5, N6, N8; Ruling KS)', () => {
  const metaOf = (id: string) => JSON.parse(fs.readFileSync(path.join(root, id, 'meta.json'), 'utf8')) as RunMeta;
  const addLines = (id: string, events: object[]) =>
    fs.appendFileSync(path.join(root, id, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');

  it('the run list comes in one read: the runs, and each folder that can’t be opened with the reason why', async () => {
    const good = await fixtures();
    const { runs, unreadable } = manager().overview();
    expect(runs.map((r) => r.id)).toContain(good);
    expect(unreadable).toEqual([
      { folder: 'zz-bad-config', reason: SETUP_DAMAGED },
      { folder: 'zz-crashed-bad-config', reason: SETUP_DAMAGED },
      { folder: 'zz-no-config', reason: SETUP_MISSING },
      { folder: 'zz-old-config', reason: SETUP_UNKNOWN },
    ]);
  }, 20_000);

  it('a run the app closed on while its island was still being built is interrupted, and Resume starts it from the beginning', () => {
    const store = RunStore.create(root, cfg());              // made, and then nothing: no log and no save point yet
    const id = store.meta.id;
    const m = manager();
    m.markCrashedRunsPaused();
    expect(metaOf(id)).toMatchObject({ status: 'paused', pauseReason: 'crash_resume' });
    m.resume(id);
    expect(m.active()).toBe(id);
    expect(RunStore.open(store.dir).latestSnapshot()?.t).toBe(0);
    expect(RunStore.open(store.dir).readEvents(['run_started'])).toHaveLength(1);
  });

  it('a run with a log but no save point still says so on Resume, and Stop ends it', async () => {
    const m = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    fs.rmSync(path.join(root, id, 'snapshots'), { recursive: true });
    const later = manager();
    expect(() => later.resume(id)).toThrow('That run has no saved point to continue from.');
    expect(later.stop(id)).toEqual({ interviewing: false });
    expect(metaOf(id).status).toBe('stopped');
  });

  it('Stop after a crash, a resume and another crash ends the run where its kept log ends, with the clock to match (N2)', async () => {
    const m = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    const t = metaOf(id).simSeconds;
    // A first crash went on to t + 400 and was resumed at t; the second run of it got to t + 3 before the app closed again.
    addLines(id, [{ t: t + 400, type: 'outcome', agentId: 'agent-1', text: 'abandoned' }, { t, type: 'resumed' }, { t: t + 3, type: 'outcome', agentId: 'agent-1', text: 'kept' }]);
    fs.writeFileSync(path.join(root, id, 'meta.json'), JSON.stringify({ ...metaOf(id), status: 'running', simSeconds: t + 3 }));
    const later = manager();
    later.markCrashedRunsPaused();
    later.stop(id);
    expect(metaOf(id)).toMatchObject({ status: 'stopped', simSeconds: t + 3, clockLabel: new SimClock(cfg().dayLengthMinutes * 60).label(t + 3) });
  });

  it('a folder named with spaces or letters beyond A to Z opens like any other; paths outside the runs folder still don’t', async () => {
    const m = manager();
    const id = m.start(cfg()).runId!;
    m.stop(id);
    const named = 'Mon île, été 2026';
    fs.cpSync(path.join(root, id), path.join(root, named), { recursive: true });
    fs.writeFileSync(path.join(root, named, 'meta.json'), JSON.stringify({ ...metaOf(id), id: named }));
    expect(m.list().map((r) => r.id)).toContain(named);
    expect(m.report(named).agents).toHaveLength(1);
    for (const bad of ['..', '.', `..${path.sep}x`, 'a/b', 'a\\b', 'C:x']) expect(() => m.report(bad), bad).toThrow("Couldn't find that run.");
    // A name Windows would also resolve, in other letters (review M3), is not the run: nothing is rewritten under it.
    expect(() => m.report(id.toUpperCase())).toThrow("Couldn't find that run.");
    expect(fs.existsSync(path.join(root, id, 'meta.json.bak'))).toBe(false);
    expect(metaOf(id).id).toBe(id);
  });

  it('a save point that reads but can’t be rebuilt is named in plain words on Live, never with the raw error (N6)', async () => {
    const m = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    const dir = path.join(root, id, 'snapshots');
    for (const f of fs.readdirSync(dir)) {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(path.join(dir, f), JSON.stringify({ ...s, items: [null] }));
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => manager().sync(id)).toThrow(`This run can't be opened. Its folder is ${id}.`);
      expect(() => manager().resume(id)).toThrow('The run could not continue. Try again (details are in the log).');
    } finally {
      log.mockRestore();
    }
  });
});
