import fs from 'node:fs';
import path from 'node:path';
import { renameRetrying, writeFileAtomic } from './atomic';
import { CODEBOOK_FILE, codebookMarkdown } from './codebook';
import { cleanEvents } from './highlights';
import { computeReport } from './report';
import type { RunStore } from './store';
import { ANALYSIS_TABLES, PER_RUN_TABLES, exportedRunId, rowsOf, runData, type Field, type Table } from './tables';

/** A plain number as text: an optional minus, digits, an optional fraction and exponent ("-5", "3.2", "1e-7"). */
const PLAIN_NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
/** What a spreadsheet reads as the start of a formula (OWASP CSV injection), so text must not start with it. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV field, for every file the export writes (Ruling KF). Text that isn't a plain number and starts with =, +, -, @,
 * a tab or a CR gets a leading apostrophe, so a spreadsheet shows it as text and never runs it: agents' words and tool
 * names are free text. Then RFC 4180: a field that holds a comma, quote or line break is quoted, its quotes doubled.
 */
export function csvField(v: Field): string {
  const raw = v === null || v === undefined ? '' : String(v);
  const s = typeof v !== 'number' && FORMULA_START.test(raw) && !PLAIN_NUMBER.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One CSV record, ended with CRLF (opens well in Excel). */
export const csvRow = (fields: Field[]): string => `${fields.map(csvField).join(',')}\r\n`;

const csv = (header: string[], rows: Field[][]): string => csvRow(header) + rows.map(csvRow).join('');

/** Excel opens a double-clicked CSV as ANSI unless it starts with a UTF-8 BOM (final review M2): with it, accents and curly quotes read right. */
const BOM = '﻿';

function write(outDir: string, name: string, body: string): string {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, name);
  writeFileAtomic(file, name.endsWith('.csv') ? BOM + body : body);   // whole or not at all (Line A1)
  return file;
}

export function exportJson(store: RunStore, outDir: string): string {
  const events = cleanEvents(store.readEvents(undefined, { wall: true }));   // with each event's wall-clock time (Line A1)
  const report = computeReport(store.meta, store.config, events);
  return write(outDir, 'run.json', JSON.stringify({ meta: store.meta, config: store.config, report, events }, null, 2));
}

/** A table's CSV text: its header (the codebook's column names), then its rows. */
const tableCsv = (t: Table<any>, rows: Field[][]): string => csv(t.columns.map((c) => c.name), rows);
const tableOf = (file: string): Table<any> => ANALYSIS_TABLES.find((t) => t.file === file)!;

/**
 * A run's "Export CSV": the six tables it always wrote (PER_RUN_TABLES: decisions, actions, notebook, moods, behaviour and
 * tools). Since Line A2 every row has run_id, and those about an agent its agent_id, name, model and provider, each column
 * as the codebook (tables.ts, docs/data-codebook.md) says. cost_usd is what is known; cost_unknown says a part of it
 * couldn't be counted (final review C1, Ruling KM).
 */
export function exportCsv(store: RunStore, outDir: string): string[] {
  const x = runData(store);
  return PER_RUN_TABLES.map((file) => write(outDir, file, tableCsv(tableOf(file), rowsOf(tableOf(file), x))));
}

/**
 * Research audit N11: a run folder copied in Explorer keeps its meta and setup, so it is the same run twice. Each run
 * whose creation time, run time and setup are those of another run given is a copy of the first of them by id.
 */
function copiesOf(stores: readonly RunStore[]): Map<RunStore, string> {
  const key = (s: RunStore): string => JSON.stringify([s.meta.createdAt, s.meta.simSeconds, s.config]);
  const first = new Map<string, string>();
  for (const s of stores) {
    const k = key(s), id = exportedRunId(s.meta), f = first.get(k);
    if (f === undefined || id < f) first.set(k, id);
  }
  const out = new Map<RunStore, string>();
  for (const s of stores) { const f = first.get(key(s))!; if (f !== exportedRunId(s.meta)) out.set(s, f); }
  return out;
}

/** A temporary export folder, as exportForAnalysis names it: ".<folder>.partial-<random>". */
const PARTIAL = /^\..+\.partial-[A-Za-z0-9]{6}$/;

/** How much CSV text the export for analysis gathers before it writes (R-I12): about 1 M characters, far below V8's string limit. */
export const EXPORT_CHUNK_CHARS = 1 << 20;

/** A table's rows for one run, appended to its open file `fd` in chunks of about EXPORT_CHUNK_CHARS. */
function appendRows(fd: number, t: Table<any>, x: ReturnType<typeof runData>): void {
  let chunk = '';
  for (const r of t.rows(x)) {
    chunk += csvRow(t.columns.map((c) => c.of(r as never, x)));
    if (chunk.length >= EXPORT_CHUNK_CHARS) { fs.writeSync(fd, chunk); chunk = ''; }
  }
  if (chunk) fs.writeSync(fd, chunk);
}

/**
 * The export for analysis (Line A2): the runs given, each table of ANALYSIS_TABLES stacked across them in long form (one
 * CSV each; a table with no rows has its header only), and the codebook beside them, in `outDir`, which must not exist yet.
 * Research audit R-I12: one run's log is read at a time and each table is streamed to its file in chunks, so long runs
 * never make one string past V8's limit (5 runs of 8 h with 10 agents failed before); and everything is written to a
 * temporary folder beside `outDir` (".<name>.partial-..."), renamed to it once every file is whole, so a failure leaves no
 * half export behind. One that a crash or a kill left (an exception removes its own) is removed by the next export
 * into the same folder (review M8).
 */
export function exportForAnalysis(stores: readonly RunStore[], outDir: string): { folder: string; files: string[] } {
  if (fs.existsSync(outDir)) throw new Error(`The export folder is there already: ${outDir}`);
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  for (const f of fs.readdirSync(path.dirname(outDir))) {
    if (PARTIAL.test(f)) fs.rmSync(path.join(path.dirname(outDir), f), { recursive: true, force: true });
  }
  const tmp = fs.mkdtempSync(path.join(path.dirname(outDir), `.${path.basename(outDir)}.partial-`));
  const fds: number[] = [];
  try {
    for (const t of ANALYSIS_TABLES) {
      const fd = fs.openSync(path.join(tmp, t.file), 'w');
      fds.push(fd);
      fs.writeSync(fd, BOM + csvRow(t.columns.map((c) => c.name)));
    }
    const copies = copiesOf(stores);
    for (const s of stores) {
      const x = { ...runData(s), copyOf: copies.get(s) ?? null };
      ANALYSIS_TABLES.forEach((t, i) => appendRows(fds[i], t, x));
    }
    while (fds.length > 0) { fs.fsyncSync(fds[0]); fs.closeSync(fds[0]); fds.shift(); }   // M9: one that fails is still closed below
    fs.writeFileSync(path.join(tmp, CODEBOOK_FILE), codebookMarkdown());
    renameRetrying(tmp, outDir);                          // an antivirus scan may hold a fresh file for a moment
  } catch (e) {
    for (const fd of fds) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return { folder: outDir, files: [...ANALYSIS_TABLES.map((t) => t.file), CODEBOOK_FILE].map((f) => path.join(outDir, f)) };
}
