import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunConfig } from '../shared/config';
import { exportForAnalysis } from './export';
import { RunStore } from './store';
import { decision, testConfig } from './testEvents';

// Research audit R-C3: docs/analysis-examples.md said it kept unlike runs apart and then pooled them. Its Python example
// is run here as written (only the folder changed) on an export of three runs and a copied run folder: two replicates of one setup with other
// island seeds, which must pool, and a run with another prompt, which must not. Skipped where Python with pandas and
// scipy isn't installed (set AISLAND_PYTHON to the interpreter to use). R isn't run.

const PYTHON = process.env.AISLAND_PYTHON ?? 'python';
// find_spec, not import: importing pandas and scipy takes many seconds on a busy computer.
const hasPandas = spawnSync(PYTHON, ['-c', 'import importlib.util as u, sys; sys.exit(0 if u.find_spec("pandas") and u.find_spec("scipy") else 1)'], { encoding: 'utf8' }).status === 0;

const DOC = path.join(__dirname, '..', '..', 'docs', 'analysis-examples.md');
/** The doc's first fenced block in `lang`. */
const block = (lang: string): string => {
  const m = new RegExp('```' + lang + '\\r?\\n([\\s\\S]*?)```').exec(fs.readFileSync(DOC, 'utf8'));
  if (!m) throw new Error(`no ${lang} block in analysis-examples.md`);
  return m[1];
};

/** A CSV file's records (RFC 4180), each field as written: quotes kept, and commas and line breaks inside quotes kept. */
function rawRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let i = 0;
  while (i < text.length) {
    let j = i;
    if (text[j] === '"') {
      for (j++; j < text.length; j++) if (text[j] === '"') { if (text[j + 1] === '"') j++; else { j++; break; } }
    } else while (j < text.length && text[j] !== ',' && text[j] !== '\r' && text[j] !== '\n') j++;
    record.push(text.slice(i, j));
    if (text[j] === ',') { i = j + 1; continue; }
    records.push(record);
    record = [];
    i = text.startsWith('\r\n', j) ? j + 2 : j + 1;
  }
  return records;
}

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-examples-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** A stopped run whose two agents decide every 30 s for `hours` of run time. */
function run(name: string, seed: number, prompt: string, hours: number): RunStore {
  const base = testConfig();
  const cfg: RunConfig = { ...base, name, world: { ...base.world, seed }, agents: base.agents.map((a) => ({ ...a, prompt })) };
  const s = RunStore.create(root, cfg);
  let t = 1_700_000_000_000;
  s.now = () => (t += 1000);
  for (let at = 0; at <= hours * 3600; at += 30) for (const a of cfg.agents) s.append(decision(at, a.id));
  s.flush();
  s.updateMeta({ status: 'stopped', simSeconds: hours * 3600, costUsd: 0 });
  return s;
}

describe('the analysis examples keep unlike runs apart (R-C3)', () => {
  it('the doc groups behaviour by setup_key and reads ids and fingerprints as text', () => {
    const py = block('python');
    expect(py).toContain('"setup_key"');
    expect(py).toMatch(/dtype=TEXT/);
    expect(py).toContain('copy_of');
    const r = block('r');
    expect(r).toContain('setup_key');
    expect(r).toMatch(/col_character|"c"/);
    expect(r).toContain('is.na(copy_of)');
    // Re-check R4: an export from before copy_of has no such column; both examples must still run on it.
    expect(py).toMatch(/if "copy_of" in runs/);
    expect(r).toMatch(/if \("copy_of" %in% names\(runs\)\)/);
  });

  it.skipIf(!hasPandas)('the Python example also runs on an export from before copy_of (no such column)', { timeout: 180_000 }, () => {
    const a = run('Same 1', 11, 'Be kind.', 1.5);
    const b = run('Same 2', 22, 'Be kind.', 0.5);
    const out = path.join(root, 'export-old');
    exportForAnalysis([a, b], out);
    // runs.csv as an older app wrote it: the same file, every field as written, without its copy_of column.
    const file = path.join(out, 'runs.csv');
    const records = rawRecords(fs.readFileSync(file, 'utf8'));
    const col = records[0].map((h) => h.replace(/^\uFEFF/, '')).indexOf('copy_of');
    expect(col).toBeGreaterThan(0);
    expect(records.length).toBe(3);
    fs.writeFileSync(file, records.map((r) => r.filter((_, i) => i !== col).join(',') + '\r\n').join(''));
    const code = block('python').replace(/^folder = .*$/m, `folder = ${JSON.stringify(out.replace(/\\/g, '/'))}`)
      + '\nprint("RESULT" + by_setup.reset_index().to_json(orient="records"))\n';
    const res = spawnSync(PYTHON, ['-'], { input: code, encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    const line = res.stdout.split(/\r?\n/).find((l) => l.startsWith('RESULT'));
    const rows = JSON.parse(line!.slice('RESULT'.length)) as { model: string; runs: number }[];
    expect(rows.map((x) => x.runs)).toEqual([2, 2]);   // each model: the two replicates, pooled
  });

  it.skipIf(!hasPandas)('the Python example, run as written, pools the replicates of one setup and keeps the other setup apart', { timeout: 180_000 }, () => {
    const a = run('Same 1', 11, 'Be kind.', 1.5);
    const b = run('Same 2', 22, 'Be kind.', 0.5);
    const c = run('Other', 11, 'Be bold.', 2);
    // Review I2: a run folder copied by hand is the same run twice (runs.csv copy_of), never a third replicate.
    fs.cpSync(a.dir, `${a.dir}-copy`, { recursive: true });
    const copy = RunStore.open(`${a.dir}-copy`);
    const out = path.join(root, 'export');
    exportForAnalysis([a, b, c, copy], out);
    const code = block('python').replace(/^folder = .*$/m, `folder = ${JSON.stringify(out.replace(/\\/g, '/'))}`)
      + '\nprint("RESULT" + by_setup.reset_index().to_json(orient="records"))\n';
    const res = spawnSync(PYTHON, ['-'], { input: code, encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    const line = res.stdout.split(/\r?\n/).find((l) => l.startsWith('RESULT'));
    const rows = JSON.parse(line!.slice('RESULT'.length)) as { setup_key: string; model: string; runs: number; hours_alive: number }[];
    // Each of the two models: one row for the two replicates (its agent lived 1.5 h + 0.5 h), one for the other run (2 h).
    expect(rows).toHaveLength(4);
    for (const model of ['x/y', 'p/q']) {
      const mine = rows.filter((x) => x.model === model).sort((p, q) => q.runs - p.runs);
      expect(mine.map((x) => x.runs)).toEqual([2, 1]);
      expect(mine[0].hours_alive).toBeCloseTo(2, 1);
      expect(mine[1].hours_alive).toBeCloseTo(2, 1);
      expect(mine[0].setup_key).not.toBe(mine[1].setup_key);
    }
  });
});
