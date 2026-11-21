/**
 * The desktop app's example run (launch UX pass, U-C2): the same recorded run as the web viewer's, as a run folder the app
 * opens read-only (resources/example-run/, installed beside the app by electron-builder's extraResources). `viewer:pack`
 * writes it together with the viewer's files, so one command swaps both.
 *
 * Only the run's own files go in (meta, config, events, frames, snapshots): never the call log, provenance, tool lists or
 * summary. Each is scrubbed as the viewer's files are, and refused if anything private is still there. The folder is
 * opened with the app's own code before it replaces the old one, so a run the app can't show is never shipped.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RunManager } from '../../src/main/runs';
import { EXAMPLE_RUN_ID } from '../../src/shared/example';
import { DEFAULT_SETTINGS } from '../../src/shared/ipc';
import { findLeaks, scrubText } from './scrub';

/** The run files the example carries; nothing else is copied. */
export const EXAMPLE_FILES = ['meta.json', 'config.json', 'events.jsonl', 'frames.jsonl'] as const;

const readJson = (file: string): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) as Record<string, unknown>;

/** Scrubs a file's text and refuses it if anything private is left; `rel` names it in the refusal. */
function clean(rel: string, text: string): string {
  const out = scrubText(text);
  const leaks = findLeaks(out);
  if (leaks.length > 0) throw new Error(`Refused: the example run's ${rel} still holds ${leaks.join(', ')}`);
  return out;
}

/**
 * The example run's content id (review M6): EXAMPLE_RUN_ID, a dash and the first 12 hex digits of the SHA-256 of its
 * events.jsonl as shipped (scrubbed). The same run packed again gets the same id; another run, another id.
 */
export const contentIdOf = (events: string): string =>
  `${EXAMPLE_RUN_ID}-${crypto.createHash('sha256').update(events, 'utf8').digest('hex').slice(0, 12)}`;

/** The example run written and checked in a temporary folder (`dir`), not yet in place: `commit` puts it there. */
export interface PreparedExample {
  dir: string; files: number; bytes: number;
  /** Replaces `out` (a folder named EXAMPLE_RUN_ID) with it. */
  commit(out: string): void;
  /** Removes the temporary folders. */
  dispose(): void;
}

/**
 * Writes the run folder `src` (an ended run) as the example run in a temporary folder and checks it there: scrubbed, no
 * leak, and opened by the app as its example (review M14: `viewer:pack` checks both the viewer's files and this before it
 * replaces either). Its id becomes EXAMPLE_RUN_ID, its meta gets its content id (review M6, `contentIdOf`), and it stands
 * alone (no link to the run it was made from).
 */
export function prepareExample(src: string): PreparedExample {
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-example-'));
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-example-runs-'));
  const dispose = (): void => {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  };
  try {
    const staged = path.join(stagingRoot, EXAMPLE_RUN_ID);
    fs.mkdirSync(path.join(staged, 'snapshots'), { recursive: true });
    let files = 0;
    let bytes = 0;
    const put = (rel: string, text: string): void => {
      const body = clean(rel, text);
      fs.writeFileSync(path.join(staged, rel), body, 'utf8');
      files++;
      bytes += Buffer.byteLength(body);
    };
    // The events as they will ship, scrubbed, name this example (review M6); a run with no log has the empty one's id.
    const eventsFile = path.join(src, 'events.jsonl');
    const contentId = contentIdOf(fs.existsSync(eventsFile) ? scrubText(fs.readFileSync(eventsFile, 'utf8')) : '');
    for (const f of EXAMPLE_FILES) {
      const file = path.join(src, f);
      if (!fs.existsSync(file)) {
        if (f === 'meta.json' || f === 'config.json') throw new Error(`The run has no ${f}.`);
        continue;
      }
      if (f === 'meta.json') put(f, JSON.stringify({ ...readJson(file), id: EXAMPLE_RUN_ID, parent: null, contentId }, null, 2));
      else if (f === 'config.json') put(f, JSON.stringify({ ...readJson(file), parent: null }, null, 2));
      else put(f, fs.readFileSync(file, 'utf8'));
    }
    const snaps = path.join(src, 'snapshots');
    if (fs.existsSync(snaps)) {
      for (const f of fs.readdirSync(snaps).sort()) if (/^\d+\.json$/.test(f)) put(`snapshots/${f}`, fs.readFileSync(path.join(snaps, f), 'utf8'));
    }

    // The app must open it as its example: listed, ended, with a report and an island to draw.
    const m = new RunManager({ root: emptyRoot, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {}, exampleDir: staged });
    const meta = m.overview().example;
    if (!meta) throw new Error("The app can't open the run as its example.");
    if (meta.status !== 'stopped' && meta.status !== 'finished') throw new Error('Use a run that has ended (stopped or finished) as the example.');
    m.report(EXAMPLE_RUN_ID);
    m.sync(EXAMPLE_RUN_ID);

    const commit = (out: string): void => {
      if (path.basename(out) !== EXAMPLE_RUN_ID) throw new Error(`The example run's folder must be named ${EXAMPLE_RUN_ID}.`);
      fs.rmSync(out, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.cpSync(staged, out, { recursive: true });
    };
    return { dir: staged, files, bytes, commit, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}

/** Writes and checks the example run from `src`, then puts it in `out` (named EXAMPLE_RUN_ID). Returns its files and bytes. */
export function writeExample(src: string, out: string): { files: number; bytes: number } {
  if (path.basename(out) !== EXAMPLE_RUN_ID) throw new Error(`The example run's folder must be named ${EXAMPLE_RUN_ID}.`);
  const prepared = prepareExample(src);
  try {
    prepared.commit(out);
    return { files: prepared.files, bytes: prepared.bytes };
  } finally {
    prepared.dispose();
  }
}

/** GitHub warns about a file over 50 MB and refuses one over 100 MB: warn from 40, refuse from 95 (review M14). */
export const WARN_BYTES = 40e6;
export const REFUSE_BYTES = 95e6;

/** Every file under `dir` too big for GitHub: a warning per file over WARN_BYTES; throws for one over REFUSE_BYTES. */
export function sizeWarnings(dir: string): string[] {
  const warnings: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      const size = fs.statSync(p).size;
      const what = `${path.relative(dir, p)} is ${(size / 1e6).toFixed(1)} MB`;
      if (size > REFUSE_BYTES) throw new Error(`Refused: ${what}; GitHub refuses files over 100 MB. Pack a shorter run.`);
      if (size > WARN_BYTES) warnings.push(`${what}; GitHub warns about files over 50 MB.`);
    }
  };
  walk(dir);
  return warnings;
}
