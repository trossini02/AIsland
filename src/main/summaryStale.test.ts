import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { SMARTER_OFF, classicWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../shared/config';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import { runFor, type Driver } from '../run/controller';
import { aggregateModels } from '../run/models';
import { RunStore } from '../run/store';
import { buildSummary, loadSummaries, STATS_VERSION, SUMMARY_FILE } from '../run/summary';
import { RunManager } from './runs';

/**
 * Line A2: a summary.json saved by an older app holds numbers worked out by the older rules (the last life counted only
 * when reached, audit A1; "Lots of crime" from a mean of per-agent rates, audit A4), and a copied run folder keeps the
 * original's id inside it (audit A8). The Models screen and the comparison read the saved summary, so these must be
 * caught there, not only in the report.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-stale-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const cfg = (patch: Partial<RunConfig> = {}): RunConfig => ({
  // Smarter agents off (on in every preset since Task 4.7): aggregateModels with no Smarter filter counts only runs with it off (Ruling FG).
  ...defaultRunConfig({ ...classicWorld(1), smarter: { ...SMARTER_OFF } }), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
  ...patch,
});
const manager = () => new RunManager({
  root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
  driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true,
});

async function stoppedRun(c: RunConfig, seconds = 1000): Promise<string> {
  const m = manager();
  const id = m.start(c).runId!;
  await runFor(m.activeController()!, seconds);
  m.stop(id);
  return id;
}

const summaryFile = (id: string): string => path.join(root, id, SUMMARY_FILE);
const readJson = (file: string): Record<string, any> => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>;
const writeJson = (file: string, v: unknown): void => fs.writeFileSync(file, JSON.stringify(v));

describe('summaries saved by an older app (Line A2)', () => {
  it('a summary from before the stats version is rebuilt from the log, and saved again with it', { timeout: 30_000 }, async () => {
    const id = await stoppedRun(cfg({ resetEveryHours: 0.25, goal: { id: 'custom', n: null, place: null, text: 'Be kind.' } }));
    const store = RunStore.open(path.join(root, id));
    const fresh = buildSummary(store.meta, store.config, store.readEvents());
    expect(fresh.statsVersion).toBe(STATS_VERSION);
    // As an older app saved it: no version, and the cut-short last life counted (it reached the goal, audit A1).
    const { statsVersion: _v, ...old } = readJson(summaryFile(id));
    writeJson(summaryFile(id), { ...old, goal: { ...old.goal, reached: fresh.goal!.reached + 1, counted: fresh.goal!.counted + 1 } });
    const [s] = loadSummaries(root);
    expect([s.goal!.reached, s.goal!.counted]).toEqual([fresh.goal!.reached, fresh.goal!.counted]);
    expect(readJson(summaryFile(id))).toMatchObject({ statsVersion: STATS_VERSION, goal: { counted: fresh.goal!.counted } });
  });

  it('one whose log can no longer be read is kept as it was saved, never dropped from the Models screen', { timeout: 30_000 }, async () => {
    const id = await stoppedRun(cfg());
    const { statsVersion: _v, ...old } = readJson(summaryFile(id));
    writeJson(summaryFile(id), old);
    const log = path.join(root, id, 'events.jsonl');
    fs.rmSync(log);
    fs.mkdirSync(log);                                           // a log that can't be read at all
    const all = loadSummaries(root);
    expect(all.map((s) => s.runId)).toEqual([id]);
  });

  it('one whose log was cut short keeps its saved numbers, and nothing is written over it (review C-1)', { timeout: 30_000 }, async () => {
    const id = await stoppedRun(cfg());
    const { statsVersion: _v, ...old } = readJson(summaryFile(id));
    const saved = JSON.stringify(old);
    fs.writeFileSync(summaryFile(id), saved);
    const log = path.join(root, id, 'events.jsonl');
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').split('\n').slice(0, 3).join('\n') + '\n');
    const [s] = loadSummaries(root);
    expect(s.agents[0].counts.decisions).toBe(old.agents[0].counts.decisions);
    expect(fs.readFileSync(summaryFile(id), 'utf8')).toBe(saved);
  });
});

describe('a copied run folder (audit A8)', () => {
  it('reads under its own folder name, and the Models screen counts its hours once', { timeout: 30_000 }, async () => {
    const id = await stoppedRun(cfg());
    fs.cpSync(path.join(root, id), path.join(root, `${id}-copy`), { recursive: true });
    const summaries = loadSummaries(root);
    expect(summaries.map((s) => s.runId).sort()).toEqual([id, `${id}-copy`].sort());
    const one = summaries.find((s) => s.runId === id)!;
    const [row] = aggregateModels(summaries, {});
    expect(row.runs).toBe(1);
    expect(row.hoursAlive).toBeCloseTo(one.agents[0].hoursAlive, 9);
  });
});
