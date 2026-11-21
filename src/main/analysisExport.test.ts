import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { classicWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../shared/config';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import { runFor, type Driver } from '../run/controller';
import { RunStore } from '../run/store';
import { RunManager } from './runs';

// Line A2: "Export for analysis" on the Runs screen: the ticked runs, or every run that has ended, in one new folder.

let base: string;
let root: string;
let exportsDir: string;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-forana-'));
  root = path.join(base, 'runs');
  exportsDir = path.join(base, 'exports');
});
afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const cfg = (): RunConfig => ({
  ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
});
let opened: string[] = [];
const manager = () => new RunManager({
  root, exportsDir, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
  driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true,
  openPath: async (p) => { opened.push(p); return ''; },
});
const runIdsIn = (folder: string): string[] =>
  fs.readFileSync(path.join(folder, 'runs.csv'), 'utf8').split('\r\n').slice(1).filter(Boolean).map((l) => l.split(',')[0]).sort();

describe('export for analysis from the run list (Line A2)', () => {
  it('writes every ended run, or just the ones asked for, to a new folder beside the runs, never inside them', { timeout: 30_000 }, async () => {
    opened = [];
    const m = manager();
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const id = m.start(cfg()).runId!;
      await runFor(m.activeController()!, 40);
      m.stop(id);
      ids.push(id);
    }
    const going = m.start(cfg()).runId!;                         // still running: not part of "every ended run"
    const all = m.exportForAnalysis(null);
    expect(all.runs).toBe(2);
    expect(path.dirname(all.folder)).toBe(exportsDir);
    expect(runIdsIn(all.folder)).toEqual([...ids].sort());
    expect(fs.existsSync(path.join(all.folder, 'codebook.md'))).toBe(true);
    expect(RunStore.scan(root).broken).toEqual([]);              // nothing new in the runs folder
    const one = m.exportForAnalysis([ids[1]]);
    expect(one.folder).not.toBe(all.folder);
    expect(runIdsIn(one.folder)).toEqual([ids[1]]);
    // The run going on now can't be exported (its numbers still move), nor a run that isn't there.
    expect(() => m.exportForAnalysis([going])).toThrow('Stop the run first, then export it.');
    expect(() => m.exportForAnalysis(['no-such-run'])).toThrow("Couldn't find that run.");
    await m.showAnalysisFolder();
    expect(opened).toEqual([one.folder]);
  });

  it('says so when there is nothing to export', () => {
    expect(() => manager().exportForAnalysis(null)).toThrow('There are no ended runs to export yet.');
    expect(() => manager().exportForAnalysis([])).toThrow('There are no ended runs to export yet.');
  });
});
