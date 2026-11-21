import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../../src/agents/providers/fake';
import { RunManager } from '../../src/main/runs';
import { runFor, type Driver } from '../../src/run/controller';
import { SMARTER_OFF, classicWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../../src/shared/config';
import { EXAMPLE_GONE, EXAMPLE_LOCKED, EXAMPLE_RUN_ID } from '../../src/shared/example';
import { DEFAULT_SETTINGS } from '../../src/shared/ipc';
import { firstRunGone, pairsOf } from '../../src/renderer/src/experiments';
import { EXAMPLE_FILES, REFUSE_BYTES, WARN_BYTES, contentIdOf, prepareExample, sizeWarnings, writeExample } from './example';

/**
 * The example run (launch UX pass, U-C2): written from a recorded run by viewer:pack, opened by the app read-only, listed
 * apart from the owner's runs, never counted in "every ended run", and never written to.
 */
let tmp: string;
let root: string;
let exampleDir: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-example-test-'));
  root = path.join(tmp, 'runs');
  exampleDir = path.join(tmp, 'resources', EXAMPLE_RUN_ID);
  fs.mkdirSync(root, { recursive: true });
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const cfg = (name: string): RunConfig => ({
  ...defaultRunConfig({ ...classicWorld(1), smarter: { ...SMARTER_OFF } }), name,
  agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')], spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
});
const manager = (dir: string | undefined = exampleDir) => new RunManager({
  root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
  driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true, exampleDir: dir,
  exportsDir: path.join(tmp, 'exports'),
});

/** A short real run in its own folder (outside the runs folder), as the owner's runs folder would hold it. */
async function recorded(name: string, into: string): Promise<string> {
  const m = new RunManager({
    root: into, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
    driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true,
  });
  const id = m.start(cfg(name)).runId!;
  await runFor(m.activeController()!, 40);
  m.stop(id);
  await m.stopAll();
  return path.join(into, id);
}

/** runs.csv of an export for analysis, as rows of named fields (the export's rules: BOM first, CRLF, quotes doubled). */
function runsCsv(folder: string): Record<string, string>[] {
  const s = fs.readFileSync(path.join(folder, 'runs.csv'), 'utf8').slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

/** Every file of a folder with a hash of its bytes, to show nothing was written. */
function fingerprint(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

describe('the example run', { timeout: 60_000 }, () => {
  it('is written from a recorded run with its own id, only the run files and its snapshots', async () => {
    const src = await recorded('Recorded island', path.join(tmp, 'elsewhere'));
    writeExample(src, exampleDir);
    const names = fs.readdirSync(exampleDir).sort();
    expect(names).toEqual([...EXAMPLE_FILES, 'snapshots'].filter((f) => names.includes(f)).sort());
    expect(names).not.toContain('calls.jsonl');
    expect(names).not.toContain('provenance.json');
    expect(names).not.toContain('summary.json');
    const meta = JSON.parse(fs.readFileSync(path.join(exampleDir, 'meta.json'), 'utf8')) as { id: string; name: string; parent: unknown };
    expect(meta).toMatchObject({ id: EXAMPLE_RUN_ID, name: 'Recorded island', parent: null });
    expect(fs.readdirSync(path.join(exampleDir, 'snapshots')).length).toBeGreaterThan(0);
  });

  it('is listed apart from the owner runs, and opens its report, island, replay and inspector without writing a byte', async () => {
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const before = fingerprint(exampleDir);
    const m = manager();
    const overview = m.overview();
    expect(overview.runs).toEqual([]);
    expect(overview.unreadable).toEqual([]);
    expect(overview.example).toMatchObject({ id: EXAMPLE_RUN_ID, status: 'stopped' });
    expect(m.list()).toEqual([]);
    const report = m.report(EXAMPLE_RUN_ID);
    expect(report.agents).toHaveLength(2);
    expect(m.sync(EXAMPLE_RUN_ID).config.agents).toHaveLength(2);
    expect(m.replay(EXAMPLE_RUN_ID, 0, 20).frames.length).toBeGreaterThan(0);
    expect(m.inspect(EXAMPLE_RUN_ID, 'agent-1', 30)).not.toBeNull();
    // Its blind ranking is for this session only.
    expect(m.ranking(EXAMPLE_RUN_ID)).toEqual({ order: null, revealed: false });
    m.revealAnswers(EXAMPLE_RUN_ID);
    expect(m.ranking(EXAMPLE_RUN_ID)).toEqual({ order: null, revealed: true });
    expect(manager().ranking(EXAMPLE_RUN_ID)).toEqual({ order: null, revealed: false });
    // Its exports go beside the runs folder.
    expect(m.exportRun(EXAMPLE_RUN_ID, 'csv').folder).toBe(path.join(tmp, 'exports', EXAMPLE_RUN_ID));
    expect(m.exportForAnalysis([EXAMPLE_RUN_ID]).runs).toBe(1);
    expect(m.setupFrom(EXAMPLE_RUN_ID).parent).toEqual({ runId: EXAMPLE_RUN_ID, changed: false, contentId: overview.example?.contentId });
    expect(m.message(EXAMPLE_RUN_ID, 'all', 'hello').ok).toBe(false);
    expect(m.stop(EXAMPLE_RUN_ID)).toEqual({ interviewing: false });
    expect(() => m.resume(EXAMPLE_RUN_ID)).toThrow();
    expect(fingerprint(exampleDir)).toEqual(before);
  });

  it('has a content id from its events: the same run packed again has the same one, another run another (review M6)', async () => {
    const a = await recorded('Recorded island', path.join(tmp, 'elsewhere'));
    writeExample(a, exampleDir);
    const id = (JSON.parse(fs.readFileSync(path.join(exampleDir, 'meta.json'), 'utf8')) as { contentId: string }).contentId;
    expect(id).toMatch(/^example-run-[0-9a-f]{12}$/);
    expect(id).toBe(contentIdOf(fs.readFileSync(path.join(exampleDir, 'events.jsonl'), 'utf8')));   // the events as shipped
    expect(manager().overview().example?.contentId).toBe(id);
    writeExample(a, exampleDir);
    expect(manager().overview().example?.contentId).toBe(id);
    writeExample(await recorded('Another island', path.join(tmp, 'elsewhere-2')), exampleDir);
    expect(manager().overview().example?.contentId).toMatch(/^example-run-[0-9a-f]{12}$/);
    expect(manager().overview().example?.contentId).not.toBe(id);
  });

  it('pairs a run made from it with "Run again" with it alone, never with an example packed later (review M6)', async () => {
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const m = manager();
    const idA = m.overview().example!.contentId!;
    const setup = m.setupFrom(EXAMPLE_RUN_ID);
    expect(setup.parent).toEqual({ runId: EXAMPLE_RUN_ID, changed: false, contentId: idA });
    const child = m.start(setup).runId!;
    await runFor(m.activeController()!, 20);
    m.stop(child);
    await m.stopAll();
    expect(m.sync(child).config.parent).toEqual({ runId: EXAMPLE_RUN_ID, changed: false, contentId: idA });
    const listed = (mm: RunManager) => { const o = mm.overview(); return [...o.runs, o.example!]; };
    // Under the example it was made from: one pair, seen from either run, and runs.csv joins the two.
    expect(pairsOf(listed(m), child).map((p) => [p.first.contentId, p.second.id, p.changed])).toEqual([[idA, child, false]]);
    expect(pairsOf(listed(m), EXAMPLE_RUN_ID).map((p) => p.second.id)).toEqual([child]);
    const before = runsCsv(m.exportForAnalysis([EXAMPLE_RUN_ID, child]).folder);
    expect(before.map((r) => [r.run_id, r.parent_run_id])).toEqual([[idA, ''], [child, idA]]);

    // A later app ships another example run, in the same folder with the same id.
    writeExample(await recorded('Another island', path.join(tmp, 'elsewhere-2')), exampleDir);
    const later = manager();
    const idB = later.overview().example!.contentId!;
    expect(idB).not.toBe(idA);
    expect(pairsOf(listed(later), child)).toEqual([]);
    expect(pairsOf(listed(later), EXAMPLE_RUN_ID)).toEqual([]);
    expect(firstRunGone(EXAMPLE_RUN_ID, later.unreadable())).toBe(EXAMPLE_GONE);
    const after = runsCsv(later.exportForAnalysis([EXAMPLE_RUN_ID, child]).folder);
    expect(after.map((r) => [r.run_id, r.parent_run_id])).toEqual([[idB, ''], [child, idA]]);   // no join
    // A setup made from the first example and kept in New run across the update is not "unchanged" from the new one.
    const kept = later.start(setup).runId!;
    expect(later.sync(kept).config.parent).toEqual({ runId: EXAMPLE_RUN_ID, changed: true, contentId: idA });
    later.stop(kept);
    await later.stopAll();
  });

  it('packed before content ids, still pairs with a run made from it, as before (review M6)', async () => {
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const metaFile = path.join(exampleDir, 'meta.json');
    const { contentId: _id, ...old } = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(metaFile, JSON.stringify(old, null, 2));
    const m = manager();
    expect(m.overview().example?.contentId).toBeUndefined();
    const setup = m.setupFrom(EXAMPLE_RUN_ID);
    expect(setup.parent).toStrictEqual({ runId: EXAMPLE_RUN_ID, changed: false });
    const child = m.start(setup).runId!;
    m.stop(child);
    await m.stopAll();
    expect(m.sync(child).config.parent).toStrictEqual({ runId: EXAMPLE_RUN_ID, changed: false });
    const o = m.overview();
    expect(pairsOf([...o.runs, o.example!], child).map((p) => [p.first.id, p.second.id])).toEqual([[EXAMPLE_RUN_ID, child]]);
    expect(runsCsv(m.exportForAnalysis([EXAMPLE_RUN_ID, child]).folder).map((r) => [r.run_id, r.parent_run_id]))
      .toEqual([[EXAMPLE_RUN_ID, ''], [child, EXAMPLE_RUN_ID]]);
    // Once an example with a content id ships, the old run is no longer paired with it.
    writeExample(await recorded('Another island', path.join(tmp, 'elsewhere-2')), exampleDir);
    const later = manager().overview();
    expect(pairsOf([...later.runs, later.example!], child)).toEqual([]);
  });

  it('can be compared with one of the owner runs', async () => {
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const own = path.basename(await recorded('My island', root));
    const before = fingerprint(exampleDir);
    expect(manager().compare(EXAMPLE_RUN_ID, own)).toBeDefined();
    expect(fingerprint(exampleDir)).toEqual(before);
  });

  it('is never renamed, deleted, given a limit or ticked', async () => {
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const m = new RunManager({
      root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {}, exampleDir, trashItem: async () => {},
    });
    expect(() => m.renameRun(EXAMPLE_RUN_ID, 'Mine now')).toThrow(EXAMPLE_LOCKED);
    await expect(m.deleteRun(EXAMPLE_RUN_ID)).rejects.toThrow(EXAMPLE_LOCKED);
    expect(() => m.setLimit(EXAMPLE_RUN_ID, 1)).toThrow(EXAMPLE_LOCKED);
    expect(() => m.markGoal(EXAMPLE_RUN_ID, 1, true)).toThrow(EXAMPLE_LOCKED);
    expect(m.overview().example?.name).toBe('Recorded island');
  });

  it('is left out of "every ended run" unless it is named', async () => {
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const m = manager();
    expect(() => m.exportForAnalysis(null)).toThrow('There are no ended runs to export yet.');
    await recorded('My island', root);
    expect(m.exportForAnalysis(null).runs).toBe(1);
  });

  it('is simply not there when it is missing, damaged or in a folder of another name', async () => {
    expect(manager().overview().example).toBeNull();
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const other = path.join(tmp, 'other-name');
    fs.cpSync(exampleDir, other, { recursive: true });
    expect(manager(other).overview().example).toBeNull();
    expect(() => manager(other).report(EXAMPLE_RUN_ID)).toThrow();
    fs.writeFileSync(path.join(exampleDir, 'config.json'), '{ broken');
    const damaged = manager().overview();
    expect(damaged.example).toBeNull();
    expect(damaged.unreadable).toEqual([]);
  });

  it('is never recovered in place: a damaged meta, or one not its own, means no example and no write (review M1)', async () => {
    writeExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')), exampleDir);
    const metaFile = path.join(exampleDir, 'meta.json');
    const good = fs.readFileSync(metaFile, 'utf8');
    for (const bad of ['{ "id": "example-run", "name": ', JSON.stringify({ ...JSON.parse(good), id: 'someone-else' })]) {
      fs.writeFileSync(metaFile, bad);
      const before = fingerprint(exampleDir);
      const m = manager();
      expect(m.overview().example).toBeNull();
      expect(() => m.report(EXAMPLE_RUN_ID)).toThrow();
      expect(fingerprint(exampleDir)).toEqual(before);
      expect(fs.existsSync(`${metaFile}.bak`)).toBe(false);
    }
  });

  it('is prepared and checked apart, and only put in place on commit (review M14)', async () => {
    const prepared = prepareExample(await recorded('Recorded island', path.join(tmp, 'elsewhere')));
    try {
      expect(fs.existsSync(exampleDir)).toBe(false);
      expect(fs.existsSync(path.join(prepared.dir, 'meta.json'))).toBe(true);
      prepared.commit(exampleDir);
      expect(manager().overview().example?.name).toBe('Recorded island');
    } finally {
      prepared.dispose();
    }
    expect(fs.existsSync(prepared.dir)).toBe(false);
  });

  it('warns about a file GitHub would warn about, and refuses one it would refuse', () => {
    const dir = path.join(tmp, 'sizes');
    fs.mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.json'), '{}');
    expect(sizeWarnings(dir)).toEqual([]);
    fs.writeFileSync(path.join(dir, 'events.jsonl'), '');
    fs.truncateSync(path.join(dir, 'events.jsonl'), WARN_BYTES + 1);
    expect(sizeWarnings(dir)).toEqual([expect.stringMatching(/^events\.jsonl is 40\.0 MB/)]);
    fs.truncateSync(path.join(dir, 'events.jsonl'), REFUSE_BYTES + 1);
    expect(() => sizeWarnings(dir)).toThrow(/Refused: events\.jsonl is 95\.0 MB/);
  });

  it('refuses a run that has not ended', async () => {
    const src = await recorded('Still going', path.join(tmp, 'elsewhere'));
    const meta = path.join(src, 'meta.json');
    fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), status: 'paused', pauseReason: 'user' }));
    expect(() => writeExample(src, exampleDir)).toThrow(/ended/);
    expect(fs.existsSync(exampleDir)).toBe(false);
  });
});
