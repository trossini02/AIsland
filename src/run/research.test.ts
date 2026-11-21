import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld } from '../shared/config';
import type { RunEvent, RunMeta } from '../shared/events';
import { exportJson } from './export';
import { RunStore, TICK_FAILED } from './store';

/** Line A1: what the run folder keeps for a research paper (store level). */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-research-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const cfg = () => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')] });
const WALL = Date.UTC(2026, 10, 14, 12, 0, 0, 250);

describe('wall-clock time on every event', () => {
  it('is added next to the run time when the event is logged, the event otherwise as it was', () => {
    const s = RunStore.create(root, cfg());
    s.now = () => WALL;
    s.append({ t: 12.5, type: 'resumed' });
    s.flush();
    const [line] = fs.readFileSync(path.join(s.dir, 'events.jsonl'), 'utf8').trim().split('\n');
    expect(line).toBe('{"t":12.5,"type":"resumed","wall":"2026-11-14T12:00:00.250Z"}');
    expect(s.readEvents(undefined, { wall: true })).toEqual([{ t: 12.5, type: 'resumed', wall: '2026-11-14T12:00:00.250Z' }]);
    // The app's own readers work in run time, and get the event as it always was.
    expect(s.readEvents()).toEqual([{ t: 12.5, type: 'resumed' }]);
  });

  it('keeps a wall time the event already has', () => {
    const s = RunStore.create(root, cfg());
    s.now = () => WALL;
    s.append({ t: 1, type: 'resumed', wall: '2026-01-01T00:00:00.000Z' } as RunEvent);
    s.flush();
    expect(s.readEvents(['resumed'], { wall: true })[0].wall).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('the JSON export', () => {
  it('keeps the wall-clock time of each event', () => {
    const s = RunStore.create(root, cfg());
    s.now = () => WALL;
    s.append({ t: 0, type: 'run_started', config: s.config });
    s.append({ t: 3, type: 'stopped' });
    s.flush();
    const out = JSON.parse(fs.readFileSync(exportJson(s, path.join(s.dir, 'export')), 'utf8')) as { events: RunEvent[] };
    expect(out.events.map((e) => e.wall)).toEqual(['2026-11-14T12:00:00.250Z', '2026-11-14T12:00:00.250Z']);
  });
});

describe('provenance.json', () => {
  const read = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'provenance.json'), 'utf8')) as Record<string, any>;

  it('is written once as the run is made: format, app version and commit, system, seed', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string };
    const s = RunStore.create(root, cfg(), new Date(WALL));
    const p = read(s.dir);
    expect(p).toMatchObject({
      formatVersion: 2, createdAt: '2026-11-14T12:00:00.250Z', worldSeed: 1,
      app: { name: 'AIsland', version: pkg.version, commit: expect.any(String) },
      system: { platform: process.platform, release: os.release(), arch: process.arch },
      runtime: { node: process.versions.node, electron: process.versions.electron ?? null, chrome: process.versions.chrome ?? null },
      sessions: [],
    });
    expect(p.app.commit.length).toBeGreaterThan(0);              // "unknown" outside a build
  });

  it('gains a session each time the run starts or resumes, with the app and system it ran on', () => {
    const s = RunStore.create(root, cfg());
    s.now = () => WALL;
    s.noteSession('start');
    s.noteSession('resume');
    expect(read(s.dir).sessions).toEqual([
      expect.objectContaining({ kind: 'start', at: '2026-11-14T12:00:00.250Z', app: expect.objectContaining({ version: expect.any(String) }), runtime: expect.any(Object) }),
      expect.objectContaining({ kind: 'resume', at: '2026-11-14T12:00:00.250Z' }),
    ]);
  });

  it('keeps the format of a run whose meta was lost and rebuilt', () => {
    const s = RunStore.create(root, cfg());
    fs.rmSync(path.join(s.dir, 'meta.json'));
    expect(RunStore.open(s.dir).formatVersion).toBe(2);
  });
});

describe('when a run started and ended, and why it ended', () => {
  const at = (ms: number) => new Date(WALL + ms).toISOString();
  const made = () => {
    const s = RunStore.create(root, cfg());
    let ms = 0;
    s.now = () => WALL + ms;
    return { s, tick: (n: number) => { ms += n; } };
  };

  it('keeps when it first started, and stamps every meta write', () => {
    const { s, tick } = made();
    tick(1000);
    s.updateMeta({ status: 'running' });
    tick(1000);
    s.updateMeta({ status: 'paused', pauseReason: 'user' });
    tick(1000);
    s.updateMeta({ status: 'running', pauseReason: null });
    expect(s.meta).toMatchObject({ startedAt: at(1000), updatedAt: at(3000), endedAt: null, endReason: null });
  });

  it('ends finished, stopped by the owner, at the spending limit, or as the app closed', () => {
    const ended = (patches: Partial<RunMeta>[]) => {
      const { s, tick } = made();
      for (const p of patches) { tick(1000); s.updateMeta(p); }
      return [s.meta.endReason, s.meta.endedAt];
    };
    expect(ended([{ status: 'running' }, { status: 'finished' }])).toEqual(['finished', at(2000)]);
    expect(ended([{ status: 'running' }, { status: 'stopped' }])).toEqual(['stopped_by_owner', at(2000)]);
    expect(ended([{ status: 'running' }, { status: 'paused', pauseReason: 'spending_limit' }, { status: 'stopped', pauseReason: null }])).toEqual(['spending_limit', at(3000)]);
    expect(ended([{ status: 'running' }, { status: 'stopped', endReason: 'app_closed' }])).toEqual(['app_closed', at(2000)]);
  });

  it('a crash ends it where it was last saved, and a resume takes that back', () => {
    const { s, tick } = made();
    tick(1000);
    s.updateMeta({ status: 'running' });
    tick(5000);
    s.markCrashed('AIsland closed while this run was going.');
    expect(s.meta).toMatchObject({ status: 'paused', pauseReason: 'crash_resume', endReason: 'crash', endedAt: at(1000) });
    tick(1000);
    s.updateMeta({ status: 'running', pauseReason: null, pauseMessage: null });
    expect(s.meta).toMatchObject({ endReason: null, endedAt: null, startedAt: at(1000) });
  });

  it('a crashed run stopped without resuming stays ended by the crash, when it crashed', () => {
    const { s, tick } = made();
    tick(1000);
    s.updateMeta({ status: 'running' });
    tick(5000);
    s.markCrashed('closed');
    tick(1000);
    s.updateMeta({ status: 'stopped', pauseReason: null, pauseMessage: null });
    expect(s.meta).toMatchObject({ status: 'stopped', endReason: 'crash', endedAt: at(1000) });
  });
  it('a run that paused itself after a failed tick, then stopped by the owner, ended by the owner, not by a crash (review I4)', () => {
    const { s, tick } = made();
    tick(1000);
    s.updateMeta({ status: 'running' });
    tick(1000);
    s.updateMeta({ status: 'paused', pauseReason: 'crash_resume', pauseMessage: TICK_FAILED });
    expect(s.meta.endReason).toBeNull();
    tick(1000);
    s.updateMeta({ status: 'stopped', pauseReason: null, pauseMessage: null });
    expect(s.meta).toMatchObject({ status: 'stopped', endReason: 'stopped_by_owner', endedAt: at(3000) });
  });

  it('a run crash-paused before Line A1 (no end reason saved) and stopped now still ended by a crash', () => {
    const { s, tick } = made();
    tick(1000);
    s.updateMeta({ status: 'paused', pauseReason: 'crash_resume', pauseMessage: 'AIsland closed while this run was going. Resume it to continue.' });
    tick(1000);
    s.updateMeta({ status: 'stopped', pauseReason: null, pauseMessage: null });
    expect(s.meta).toMatchObject({ status: 'stopped', endReason: 'crash' });
  });
});
