import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld } from '../shared/config';
import { RENAME_WAITS_MS, writeFileAtomic } from './atomic';
import { exportCsv, exportJson } from './export';
import { RunStore } from './store';

/** Line A1: every whole-file write in a run folder is all or nothing (a temp file, then a rename). */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-atomic-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

const cfg = () => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')] });

/** The files renamed into place while `fn` runs, by name. */
function renamedInto(fn: () => void): string[] {
  const spy = vi.spyOn(fs, 'renameSync');
  fn();
  const names = spy.mock.calls.filter(([from]) => String(from).endsWith('.tmp')).map(([, to]) => path.basename(String(to)));
  spy.mockRestore();
  return names;
}

describe('writeFileAtomic', () => {
  it('writes the whole file', () => {
    const file = path.join(root, 'a.json');
    writeFileAtomic(file, '{"a":1}');
    expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}');
    expect(fs.readdirSync(root)).toEqual(['a.json']);
  });

  it('leaves the old file whole when the write fails', () => {
    const file = path.join(root, 'a.json');
    fs.writeFileSync(file, 'old');
    const real = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((f, ...rest) => {
      if (String(f).endsWith('.tmp')) { real(f, 'half'); throw new Error('disk full'); }
      return real(f, ...(rest as [string]));
    });
    expect(() => writeFileAtomic(file, 'new')).toThrow('disk full');
    expect(fs.readFileSync(file, 'utf8')).toBe('old');
    expect(fs.readdirSync(root)).toEqual(['a.json']);
  });

  it('writes over a file already there', () => {
    const file = path.join(root, 'a.json');
    fs.writeFileSync(file, 'old');
    writeFileAtomic(file, 'new');
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    expect(fs.readdirSync(root)).toEqual(['a.json']);
  });

  const refused = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

  it('tries a rename Windows refuses for a moment again (antivirus, the indexer, OneDrive), after a short wait', () => {
    const file = path.join(root, 'a.json');
    fs.writeFileSync(file, 'old');
    const real = fs.renameSync;
    let n = 0;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (n++ < 2) throw refused(n === 1 ? 'EPERM' : 'EBUSY');
      real(from, to);
    });
    const waits: number[] = [];
    writeFileAtomic(file, 'new', { wait: (ms) => waits.push(ms) });
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    expect(fs.readdirSync(root)).toEqual(['a.json']);
    expect(waits).toEqual(RENAME_WAITS_MS.slice(0, 2));
  });

  it('gives up after about a second in all, keeps the old file and removes its temp file', () => {
    const file = path.join(root, 'a.json');
    fs.writeFileSync(file, 'old');
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw refused('EACCES'); });
    const waits: number[] = [];
    expect(() => writeFileAtomic(file, 'new', { wait: (ms) => waits.push(ms) })).toThrow(/EACCES/);
    expect(rename).toHaveBeenCalledTimes(RENAME_WAITS_MS.length + 1);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1000);
    expect(fs.readFileSync(file, 'utf8')).toBe('old');
    expect(fs.readdirSync(root)).toEqual(['a.json']);
  });

  it('does not try again a rename that can never work', () => {
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw refused('EXDEV'); });
    const waits: number[] = [];
    expect(() => writeFileAtomic(path.join(root, 'a.json'), 'new', { wait: (ms) => waits.push(ms) })).toThrow(/EXDEV/);
    expect([rename.mock.calls.length, waits]).toEqual([1, []]);
  });

  it("throws the write's own error even when its temp file can't be removed", () => {
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw refused('EXDEV'); });
    vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw new Error('rm failed'); });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => writeFileAtomic(path.join(root, 'a.json'), 'new')).toThrow(/EXDEV/);
    quiet.mockRestore();
  });
});

describe('a run folder', () => {
  it('saves its setup with a rename', () => {
    expect(renamedInto(() => RunStore.create(root, cfg()))).toContain('config.json');
  });

  it('saves its exports with a rename', () => {
    const s = RunStore.create(root, cfg());
    s.append({ t: 0, type: 'run_started', config: s.config });
    s.flush();
    const out = path.join(s.dir, 'export');
    expect(renamedInto(() => exportJson(s, out))).toEqual(['run.json']);
    expect(renamedInto(() => exportCsv(s, out)).every((n) => n.endsWith('.csv'))).toBe(true);
  });
});
