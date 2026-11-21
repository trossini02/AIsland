import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunSummary } from '../shared/behaviour';
import type { RunConfig } from '../shared/config';
import { compareRuns } from './experiments';
import { exportForAnalysis } from './export';
import { aggregateModels } from './models';
import { RunStore } from './store';
import { buildSummary, STATS_VERSION } from './summary';
import { decision, testConfig, testMeta } from './testEvents';

/**
 * R-I1 (research audit): which answer format each agent's model really used is recorded per decision, and now said per
 * agent (agents.csv, the summary), per model (Models) and per run side (Compare), so a model that ran without the schema is
 * never pooled unseen.
 */
const events = [
  decision(0, 'agent-1', { format: 'schema' }), decision(10, 'agent-1', { format: 'schema' }), decision(20, 'agent-1', { format: 'json' }),
  decision(0, 'agent-2', { format: 'schema' }), decision(10, 'agent-2', { skipped: true }),
];

describe('the answer formats an agent used (R-I1)', () => {
  it('each agent\'s summary counts its decisions by format (a skipped turn has none)', () => {
    const s = buildSummary(testMeta(), testConfig(), events);
    expect(s.agents.map((a) => a.formats)).toEqual([{ schema: 2, json: 1 }, { schema: 1 }]);
    expect(STATS_VERSION).toBeGreaterThanOrEqual(3);                       // saved summaries without them are rebuilt
  });

  it('the Models screen adds them up per model, and Compare per run side', () => {
    const s = buildSummary(testMeta(), testConfig(), events);
    const rows = aggregateModels([s], {});
    expect(rows.find((r) => r.model === 'x/y')?.formats).toEqual({ schema: 2, json: 1 });
    const side = (summary: RunSummary, config: RunConfig) => ({ summary, config });
    const c = compareRuns(side(s, testConfig()), side({ ...s, runId: 'run-2' }, testConfig()));
    expect(c.behaviour.find((m) => m.model === 'x/y')?.a.formats).toEqual({ schema: 2, json: 1 });
  });
});

describe('agents.csv and runs.csv say it too (R-I1)', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-formats-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('answer_formats per agent, and whether the run gave the schema its timing trial', () => {
    const store = RunStore.create(root, { ...testConfig(), research: { sampling: { temperature: null, topP: null, seed: null, maxReplyTokens: null }, agents: {}, shuffleSlots: false, formatTrial: false } });
    for (const e of events) store.append(e);
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 60 });
    const out = path.join(root, 'out');
    exportForAnalysis([store], out);
    const agents = fs.readFileSync(path.join(out, 'agents.csv'), 'utf8');
    expect(agents).toContain('"{""schema"":2,""json"":1}"');
    expect(agents).toContain('"{""schema"":1}"');
    const runs = fs.readFileSync(path.join(out, 'runs.csv'), 'utf8').slice(1).split('\r\n');
    expect(runs[1].split(',')[runs[0].split(',').indexOf('format_trial')]).toBe('false');
  });
});

describe('formatsNote never says 0% or 100% of something that happened (review M3)', () => {
  it('a share under 1% reads "<1%", and the rest ">99%"', async () => {
    const { formatsNote } = await import('../shared/behaviour');
    expect(formatsNote({ schema: 499, json: 1 })).toBe('schema >99% · json <1%');
    expect(formatsNote({ schema: 9, json: 1 })).toBe('schema 90% · json 10%');
  });
});
