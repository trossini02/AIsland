/**
 * Packs one saved run for the web viewer: it opens the run with the app's own code (RunManager, as the desktop app's IPC
 * does), works out every answer the viewer asks for, and writes them as JSON under viewer/public/demo/. Local paths, e-mail
 * addresses and anything that looks like an API key are scrubbed, and the pack is refused if any is still there. The same
 * run, scrubbed the same way, becomes the desktop app's example run in resources/example-run/ (example.ts).
 *
 *   npm run viewer:pack -- <path-to-run-folder>
 *
 * Only the run's own files are read (meta, config, events, frames, snapshots), from a copy in a temporary folder; the call
 * log, provenance and tool lists are never shipped.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunManager } from '../../src/main/runs';
import { RunStore } from '../../src/run/store';
import { inspectDecision, type DecisionView } from '../../src/run/inspect';
import { DEFAULT_SETTINGS } from '../../src/shared/ipc';
import type { ReplayData } from '../../src/shared/report';
import { replayWindow } from '../../src/renderer/src/world/replay';
import { replayKey, type DemoManifest, type InspectFile, type PackedReplay } from '../src/demoFormat';
import { scrubText, findLeaks } from './scrub';
import { prepareExample, sizeWarnings, type PreparedExample } from './example';
import { execFileSync } from 'node:child_process';
import { EXAMPLE_RUN_ID } from '../../src/shared/example';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, '../public/demo');
/** The desktop app's example run (U-C2): the same run, as a run folder the app opens read-only. */
const EXAMPLE_OUT = path.resolve(here, '../../resources', EXAMPLE_RUN_ID);
/** The repository's secret and personal-data scan (it knows words a scrub doesn't), run on both packs before they go in. */
const CHECK_PUBLIC = path.resolve(here, '../../scripts/check-public.mjs');
/** The files of a run folder the viewer may use; nothing else is copied. */
const RUN_FILES = ['meta.json', 'config.json', 'events.jsonl', 'frames.jsonl'];

function main(): void {
  const src = process.argv[2];
  if (!src || !fs.existsSync(path.join(src, 'meta.json'))) {
    console.error('Usage: npm run viewer:pack -- <path-to-run-folder>   (the folder that holds meta.json and events.jsonl)');
    process.exit(1);
  }
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-viewer-pack-'));
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-viewer-stage-'));
  let example: PreparedExample | null = null;
  try {
    // The copy is named by the run's own id, as the app's runs folder names it, even when the folder was renamed.
    const id = runIdOf(src);
    copyRun(src, path.join(tmpRoot, id));
    pack(tmpRoot, id, stage);
    // The desktop app's example run is the same run (U-C2): one command swaps both. Both are written and checked first
    // (scrubbed, no leak, opened by the app, the public check, sizes), and only then do both replace what was there
    // (review M14), so the web demo and the app's example never show different runs.
    example = prepareExample(src);
    for (const dir of [stage, example.dir]) {
      for (const w of sizeWarnings(dir)) console.warn(`Warning: ${w}`);
      execFileSync(process.execPath, [CHECK_PUBLIC, dir], { stdio: 'inherit' });   // exits 1 on a hit, which stops the pack
    }
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.cpSync(stage, OUT, { recursive: true });
    example.commit(EXAMPLE_OUT);
    console.log(`Example run for the desktop app: ${example.files} files, ${(example.bytes / 1e6).toFixed(1)} MB in ${path.relative(process.cwd(), EXAMPLE_OUT)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(stage, { recursive: true, force: true });
    example?.dispose();
  }
}

function copyRun(src: string, dest: string): void {
  fs.mkdirSync(path.join(dest, 'snapshots'), { recursive: true });
  for (const f of RUN_FILES) if (fs.existsSync(path.join(src, f))) fs.copyFileSync(path.join(src, f), path.join(dest, f));
  const snaps = path.join(src, 'snapshots');
  if (fs.existsSync(snaps)) {
    for (const f of fs.readdirSync(snaps)) if (/^\d+\.json$/.test(f)) fs.copyFileSync(path.join(snaps, f), path.join(dest, 'snapshots', f));
  }
}

/** Packs the run `id` under `root` into `out` (an empty folder): the viewer's files, checked as they are written. */
function pack(root: string, id: string, out: string): void {
  const m = new RunManager({ root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {} });
  const overview = m.overview();
  if (!overview.runs.some((r) => r.id === id)) throw new Error(`The run can't be opened: ${overview.unreadable.map((u) => u.reason).join(' ')}`);
  const report = m.report(id);
  if (report.status !== 'stopped' && report.status !== 'finished') throw new Error('Pack a run that has ended (stopped or finished).');
  // A packed run stands alone: no link to the run it was made from, which the viewer doesn't have.
  const meta = { ...overview.runs.find((r) => r.id === id)!, parent: null };
  const sync = m.sync(id);

  fs.mkdirSync(path.join(out, 'snapshots'), { recursive: true });
  fs.mkdirSync(path.join(out, 'replays'), { recursive: true });
  fs.mkdirSync(path.join(out, 'inspect'), { recursive: true });
  const written: string[] = [];
  const write = (rel: string, value: unknown): void => {
    const text = scrubText(JSON.stringify(value));
    const leaks = findLeaks(text);
    if (leaks.length > 0) throw new Error(`Refused: ${rel} still holds ${leaks.join(', ')}`);
    fs.writeFileSync(path.join(out, rel), text);
    written.push(rel);
  };

  // The snapshots the replays start from, each written once.
  const snapshots = new Set<number>();
  const packReplay = (data: ReplayData): PackedReplay => {
    const baseT = data.base.t;
    if (!snapshots.has(baseT)) { snapshots.add(baseT); write(`snapshots/${baseT}.json`, data.base); }
    const { base: _base, ...rest } = data;
    return { ...rest, baseT };
  };

  const replays: Record<string, string> = {};
  for (const h of report.highlights) {
    const { t0, t1 } = replayWindow(h.t, report.simSeconds);
    const key = replayKey(t0, t1);
    if (replays[key]) continue;
    try {
      const file = `replays/${key}.json`;
      write(file, packReplay(m.replay(id, t0, t1)));
      replays[key] = file;
    } catch (e) {
      console.warn(`No replay for "${h.title}" at ${h.t}s: ${(e as Error).message}`);
    }
  }

  // The whole run, for the viewer's island page: from the earliest save point to the end.
  const store = RunStore.open(path.join(root, id));
  const firstSnap = store.snapshotBefore(0) ? 0 : earliestSnapshotT(path.join(root, id));
  let full: DemoManifest['full'] = null;
  if (firstSnap !== null) {
    write('replays/full.json', packReplay(m.replay(id, firstSnap, report.simSeconds)));
    full = { file: 'replays/full.json', t0: firstSnap, t1: report.simSeconds };
  }

  // The decision inspector: every decision of each agent, the system prompts written once per agent.
  const events = store.readEvents(['decision', 'prompt', 'resumed']);
  const inspect: Record<string, string> = {};
  for (const agent of store.config.agents) {
    const times = [...new Set(events.filter((e) => e.type === 'decision' && e.agentId === agent.id).map((e) => e.t))].sort((a, b) => a - b);
    const prompts: string[] = [];
    const views: InspectFile['views'] = [];
    for (const t of times) {
      const v: DecisionView | null = inspectDecision(events, store.config, agent.id, t);
      if (!v || views.at(-1)?.t === v.t) continue;
      let p = prompts.indexOf(v.systemPrompt);
      if (p < 0) p = prompts.push(v.systemPrompt) - 1;
      const { systemPrompt: _s, ...rest } = v;
      views.push({ ...rest, systemPrompt: p });
    }
    const file = `inspect/${agent.id}.json`;
    write(file, { prompts, views } satisfies InspectFile);
    inspect[agent.id] = file;
  }

  write('report.json', report);
  write('sync.json', { ...sync, meta: { ...sync.meta, parent: null }, config: { ...sync.config, parent: null } });
  const manifest: DemoManifest = { version: 1, runId: id, meta, report: 'report.json', sync: 'sync.json', replays, full, inspect };
  write('manifest.json', manifest);

  const bytes = written.reduce((n, f) => n + fs.statSync(path.join(out, f)).size, 0);
  console.log(`Packed "${meta.name}" (${id}): ${written.length} files, ${(bytes / 1e6).toFixed(1)} MB, checked, for ${path.relative(process.cwd(), OUT)}`);
  console.log(`  ${report.highlights.length} highlights, ${Object.keys(replays).length} replays, full replay: ${full ? 'yes' : 'no (no save point at the start)'}`);
}

function earliestSnapshotT(dir: string): number | null {
  const times = fs.readdirSync(path.join(dir, 'snapshots')).filter((f) => /^\d+\.json$/.test(f)).map((f) => Number(f.slice(0, -5))).sort((a, b) => a - b);
  return times[0] ?? null;
}

/** The run's id from its meta.json; the folder's name when the meta has none. */
function runIdOf(dir: string): string {
  try {
    const id = (JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8').replace(/^﻿/, '')) as { id?: unknown }).id;
    if (typeof id === 'string' && /^[^\\/:*?"<>|\u0000-\u001f]+$/.test(id) && id !== '.' && id !== '..') return id;
  } catch { /* an unreadable meta: the open below says why */ }
  return path.basename(path.resolve(dir));
}

main();
