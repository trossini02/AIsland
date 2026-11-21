import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { codebookMarkdown, CODEBOOK_FILE } from './codebook';
import { csvRow, EXPORT_CHUNK_CHARS, exportCsv, exportForAnalysis } from './export';
import { RunStore } from './store';
import { buildSummary } from './summary';
import { BEHAVIOUR, BEHAVIOUR_KEYS, RATE_KEYS } from '../shared/behaviour';
import { ANALYSIS_TABLES, PER_RUN_TABLES, rowsOf, runData } from './tables';
import { decision, notebook, testConfig } from './testEvents';

// Line A2: stable ids in every CSV, a tidy export of many runs in one folder, and a codebook for every column.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-analysis-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** A small RFC 4180 reader (the export's own rules: BOM first, CRLF, quotes doubled). */
function readCsv(file: string): Record<string, string>[] {
  const raw = fs.readFileSync(file, 'utf8');
  expect(raw.startsWith('\uFEFF'), file).toBe(true);
  const s = raw.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\r') { /* CRLF */ }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const headerOf = (file: string): string[] => fs.readFileSync(file, 'utf8').slice(1).split('\r\n')[0].split(',');

const START = (t: number, life: number): RunEvent => ({ t, type: 'life_started', life, notebookKept: {}, coins: {} });
const REACHED = (t: number, life: number): RunEvent => ({ t, type: 'goal', life, action: 'reached', reached: true });

/** A stopped run of three lives of 900 s with the fish goal: lives 1 and 3 reached it, life 3 cut short. */
function goalRun(name: string): RunStore {
  const cfg: RunConfig = { ...testConfig(), name, resetEveryHours: 0.25, goal: { id: 'fish', n: 2, place: null, text: null } };
  const s = RunStore.create(root, cfg);
  let t = 1_700_000_000_000;
  s.now = () => (t += 1000);
  for (const e of [decision(0, 'agent-1', { mood: { word: 'calm', pleasant: 1, strength: 2 }, thought: 'hi' }), REACHED(300, 1), START(900, 2), START(1800, 3), REACHED(2000, 3),
    decision(1810, 'agent-2', { life: 3 }), notebook(1820, 'agent-2', 'append', 'note')]) s.append(e);
  s.flush();
  s.updateMeta({ status: 'stopped', simSeconds: 2100, costUsd: 0 });
  return s;
}

describe('every CSV names the run and the agent by stable ids, and the model and provider (Line A2)', () => {
  it('the per-run CSVs start with run_id, the run time and the wall time, then agent_id, agent, model and provider', () => {
    const s = goalRun('Fish');
    const out = path.join(root, 'out');
    exportCsv(s, out);
    expect(headerOf(path.join(out, 'decisions.csv')).slice(0, 7)).toEqual(['run_id', 't_run_s', 'wall_utc', 'agent_id', 'agent', 'model', 'provider']);
    const [d] = readCsv(path.join(out, 'decisions.csv'));
    expect(d).toMatchObject({ run_id: s.meta.id, t_run_s: '0', agent_id: 'agent-1', agent: 'Red', model: 'x/y', provider: 'fake' });
    expect(d.wall_utc).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    for (const file of ['actions.csv', 'notebook.csv', 'moods.csv', 'behaviour.csv', 'tools.csv']) {
      const head = headerOf(path.join(out, file));
      for (const col of ['run_id', 'agent_id', 'agent', 'model', 'provider']) expect(head, `${file} ${col}`).toContain(col);
    }
  });
});

describe('the codebook (Line A2)', () => {
  it('every table\'s header is exactly its codebook columns, each with a type, a unit and a meaning', () => {
    const s = goalRun('Fish');
    const out = path.join(root, 'all');
    exportForAnalysis([s], out);
    for (const t of ANALYSIS_TABLES) {
      expect(headerOf(path.join(out, t.file)), t.file).toEqual(t.columns.map((c) => c.name));
      for (const c of t.columns) expect([c.type, c.unit, c.meaning].every((v) => v.length > 0), `${t.file} ${c.name}`).toBe(true);
    }
    const book = fs.readFileSync(path.join(out, CODEBOOK_FILE), 'utf8');
    expect(book).toBe(codebookMarkdown());
    for (const t of ANALYSIS_TABLES) for (const c of t.columns) expect(book).toContain(`| \`${c.name}\` |`);
    expect(PER_RUN_TABLES.every((f) => ANALYSIS_TABLES.some((t) => t.file === f))).toBe(true);
  });

  it('docs/data-codebook.md in the repo is the very codebook the export writes', () => {
    const doc = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'data-codebook.md'), 'utf8').replace(/\r\n/g, '\n');
    expect(doc).toBe(codebookMarkdown());
  });
});

describe('the export for analysis: many runs in one folder (Line A2)', () => {
  it('writes the long tables stacked across the runs, and its lives reproduce the report\'s goal rate', () => {
    const a = goalRun('Fish A');
    const b = goalRun('Fish B');
    const out = path.join(root, 'both');
    const { files } = exportForAnalysis([a, b], out);
    expect(files.map((f) => path.basename(f)).sort()).toEqual([...ANALYSIS_TABLES.map((t) => t.file), CODEBOOK_FILE].sort());
    const runs = readCsv(path.join(out, 'runs.csv'));
    expect(runs.map((r) => r.run_id).sort()).toEqual([a.meta.id, b.meta.id].sort());
    expect(runs[0]).toMatchObject({ status: 'stopped', island: 'full', reset_every_hours: '0.25', goal_key: expect.stringContaining('fish') });
    expect(readCsv(path.join(out, 'agents.csv')).map((r) => `${r.run_id}/${r.agent_id}`)).toHaveLength(4);
    // The report's "Reached in X of Y lives", from lives.csv alone: the lives counted, and of those the ones reached.
    const lives = readCsv(path.join(out, 'lives.csv'));
    for (const s of [a, b]) {
      const mine = lives.filter((l) => l.run_id === s.meta.id && l.counted === 'true');
      const goal = buildSummary(s.meta, s.config, s.readEvents()).goal!;
      expect([mine.filter((l) => l.reached === 'true').length, mine.length]).toEqual([goal.reached, goal.counted]);
    }
    expect(lives.find((l) => l.run_id === a.meta.id && l.life === '3')).toMatchObject({ reached: 'true', counted: 'false', cut: 'stopped' });
    // Every kept event, in the long form, with its run time and wall time.
    const events = readCsv(path.join(out, 'events.csv'));
    expect(events.filter((e) => e.run_id === a.meta.id).map((e) => e.type)).toEqual(['decision', 'goal', 'life_started', 'life_started', 'decision', 'notebook', 'goal']);
    expect(JSON.parse(events.find((e) => e.type === 'notebook')!.data)).toMatchObject({ agentId: 'agent-2', text: 'note' });
    expect(readCsv(path.join(out, 'moods.csv')).length).toBe(2);
  });
});

describe('behaviour.csv marks the rates from too little time alive (R-I6)', () => {
  it('short_exposure is true under an hour of the run alive, false from an hour on', () => {
    const made = (name: string, seconds: number): RunStore => {
      const s = RunStore.create(root, { ...testConfig(), name });
      for (let t = 0; t <= seconds; t += 60) s.append(decision(t, 'agent-1'));
      s.flush();
      s.updateMeta({ status: 'stopped', simSeconds: seconds, costUsd: 0 });
      return s;
    };
    const long = made('Two hours', 7200);
    const short = made('Half an hour', 1800);
    const out = path.join(root, 'short');
    exportForAnalysis([long, short], out);
    const rows = readCsv(path.join(out, 'behaviour.csv'));
    expect(rows.map((r) => [r.run_id === long.meta.id ? 'long' : 'short', r.agent_id, r.short_exposure])).toEqual([
      ['long', 'agent-1', 'false'], ['long', 'agent-2', 'false'], ['short', 'agent-1', 'true'], ['short', 'agent-2', 'true'],
    ]);
  });
});

describe('the codebook says what each rate per 10 hours adds up (R-I7)', () => {
  const meaning = (name: string): string => ANALYSIS_TABLES.find((t) => t.file === 'behaviour.csv')!.columns.find((c) => c.name === name)?.meaning ?? '';
  it('names every key each per_10h column adds up, and what is left out', () => {
    for (const [c, keys] of Object.entries(RATE_KEYS)) {
      if (c === 'other') continue;
      for (const k of keys) expect(meaning(`per_10h_${c}`), `${c}: ${k}`).toContain(`\`${k}\``);
    }
    expect(meaning('per_10h_crime')).toContain('not in it: `crimes_witnessed`, `reports_filed`, `arrests_made`, `wrongful_arrests`, `jail_hours`');
    expect(meaning('per_10h_positive')).toContain('one act can count twice');
    expect(meaning('per_10h_positive')).toContain('`gifts` counts each thing given');
  });

  it('writes no per_10h_other: its keys (decisions, deaths, trades, ...) are unlike things, so it measured mostly pace', () => {
    expect(ANALYSIS_TABLES.find((t) => t.file === 'behaviour.csv')!.columns.map((c) => c.name)).not.toContain('per_10h_other');
    expect(ANALYSIS_TABLES.find((t) => t.file === 'behaviour.csv')!.about).toContain('any count times 10 over `hours_alive`');
  });
});

// Research audit R-I12: five long runs failed with "Invalid string length" (each table was one string for all runs) and
// left half a folder. Now each table streams to its file in bounded chunks, into a hidden folder beside the one asked
// for, renamed to it only once every file is whole; a failure leaves nothing.
describe('the export for analysis streams, and is whole or not there at all (R-I12)', () => {
  /** A stopped run with `n` decisions of each agent, a long thought each. */
  function longRun(name: string, n: number): RunStore {
    const s = RunStore.create(root, { ...testConfig(), name });
    for (let i = 0; i < n; i++) for (const a of ['agent-1', 'agent-2'] as const) s.append(decision(i * 10, a, { thought: `thinking ${'about the island '.repeat(20)}${i}` }));
    s.flush();
    s.updateMeta({ status: 'stopped', simSeconds: n * 10, costUsd: 0 });
    return s;
  }
  const csvOf = (t: (typeof ANALYSIS_TABLES)[number], stores: RunStore[]): string =>
    '﻿' + csvRow(t.columns.map((c) => c.name)) + stores.map((s) => rowsOf(t, runData(s)).map(csvRow).join('')).join('');

  it('writes each table in chunks no bigger than EXPORT_CHUNK_CHARS (and one row), the same bytes as before', () => {
    const stores = [longRun('Long A', 3000), longRun('Long B', 3000)];
    const out = path.join(root, 'streamed');
    const spy = vi.spyOn(fs, 'writeSync');
    try {
      exportForAnalysis(stores, out);
      const sizes = spy.mock.calls.map((c) => String(c[1]).length);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(EXPORT_CHUNK_CHARS + 10_000);
      expect(sizes.length).toBeGreaterThan(ANALYSIS_TABLES.length * 2);     // the big tables took several writes
    } finally { spy.mockRestore(); }
    for (const t of ANALYSIS_TABLES) expect(fs.readFileSync(path.join(out, t.file), 'utf8'), t.file).toBe(csvOf(t, stores));
    expect(fs.readdirSync(root).filter((f) => f.includes('partial'))).toEqual([]);
  });

  it('leaves no folder, and nothing half-written beside it, when a run fails to read', () => {
    const good = longRun('Good', 10);
    const bad = Object.create(good, { readEvents: { value: () => { throw new Error('The disk went away.'); } } }) as RunStore;
    const out = path.join(root, 'failed');
    expect(() => exportForAnalysis([good, bad], out)).toThrow('The disk went away.');
    expect(fs.existsSync(out)).toBe(false);
    expect(fs.readdirSync(root)).toEqual([path.basename(good.dir)]);              // only the run itself: no half export
  });

  it('tries the folder rename again while Windows holds a new file for a moment (an antivirus scan)', () => {
    const out = path.join(root, 'held');
    const run = longRun('Held', 5);
    const spy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Object.assign(new Error('held'), { code: 'EPERM' }); });
    try {
      exportForAnalysis([run], out);
    } finally { spy.mockRestore(); }
    expect(fs.existsSync(path.join(out, 'runs.csv'))).toBe(true);
  });

  it('removes a temporary folder an export killed half-way left beside it, and only that', () => {
    const run = longRun('After a crash', 5);
    const stale = path.join(root, '.analysis-20261121-100000.partial-Ab12Cd');
    fs.mkdirSync(stale);
    fs.writeFileSync(path.join(stale, 'events.csv'), 'half');
    const keep = path.join(root, 'analysis-20261121-090000');
    fs.mkdirSync(keep);
    exportForAnalysis([run], path.join(root, 'analysis-20261121-110000'));
    expect(fs.existsSync(stale)).toBe(false);                                 // review M8
    expect(fs.existsSync(keep)).toBe(true);
  });

  it('never writes into a folder that is already there', () => {
    const out = path.join(root, 'taken');
    fs.mkdirSync(out);
    expect(() => exportForAnalysis([longRun('One', 5)], out)).toThrow();
    expect(fs.readdirSync(out)).toEqual([]);
  });
});

// Research audit R-I13: every behaviour key and the report's other figures have a written definition in the codebook.
describe('the codebook defines every count and figure (R-I13)', () => {
  it('has an "Operational definitions" section with a row for every behaviour key and the report figures', () => {
    const md = codebookMarkdown();
    const part = md.slice(md.indexOf('## Operational definitions'));
    expect(md).toContain('## Operational definitions');
    for (const k of BEHAVIOUR_KEYS) expect(part, k).toMatch(new RegExp(`\| \`${k}\` \| ${BEHAVIOUR[k].category} \| .+ \|`));
    for (const f of ['hours_alive', 'Conversation', 'Led somewhere', 'Between agents (pairs)', 'Social web density', 'Coin Gini', 'Run labels', 'Memory check marks']) {
      expect(part).toContain(`| ${f} |`);
    }
  });
});

// Research audit N1, N4, N11, R-I11: codebook gaps, copied run folders and the owner's interventions.
describe('runs.csv flags copies and the owner stepping in; the codebook fills its gaps (N1, N4, N11, R-I11)', () => {
  const col = (file: string, name: string) => ANALYSIS_TABLES.find((t) => t.file === file)!.columns.find((c) => c.name === name)!;

  it('counts the owner\'s messages and drops in runs.csv, so pooled runs can leave out the steered ones', () => {
    const s = RunStore.create(root, { ...testConfig(), name: 'Steered' });
    for (const e of [decision(0, 'agent-1'),
      { t: 10, type: 'owner_message', to: 'all', text: 'Hello', replyTo: null },
      { t: 20, type: 'owner_message', to: 'agent-1', text: 'Yes', replyTo: 'prayer#1' },
      { t: 30, type: 'drop', itemId: 'apple#9', kind: 'apple', pos: { x: 0, y: 0, h: 0 } }] as RunEvent[]) s.append(e);
    s.flush();
    s.updateMeta({ status: 'stopped', simSeconds: 60, costUsd: 0 });
    const out = path.join(root, 'steered');
    exportForAnalysis([s], out);
    expect(readCsv(path.join(out, 'runs.csv'))[0]).toMatchObject({ owner_messages: '2', owner_drops: '1' });
  });

  it('marks a run folder copied next to its run with copy_of, the first by id kept as the run', () => {
    const a = RunStore.create(root, { ...testConfig(), name: 'Original' });
    a.append(decision(0, 'agent-1'));
    a.flush();
    a.updateMeta({ status: 'stopped', simSeconds: 60, costUsd: 0 });
    const copyDir = `${a.dir}-copy`;
    fs.cpSync(a.dir, copyDir, { recursive: true });
    const out = path.join(root, 'copies');
    exportForAnalysis([RunStore.open(copyDir), a], out);
    const rows = readCsv(path.join(out, 'runs.csv'));
    expect(rows.map((r) => [r.run_id, r.copy_of])).toEqual([[path.basename(copyDir), a.meta.id], [a.meta.id, '']]);
  });

  it('says the mood scales, that moods are rounded into them, the activity categories, and what tools.csv uses counts', () => {
    expect(col('decisions.csv', 'pleasant')).toMatchObject({ unit: 'scale -5 to 5' });
    expect(col('decisions.csv', 'strength')).toMatchObject({ unit: 'scale 1 to 5' });
    expect(col('moods.csv', 'pleasant').meaning).toContain('rounded to a whole number and kept within the scale');
    expect(col('actions.csv', 'category').values).toBe('exploring, playing, building, writing, talking, resting, eating, working, fighting, idle');
    expect(col('tools.csv', 'uses').meaning).toContain('carried out or not');
    expect(col('decisions.csv', 'thought').meaning).toContain('600 characters');
    // N8: what hours_alive runs to, and what counts as alive.
    for (const f of ['agents.csv', 'behaviour.csv']) expect(col(f, 'hours_alive').meaning).toContain("to the run's last kept event; time asleep or in jail counts as alive");
  });
});
