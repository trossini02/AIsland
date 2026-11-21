import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RULES_VERSION, WORLDGEN_VERSION } from '../shared/config';
import { exportCsv, exportForAnalysis, exportJson } from './export';
import { cleanEvents } from './highlights';
import { computeReport } from './report';
import { RunStore } from './store';
import { buildSummary, summaryOfStore } from './summary';

/**
 * Line A1 (research-grade data): saved runs carry a format version from now on. A run saved before it (format 1, no
 * version written) must still open, and its report and summary must still build. The fixture is a real run folder made
 * with the Demo model on 7453449, before any of Line A1's code: the Full island, two agents, 150 s, stopped, with the
 * memory check at the end. Its oldest save point and nothing else were left out to keep it small.
 */
const FIXTURE = path.join(__dirname, 'fixtures', 'format-1', '20261114-202151-format-1-fixture');
/** The fixture's exports and its meta after opening, made with the code at 7453449 (before Line A1), byte for byte. */
const EXPECTED = path.join(__dirname, 'fixtures', 'format-1', 'expected-export');

let root: string;
let dir: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-format-'));
  dir = path.join(root, path.basename(FIXTURE));
  fs.cpSync(FIXTURE, dir, { recursive: true });
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('a run saved in format 1 (before Line A1)', () => {
  it('opens as it was saved, read as format 1', () => {
    const store = RunStore.open(dir);
    expect(store.meta.status).toBe('stopped');
    expect(store.meta.agents.map((a) => a.name)).toEqual(['Red', 'Blue']);
    expect(store.formatVersion).toBe(1);
    expect(RunStore.list(root).map((m) => m.id)).toEqual([path.basename(FIXTURE)]);
  });

  it('builds its report', () => {
    const store = RunStore.open(dir);
    const events = cleanEvents(store.readEvents());
    expect(events.filter((e) => e.type === 'decision')).toHaveLength(30);
    const report = computeReport(store.meta, store.config, events);
    expect(report.agents.map((a) => a.agentId)).toEqual(['agent-1', 'agent-2']);
    // The same report the code before Line A1 built: the one inside its run.json export.
    const before = JSON.parse(fs.readFileSync(path.join(EXPECTED, 'run.json'), 'utf8')) as { report: unknown };
    expect(JSON.parse(JSON.stringify(report))).toEqual(before.report);
  });

  // The CSVs were re-pinned after the a1-fixes merge because Line A2 added columns (run_id, agent_id, model, provider, ...).
  // run.json was re-pinned in Task 0.2: its config gained only "worldgenVersion": 1 and "rulesVersion": 1 (read as 1 when missing).
  // And in Task 3.2: its config gained only "homes": 5 (a saved run without a house count reads as 5; version 1 ignores it).
  // Task 4.10 re-pinned it again: its config's world gained only "socialNeeds": false (Company and fun, read as off when missing).
  it("opens without changing its meta, and exports what it exported before Line A1, with Line A2's id columns, byte for byte", () => {
    const store = RunStore.open(dir);
    expect(fs.readFileSync(path.join(dir, 'meta.json'))).toEqual(fs.readFileSync(path.join(EXPECTED, 'meta-after-open.json')));
    const out = path.join(root, 'export');
    const written = [exportJson(store, out), ...exportCsv(store, out)].map((f) => path.basename(f)).sort();
    const expected = fs.readdirSync(EXPECTED).filter((f) => f !== 'meta-after-open.json').sort();
    expect(written).toEqual(expected);
    for (const f of expected) expect(fs.readFileSync(path.join(out, f)), f).toEqual(fs.readFileSync(path.join(EXPECTED, f)));
  });

  it('builds its summary, from the saved file and rebuilt from the log', () => {
    const store = RunStore.open(dir);
    const saved = summaryOfStore(store);
    expect(saved.runId).toBe(path.basename(FIXTURE));
    fs.rmSync(path.join(dir, 'summary.json'));
    const rebuilt = buildSummary(store.meta, store.config, store.readEvents());
    expect(rebuilt).toEqual(saved);
  });
});

describe('a run saved now', () => {
  it('is stamped with the current format version', () => {
    const store = RunStore.create(root, JSON.parse(fs.readFileSync(path.join(FIXTURE, 'config.json'), 'utf8')));
    expect(store.formatVersion).toBe(2);
    expect(RunStore.open(store.dir).formatVersion).toBe(2);
  });

  it('is made with the current app versions, even from a setup saved without them (Task 0.2)', () => {
    const store = RunStore.create(root, JSON.parse(fs.readFileSync(path.join(FIXTURE, 'config.json'), 'utf8')));
    const saved = JSON.parse(fs.readFileSync(path.join(store.dir, 'config.json'), 'utf8')) as { rulesVersion: unknown; world: { worldgenVersion: unknown } };
    expect([saved.rulesVersion, saved.world.worldgenVersion]).toEqual([RULES_VERSION, WORLDGEN_VERSION]);
    expect([store.config.rulesVersion, store.config.world.worldgenVersion]).toEqual([RULES_VERSION, WORLDGEN_VERSION]);
  });
});

describe('a format-1 run through the exports (Line A2)', () => {
  it('exports for analysis: no wall times, no app version, no calls, its memory check in interview.csv', () => {
    const store = RunStore.open(dir);
    const out = path.join(root, 'analysis');
    exportForAnalysis([store], out);
    exportCsv(store, path.join(root, 'csv'));
    // RFC 4180, as the export writes it (a BOM first, CRLF, quoted fields that may hold commas and line breaks).
    const rows = (file: string): Record<string, string>[] => {
      const s = fs.readFileSync(path.join(out, file), 'utf8').slice(1);
      const all: string[][] = [];
      let row: string[] = [];
      let f = '';
      let q = false;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
        else if (c === '"') q = true;
        else if (c === ',') { row.push(f); f = ''; }
        else if (c === '\n') { row.push(f); all.push(row); row = []; f = ''; }
        else if (c !== '\r') f += c;
      }
      const [head, ...body] = all;
      return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    };
    const [run] = rows('runs.csv');
    expect(run).toMatchObject({ run_id: path.basename(FIXTURE), format_version: '1', app_version: '', app_commit: '', status: 'stopped' });
    expect(rows('calls.csv')).toEqual([]);
    expect(rows('decisions.csv').every((d) => d.wall_utc === '')).toBe(true);
    expect(rows('interview.csv').length).toBeGreaterThan(0);
    expect(rows('agents.csv').map((a) => a.agent_id)).toEqual(['agent-1', 'agent-2']);
  });
});
