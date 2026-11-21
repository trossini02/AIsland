import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { classicWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../shared/config';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import { readCalls } from '../run/calls';
import { RunController, runFor, type Driver } from '../run/controller';
import { RunStore } from '../run/store';
import { RunManager } from './runs';

/** Line A1: every run says when and why it ended, a crash found on the next start included, and stays readable. */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-end-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const cfg = (patch: Partial<RunConfig> = {}): RunConfig => ({
  ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, interview: { atEnd: false, custom: [] }, ...patch,
});
const manager = (costUsd = 0) => new RunManager({
  root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
  driverFactory: manualDriver, providerFactory: () => new FakeProvider({ costUsd }), allowFake: true,
});
const metaOf = (id: string) => RunStore.open(path.join(root, id)).meta;

describe('why a run ended', () => {
  it('the owner stopped it', async () => {
    const m = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 20);
    m.stop(id);
    expect(metaOf(id)).toMatchObject({ status: 'stopped', endReason: 'stopped_by_owner', endedAt: expect.any(String), startedAt: expect.any(String) });
  });

  it('it ran its length', async () => {
    const store = RunStore.create(root, cfg());
    const c = new RunController(store.config, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider(), lengthSecondsOverride: 30 });
    c.start();
    await runFor(c, 40);
    expect(metaOf(store.meta.id)).toMatchObject({ status: 'finished', endReason: 'finished' });
  });

  it('it was stopped at its spending limit', async () => {
    const m = manager(0.5);
    const id = m.start(cfg({ spendingLimitUsd: 1 })).runId!;
    await runFor(m.activeController()!, 60);
    expect(metaOf(id)).toMatchObject({ status: 'paused', pauseReason: 'spending_limit', endReason: null });
    m.stop(id);
    expect(metaOf(id)).toMatchObject({ status: 'stopped', endReason: 'spending_limit' });
  });

  it('the owner stopped it after it paused itself on a failed tick: stopped by the owner, not a crash (review I4)', async () => {
    let tick: ((dt: number) => Promise<void>) | null = null;
    const store = RunStore.create(root, cfg());
    const c = new RunController(store.config, { store, driver: { start(t) { tick = t; }, stop() {} }, sleep: async () => {}, providerFor: () => new FakeProvider() });
    c.start();
    await runFor(c, 10);
    c.tick = async () => { throw new Error('a bug on the island'); };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await tick!(1);
    quiet.mockRestore();
    expect(metaOf(store.meta.id)).toMatchObject({ status: 'paused', pauseReason: 'crash_resume', endReason: null });
    await c.stop();
    expect(metaOf(store.meta.id)).toMatchObject({ status: 'stopped', endReason: 'stopped_by_owner' });
  });

  it('the app was quit while it ran', async () => {
    const m = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 20);
    await m.stopAll();
    expect(metaOf(id)).toMatchObject({ status: 'stopped', endReason: 'app_closed' });
  });

  it('a crash: on the next start it is readable and marked ended by a crash, its cut-off lines skipped; a resume takes that back', async () => {
    const m = manager();
    const id = m.start(cfg()).runId!;
    await runFor(m.activeController()!, 20);
    const dir = path.join(root, id);
    const lastWrite = metaOf(id).updatedAt;
    // The app dies: the meta still says running, and the logs end mid-line.
    fs.appendFileSync(path.join(dir, 'events.jsonl'), '{"t":21,"type":"act');
    fs.appendFileSync(path.join(dir, 'calls.jsonl'), '{"kind":"call","t":21,"agen');
    expect(metaOf(id).status).toBe('running');
    const after = manager();
    after.markCrashedRunsPaused();
    expect(metaOf(id)).toMatchObject({ status: 'paused', pauseReason: 'crash_resume', endReason: 'crash', endedAt: lastWrite });
    const store = RunStore.open(dir);
    expect(store.readEvents().at(-1)).toMatchObject({ type: 'paused', reason: 'crash_resume' });
    expect(readCalls(dir).length).toBeGreaterThan(0);
    after.resume(id);
    expect(metaOf(id)).toMatchObject({ status: 'running', endReason: null, endedAt: null });
  });
});
