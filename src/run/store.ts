import fs from 'node:fs';
import path from 'node:path';
import { normalizeRunConfig, runSeedOf, withCurrentVersions, type AgentId, type RunConfig } from '../shared/config';
import { RUN_FORMAT_VERSION, type EndReason, type Frame, type RunEvent, type RunMeta } from '../shared/events';
import { SimClock } from '../sim/clock';
import { renameRetrying, writeFileAtomic } from './atomic';
import { CALLS_FILE, CallPacker } from './calls';
import { environment, freshProvenance, readProvenance, samplingRecords, writeProvenance, type AgentSampling } from './provenance';
import type { CallLine } from '../shared/calls';
import { cleanEvents } from './highlights';
import type { Snapshot } from './snapshot';

/**
 * What a run says when it paused itself because a tick failed (controller.ts driverTick). It pauses as crash_resume, so
 * it resumes as one, but it didn't crash: stopped then, it ended by the owner's stop (review I4).
 */
export const TICK_FAILED = 'Something went wrong on the island. Resume to try again.';

export type { RunMeta };

const KEEP_LATEST = 3;
const HOUR_SECONDS = 3600;
const FLUSH_AT = 200;
/** How much of the log's end `lastEventT` reads: many lines, whatever their length. */
const TAIL_BYTES = 64 * 1024;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function slugOf(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'run';
}

function stamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** A JSON file, past a byte-order mark an editor may have added (bug check N7). */
function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T;
}

const STATUSES: readonly RunMeta['status'][] = ['running', 'paused', 'stopped', 'finished'];
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A log line that is an event at all (bug check N4): an object with its time and a kind. Its other fields aren't checked. */
const isEvent = (v: unknown): v is RunEvent => isObject(v) && finite(v.t) && typeof v.type === 'string' && v.type !== '';
/** A frames line that is a frame (bug check N4): its time, its agents and its items. */
const isFrame = (v: unknown): v is Frame => isObject(v) && finite(v.t) && Array.isArray(v.agents) && Array.isArray(v.items);
/** A save point with every part a restore reads (bug check N6); one in another shape is skipped for an older one. */
const isSnapshot = (v: unknown): v is Snapshot => isObject(v) && finite(v.t) && finite(v.life) && finite(v.rngState) && finite(v.nextDecisionT)
  && Array.isArray(v.edits) && Array.isArray(v.items) && Array.isArray(v.objects) && Array.isArray(v.agents)
  && isObject(v.notebooks) && isObject(v.minds) && isObject(v.idCounters) && isObject(v.extra);

/** The files only a run folder has: a folder with none of them isn't a run at all, and isn't listed (bug check N7). */
const RUN_FILES = ['meta.json', 'meta.json.tmp', 'config.json', 'events.jsonl', 'snapshots'];
/** Why a run folder can't be opened, in plain words for the run list (bug check N7). */
export const SETUP_MISSING = 'Its setup file (config.json) is missing.';
export const SETUP_DAMAGED = 'Its setup file (config.json) is damaged.';
export const SETUP_UNKNOWN = "Its setup file (config.json) is in a shape this version of AIsland can't read.";
/** A run opened read-only (the example run, U-C2) whose meta would have to be recovered, which would write to its folder. */
export const META_UNREADABLE = 'Its record (meta.json) is missing, damaged or not its own.';
export const FILES_UNREADABLE = "Its files can't be read.";

/** A run folder that can't be opened, with the plain reason (bug check N7). */
class Unopenable extends Error {}

/** The lifecycle events a rebuilt meta reads its status, time and life from, in the log the run kept. */
const REBUILD_READS = ['run_started', 'resumed', 'paused', 'stopped', 'finished', 'life_started'] as const;

/**
 * A meta the screens can show (final review, Ruling KK item 6): its id is its folder's name, and every field the run list,
 * a report and the Models screen read has its type. One damaged, or saved in an older shape, is not a run that can be opened.
 */
function isRunMeta(v: unknown, folder: string): v is RunMeta {
  if (!isObject(v) || v.id !== folder || typeof v.name !== 'string' || typeof v.createdAt !== 'string') return false;
  if (!STATUSES.includes(v.status as RunMeta['status']) || !finite(v.simSeconds) || !finite(v.costUsd)) return false;
  if (!(v.spendingLimitUsd === null || v.spendingLimitUsd === undefined || finite(v.spendingLimitUsd))) return false;
  return Array.isArray(v.agents) && v.agents.every((a) => isObject(a) && typeof a.id === 'string' && typeof a.name === 'string'
    && typeof a.color === 'string' && typeof a.model === 'string' && typeof a.provider === 'string');
}

/**
 * What the start of a log line says, read from its bytes without decoding the line (final review I1): an event is written
 * `{"t":…,"type":"…","agentId":"…",…}` (its agent, when it has one, may come later), a frame `{"t":…,"agents":…}`. `type`
 * and `agentId` are null when they aren't right there.
 */
interface LineHead { t: number; type: string | null; agentId: string | null }

/** What a `where` of readEvents picks an event by: its time, its kind and its agent (none for an event with none). */
export interface EventHead { t: number; type: RunEvent['type']; agentId?: string | null }

const T_KEY = Buffer.from('{"t":');
const TYPE_KEY = Buffer.from(',"type":"');
const AGENT_KEY = Buffer.from(',"agentId":"');
/** A number as JSON writes it: `Number` alone would also read "", "0x10" or " 1". */
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Whether `key` is in `buf` at `at`, before `end`: byte by byte, quicker than a call out for a few bytes. */
function startsAt(buf: Buffer, at: number, end: number, key: Buffer): boolean {
  if (at + key.length > end) return false;
  for (let i = 0; i < key.length; i++) if (buf[at + i] !== key[i]) return false;
  return true;
}

/** The text of the plain string at `at` (just past its opening quote) and where it ends; null when it has an escape. */
function plainString(buf: Buffer, at: number, end: number): { text: string; next: number } | null {
  for (let i = at; i < end; i++) {
    if (buf[i] === 0x5c) return null;                                  // a backslash: left to JSON.parse
    if (buf[i] === 0x22) return { text: buf.toString('utf8', at, i), next: i + 1 };
  }
  return null;
}

/**
 * The head of the line in `buf` from `start` to `end`, or null when the line isn't written that way (another key order, an
 * escape, a cut-off line that doesn't end with `}`): such a line is read the slow way, as every line was before.
 */
function headOf(buf: Buffer, start: number, end: number): LineHead | null {
  if (end <= start || buf[end - 1] !== 0x7d || !startsAt(buf, start, end, T_KEY)) return null;
  let i = start + T_KEY.length;
  const from = i;
  while (i < end && buf[i] !== 0x2c && buf[i] !== 0x7d) i++;
  const number = buf.toString('latin1', from, i);
  const t = JSON_NUMBER.test(number) ? Number(number) : NaN;
  if (!Number.isFinite(t)) return null;
  if (!startsAt(buf, i, end, TYPE_KEY)) return { t, type: null, agentId: null };
  const type = plainString(buf, i + TYPE_KEY.length, end);
  if (!type) return null;
  if (!startsAt(buf, type.next, end, AGENT_KEY)) return { t, type: type.text, agentId: null };
  const agentId = plainString(buf, type.next + AGENT_KEY.length, end);
  return agentId ? { t, type: type.text, agentId: agentId.text } : null;
}

/**
 * Reads a JSONL file in chunks, line by line from byte `from`, skipping blank and invalid (e.g. truncated) lines, and lines
 * that parse but aren't `valid` (a `null`, a bare number: bug check N4); `take` gets each value with the byte offset its
 * line starts at. A reader that wants a few lines of a long log picks them before they are parsed (final review I1):
 * `head` by what a line's start says (headOf; true to parse it, false to skip it, undefined when it can't tell), else
 * `keep` by its text. A line is decoded only when it is looked at as text. Lines end at newline bytes, which UTF-8 never
 * has inside a character.
 */
function eachJsonl<T>(file: string, valid: (v: unknown) => v is T, take: (v: T, at: number) => void,
  pick: { head?: (h: LineHead, at: number) => boolean | undefined; keep?: (line: string) => boolean } = {}, from = 0): void {
  const { head, keep } = pick;
  const line = (buf: Buffer, start: number, end: number, at: number) => {
    const h = head ? headOf(buf, start, end) : null;
    const wanted = h ? head!(h, at) : undefined;
    if (wanted === false) return;
    const text = buf.toString('utf8', start, end);
    if (!text.trim() || (wanted === undefined && keep && !keep(text))) return;
    try {
      const v: unknown = JSON.parse(text);
      if (valid(v)) take(v, at);
    } catch { /* truncated or damaged line */ }
  };
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 16);
    let rest = Buffer.alloc(0);
    let at = from;                                          // where `rest` starts in the file
    for (let pos = from; ;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n === 0) break;
      pos += n;
      const chunk = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
      let start = 0;
      for (let nl = chunk.indexOf(0x0a); nl >= 0; nl = chunk.indexOf(0x0a, start)) {
        line(chunk, start, nl, at + start);
        start = nl + 1;
      }
      rest = Buffer.from(chunk.subarray(start));            // a copy: `buf` is read into again
      at += start;
    }
    if (rest.length) line(rest, 0, rest.length, at);
  } finally {
    fs.closeSync(fd);
  }
}

/** The text that marks a `resumed` line: such lines are read whatever kinds are asked for, for where they cut the log (H1). */
const RESUMED_MARK = '"type":"resumed"';

/** A run's meta as it is made: paused at 0, before it has begun. */
function freshMeta(id: string, cfg: RunConfig, createdAt: Date): RunMeta {
  return {
    id, name: cfg.name, createdAt: createdAt.toISOString(), status: 'paused', pauseReason: null, pauseMessage: null,
    simSeconds: 0, realSeconds: 0, costUsd: 0, life: 1, spendingLimitUsd: cfg.spendingLimitUsd,
    clockLabel: new SimClock(cfg.dayLengthMinutes * 60).label(),
    agents: cfg.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider, model: a.model })),
    parent: cfg.parent ?? null,                     // the experiment link (Task 8.0j), for the run list
  };
}

/** The meta in this file: whole and this folder's, whole but another folder's (`renamed`), or none (missing, damaged, another shape). */
function readMeta(file: string, folder: string): { meta: RunMeta; renamed: boolean } | null {
  try {
    const v = readJson<unknown>(file);
    if (isRunMeta(v, folder)) return { meta: v, renamed: false };
    // Whole but for its id (review M3): a folder renamed or copied in Explorer keeps its own figures, under its new name.
    const named = isObject(v) ? { ...v, id: folder } : null;
    return isRunMeta(named, folder) ? { meta: named, renamed: true } : null;
  } catch {
    return null;
  }
}

/**
 * Keeps a meta that is about to be replaced (Ruling KU, review I1): as meta.json.bak, or, when that is taken by an earlier
 * one, meta.json.bak.2, .3 and so on. A kept file is never overwritten, so the first, the real original, always stays.
 */
function keepAside(file: string): void {
  if (!fs.existsSync(file)) return;
  let kept = `${file}.bak`;
  for (let n = 2; fs.existsSync(kept); n++) kept = `${file}.bak.${n}`;
  fs.renameSync(file, kept);
}

/** The paid answers a meta's costs are summed from. */
const PAID_EVENTS = ['decision', 'interview', 'think_back'] as const;

/**
 * The meta of a run whose own was lost (final review M4). Its status, time and life come from the log the run kept
 * (Ruling Z): its status from the last word on it (cut off while going, it is "running", which the app's next start
 * marks interrupted), its time where the kept log ends. Its costs come from every paid answer the log holds (review I2),
 * the ones in a stretch a crash abandoned and a turn asked again included, as the live run counted them, so the spending
 * limit protects as much after a rebuild as before. Only an answer paid for but never logged (a turn a stop or a pause
 * cut short) is missing; the time since the last save is unknown.
 */
function rebuiltMeta(fresh: RunMeta, cfg: RunConfig, kept: RunEvent[], paid: RunEvent[], lastT: number | null): RunMeta {
  const meta: RunMeta = { ...fresh };
  const agentCostUsd: Partial<Record<AgentId, number>> = {};
  const unknown = new Set<AgentId>();
  for (const e of paid) {
    if (e.type !== 'decision' && e.type !== 'interview' && e.type !== 'think_back') continue;
    if (finite(e.costUsd)) agentCostUsd[e.agentId] = (agentCostUsd[e.agentId] ?? 0) + e.costUsd;   // a hand-edited line may hold anything
    if (e.costUnknown) unknown.add(e.agentId);
  }
  let last: RunEvent | null = null;
  for (const e of kept) {
    if (e.type === 'life_started') { if (finite(e.life)) meta.life = Math.max(meta.life, e.life); }
    else if (e.type !== 'decision' && e.type !== 'interview' && e.type !== 'think_back') last = e;
  }
  meta.costUsd = Object.values(agentCostUsd).reduce((a, b) => a + (b ?? 0), 0);
  meta.agentCostUsd = agentCostUsd;
  if (unknown.size) meta.costUnknown = cfg.agents.map((a) => a.id).filter((id) => unknown.has(id));
  meta.simSeconds = kept.reduce((t, e) => Math.max(t, e.t), Math.max(0, lastT ?? 0));
  meta.clockLabel = new SimClock(cfg.dayLengthMinutes * 60).label(meta.simSeconds);
  if (last?.type === 'stopped' || last?.type === 'finished') meta.status = last.type;
  else if (last?.type === 'paused') [meta.status, meta.pauseReason, meta.pauseMessage] = ['paused', last.reason, last.message];
  else if (last) meta.status = 'running';
  return meta;
}

/** An event without its wall-clock time (Line A1). */
function withoutWall(e: RunEvent): RunEvent {
  if (!('wall' in e)) return e;
  const { wall: _wall, ...rest } = e;
  return rest as RunEvent;
}

function endsMidLine(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const size = fs.statSync(file).size;
  if (size === 0) return false;
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(1);
    fs.readSync(fd, b, 0, 1, size - 1);
    return b[0] !== 0x0a;
  } finally {
    fs.closeSync(fd);
  }
}

export class RunStore {
  private eventBuf: string[] = [];
  private frameBuf: string[] = [];
  private checkedEnds = new Set<string>();
  /** The wall clock (ms since 1970) stamped on what is written (Line A1); tests set their own. */
  now: () => number = Date.now;

  private constructor(readonly dir: string, readonly config: RunConfig, public meta: RunMeta) {}

  /** A new run, saved with the newest island generator and rules (Task 0.2): whoever makes it, it is made with this app. */
  static create(root: string, setup: RunConfig, now: Date = new Date()): RunStore {
    const cfg = withCurrentVersions(setup);
    const base = `${stamp(now)}-${slugOf(cfg.name)}`;
    fs.mkdirSync(root, { recursive: true });
    let id = base;
    for (let n = 2; fs.existsSync(path.join(root, id)); n++) id = `${base}-${n}`;
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
    writeFileAtomic(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2), { durable: true });
    writeProvenance(dir, freshProvenance(now, cfg.world.seed, samplingRecords(cfg), runSeedOf(cfg)));
    // Stamped here only: a meta rebuilt from an older run's log must not claim the new format.
    const store = new RunStore(dir, cfg, { ...freshMeta(id, cfg, now), formatVersion: RUN_FORMAT_VERSION });
    store.writeMeta(store.meta, true);
    return store;
  }

  /**
   * A saved run; its config gains the defaults for fields added since it was saved (normalizeRunConfig, Ruling DB). Throws
   * when its config is missing, damaged or in a shape too old to read, with the reason in plain words (bug check N7). A
   * meta a power cut left empty or broken is taken from the newer write beside it when that one is whole, or else
   * rebuilt from the setup and the log (final review M4), so the run stays openable; one whole but for its id (a folder
   * renamed or copied) is taken as it is, under the folder's name. The meta it replaces is kept as meta.json.bak first.
   * `readOnly` (the example run, review M1): nothing is ever written, so a meta that would need any of that is refused.
   */
  static open(dir: string, opts: { readOnly?: boolean } = {}): RunStore {
    const folder = path.basename(dir);
    const configFile = path.join(dir, 'config.json');
    if (!fs.existsSync(configFile)) throw new Unopenable(SETUP_MISSING);
    let saved: RunConfig;
    try {
      saved = readJson<RunConfig>(configFile);
    } catch {
      throw new Unopenable(SETUP_DAMAGED);
    }
    let config: RunConfig;
    try {
      config = normalizeRunConfig(saved);
    } catch {
      throw new Unopenable(SETUP_UNKNOWN);
    }
    const metaFile = path.join(dir, 'meta.json');
    const own = readMeta(metaFile, folder);
    if (own && !own.renamed) return new RunStore(dir, config, own.meta);
    if (opts.readOnly) throw new Unopenable(META_UNREADABLE);
    // What replaces it: the newer whole write beside it, else its own figures under the folder's new name (review M3), else
    // a meta as the run was made with what its log says happened since.
    const newer = readMeta(`${metaFile}.tmp`, folder);
    const store = new RunStore(dir, config, newer && !newer.renamed ? newer.meta : own?.meta ?? freshMeta(folder, config, fs.statSync(configFile).mtime));
    if (!own && !(newer && !newer.renamed)) {
      store.meta = rebuiltMeta(store.meta, config, cleanEvents(store.readEvents(REBUILD_READS)), store.readEvents(PAID_EVENTS, { abandoned: true }), store.lastEventT());
    }
    try {
      keepAside(metaFile);                              // the original first, never overwritten (Ruling KU, review I1)
      store.writeMeta(store.meta, true);
    } catch (e) {
      console.error('Saving a recovered run meta failed:', folder, e instanceof Error ? e.message : e);   // it still opens
    }
    return store;
  }

  /** The format the run's files were saved in (Line A1): 1 for a run from before versions were written. */
  get formatVersion(): number {
    if (finite(this.meta.formatVersion)) return this.meta.formatVersion;
    return readProvenance(this.dir)?.formatVersion ?? 1;     // a meta rebuilt after a power cut has none of its own
  }

  /**
   * Notes in provenance.json that the run starts or resumes now, on this app and computer (Line A1). A run from before
   * Line A1 has no provenance, and gets none: what it was made on is unknown.
   */
  noteSession(kind: 'start' | 'resume'): void {
    const p = readProvenance(this.dir);
    if (!p) return;
    writeProvenance(this.dir, { ...p, sessions: [...p.sessions, { kind, at: new Date(this.now()).toISOString(), ...environment() }] });
  }

  /** Keeps a setting an agent's provider refused during the run in provenance.json (review I3); none for a run without one. */
  noteRefusal(agentId: string, refused: NonNullable<AgentSampling['refused']>[number]): void {
    const p = readProvenance(this.dir);
    const mine = p?.sampling?.[agentId];
    if (!p || !mine) return;
    writeProvenance(this.dir, { ...p, sampling: { ...p.sampling, [agentId]: { ...mine, refused: [...(mine.refused ?? []), refused] } } });
  }

  /** Every run that can be opened, newest first. */
  static list(root: string): RunMeta[] {
    return RunStore.scan(root).runs;
  }

  /**
   * Every run folder under `root`: the runs that can be opened (newest first), and the folders that can't, by name and
   * with the reason in plain words (final review, Ruling KK item 6; bug check N7). A folder with no run file at all isn't
   * a run and is left out. A damaged log does not stop a run from opening: its unreadable lines are skipped.
   */
  static scan(root: string): { runs: RunMeta[]; unreadable: string[]; broken: { folder: string; reason: string }[] } {
    if (!fs.existsSync(root)) return { runs: [], unreadable: [], broken: [] };
    const runs: RunMeta[] = [];
    const broken: { folder: string; reason: string }[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(root, entry.name);
      if (!RUN_FILES.some((f) => fs.existsSync(path.join(dir, f)))) continue;
      try {
        runs.push(RunStore.open(dir).meta);
      } catch (e) {
        broken.push({ folder: entry.name, reason: e instanceof Unopenable ? e.message : FILES_UNREADABLE });
      }
    }
    runs.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    broken.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
    return { runs, unreadable: broken.map((b) => b.folder), broken };
  }

  /** Logs an event, with the wall-clock time it was logged added after its own fields (Line A1), unless it has one. */
  append(e: RunEvent): void {
    this.eventBuf.push(JSON.stringify(typeof e.wall === 'string' ? e : { ...e, wall: new Date(this.now()).toISOString() }));
    if (this.eventBuf.length >= FLUSH_AT) this.flush();
  }

  /** What this store has written to calls.jsonl (Line A1): each long text and message once a session. */
  private readonly callPacker = new CallPacker();

  /**
   * Appends one model call to calls.jsonl at once (Line A1), not buffered with the events: a call paid for is kept even
   * when its turn is never applied. Its long texts and its messages go in as blobs (run/calls.ts), and nothing that
   * could carry a key.
   */
  appendCall(c: Extract<CallLine, { kind: 'call' }>): void {
    const { lines, commit } = this.callPacker.pack(c);
    this.appendLines(CALLS_FILE, lines);
    commit();                                                // only once they are in the file (review I1)
  }

  appendFrame(f: Frame): void {
    this.frameBuf.push(JSON.stringify(f));
    if (this.frameBuf.length >= FLUSH_AT) this.flush();
  }

  flush(): void {
    this.appendLines('events.jsonl', this.eventBuf);
    this.eventBuf = [];
    this.appendLines('frames.jsonl', this.frameBuf);
    this.frameBuf = [];
  }

  /**
   * Appends lines; on the first write to a file, closes a partial last line left by a crash. A write that fails may have
   * left part of a line on the disk (a full disk), so the next one checks again (review I1).
   */
  private appendLines(name: string, lines: string[]): void {
    if (!lines.length) return;
    const file = path.join(this.dir, name);
    let text = lines.join('\n') + '\n';
    if (!this.checkedEnds.has(name)) {
      this.checkedEnds.add(name);
      if (endsMidLine(file)) text = '\n' + text;
    }
    try {
      fs.appendFileSync(file, text, 'utf8');
    } catch (e) {
      this.checkedEnds.delete(name);
      throw e;
    }
  }

  /** Saves the meta with the change, and only then holds it (review M2): a write that fails leaves the meta as it was. */
  updateMeta(patch: Partial<RunMeta>): void {
    const before = this.meta;
    const next = { ...before, ...patch, ...this.lifecycle(before, patch) };
    this.writeMeta(next, next.status !== before.status || next.pauseReason !== before.pauseReason || next.spendingLimitUsd !== before.spendingLimitUsd);
    this.meta = next;
  }

  /**
   * When the run started and ended, and why it ended (Line A1), as a write changes its status: its first run is its start
   * (unknown for a run from before Line A1), a run going again can go on (no end), and a run that stops or finishes ends,
   * for the reason the write gives, else the one its status says. A crashed run that ends without resuming ended then.
   */
  private lifecycle(before: RunMeta, patch: Partial<RunMeta>): Partial<RunMeta> {
    const now = new Date(this.now()).toISOString();
    const out: Partial<RunMeta> = { updatedAt: now };
    const status = patch.status ?? before.status;
    const ended = (s: RunMeta['status']): boolean => s === 'stopped' || s === 'finished';
    if (status === 'running' && before.status !== 'running') {
      out.startedAt = before.startedAt ?? (finite(before.formatVersion) ? now : null);
      [out.endedAt, out.endReason] = [null, null];
    } else if (ended(status) && !ended(before.status)) {
      // Only a run the app closed on without warning ended by a crash: markCrashed says so, and a run crash-paused before
      // Line A1 by its pause. A run that paused itself after a failed tick, and is then stopped, was stopped (review I4).
      const crashed = before.endReason === 'crash' || (before.pauseReason === 'crash_resume' && before.pauseMessage !== TICK_FAILED);
      const reason: EndReason = patch.endReason ?? (status === 'finished' ? 'finished'
        : crashed ? 'crash' : before.pauseReason === 'spending_limit' ? 'spending_limit' : 'stopped_by_owner');
      [out.endReason, out.endedAt] = [reason, reason === 'crash' && before.endReason === 'crash' ? before.endedAt ?? null : now];
    }
    return out;
  }

  /**
   * A run the app closed on without warning (a crash, a power cut), found on its next start: paused, ready to resume, and
   * meanwhile marked as ended by a crash, at its meta's last write (Line A1), with a `paused` event saying so.
   */
  markCrashed(message: string): void {
    const endedAt = this.meta.updatedAt ?? null;
    this.updateMeta({ status: 'paused', pauseReason: 'crash_resume', pauseMessage: message, endReason: 'crash', endedAt });
    this.append({ t: this.meta.simSeconds, type: 'paused', reason: 'crash_resume', message });
    this.flush();
  }

  /**
   * Writes the meta whole or not at all (a temp file, then a rename). `durable` also flushes it to the disk first (final
   * review M4): the writes that change what the run is (started, paused, ended, its limit), so a power cut soon after
   * can't leave those empty. The every-second ones aren't, as that would slow a fast run; one a power cut empties is
   * rebuilt from the log when the run is next opened.
   */
  private writeMeta(meta: RunMeta, durable = false): void {
    const file = path.join(this.dir, 'meta.json');
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { encoding: 'utf8', flush: durable });
    renameRetrying(tmp, file);                    // Windows can hold meta.json a moment (a run crashed on it, 2026-11-25)
  }

  private snapshotDir(): string { return path.join(this.dir, 'snapshots'); }

  private snapshotTimes(): number[] {
    if (!fs.existsSync(this.snapshotDir())) return [];
    return fs.readdirSync(this.snapshotDir())
      .filter((f) => /^\d+\.json$/.test(f))
      .map((f) => Number(f.slice(0, -5)))
      .sort((a, b) => a - b);
  }

  private snapshotFile(t: number): string {
    return path.join(this.snapshotDir(), `${pad(t, 9)}.json`);
  }

  /**
   * Saves a snapshot, stamped with how long the log is (`logBytes`, H1): everything logged before it is written first, so
   * a resume from it can cut the log right there.
   */
  saveSnapshot(s: Snapshot): void {
    fs.mkdirSync(this.snapshotDir(), { recursive: true });
    this.flush();
    const log = path.join(this.dir, 'events.jsonl');
    const logBytes = fs.existsSync(log) ? fs.statSync(log).size : 0;
    const file = this.snapshotFile(Math.floor(s.t));
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...s, logBytes }), 'utf8');
    renameRetrying(`${file}.tmp`, file);
    const times = this.snapshotTimes();
    const latest = new Set(times.slice(-KEEP_LATEST));
    for (const t of times) {
      if (t % HOUR_SECONDS !== 0 && !latest.has(t)) fs.rmSync(this.snapshotFile(t), { force: true });
    }
  }

  latestSnapshot(): Snapshot | null {
    return this.snapshotBefore(Infinity);
  }

  snapshotBefore(t: number): Snapshot | null {
    const times = this.snapshotTimes().filter((x) => x <= t);
    for (let i = times.length - 1; i >= 0; i--) {
      try {
        const s = readJson<unknown>(this.snapshotFile(times[i]));
        if (isSnapshot(s)) return s;                        // another shape (bug check N6): an older one instead
      } catch { /* damaged: try an older one */ }
    }
    return null;
  }

  /**
   * The events as written, in the order they were written. With `types`, only events of those types; with `where`, only
   * those it keeps (it never sees a `resumed`). A line is parsed only when its start (headOf) or else its text names one
   * of the types, and `where` keeps it by its time, type and agent when the start has them all (final review I1): a reader
   * that wants a few lines of a week-long log doesn't parse the rest. A `resumed` with `from` (H1) leaves out what was
   * written from that byte up to it, other `resumed` lines aside: the stretch a crash abandoned after the snapshot the run
   * went on from. `abandoned` keeps it (the rebuilt meta's costs). Older logs have no `from`: cleanEvents' time rule (Ruling
   * Z) is theirs.
   */
  readEvents(types?: readonly RunEvent['type'][], opts: { wall?: boolean; abandoned?: boolean; where?: (e: EventHead) => boolean } = {}): RunEvent[] {
    const file = path.join(this.dir, 'events.jsonl');
    if (!fs.existsSync(file)) return [];
    const { where } = opts;
    const cuts = !opts.abandoned;
    const wanted = (type: string): boolean => !types || types.includes(type as RunEvent['type']);
    const marks = types?.map((type) => `"type":${JSON.stringify(type)}`);
    const keep = marks && ((line: string) => marks.some((m) => line.includes(m)) || (cuts && line.includes(RESUMED_MARK)));
    const head = (types || where) && ((h: LineHead): boolean | undefined => {
      if (h.type === null) return undefined;                         // not written as the app writes: by its text
      if (h.type === 'resumed') return cuts || wanted(h.type);
      if (!wanted(h.type)) return false;
      // An agent written further on can't be told from the start: the line is parsed, and `where` sees the event.
      return where && h.agentId !== null ? where({ t: h.t, type: h.type as RunEvent['type'], agentId: h.agentId }) : true;
    });
    let read: { e: RunEvent; at: number }[] = [];
    eachJsonl(file, isEvent, (e, at) => {
      if (cuts && e.type === 'resumed' && finite(e.from)) {
        const from = e.from;
        read = read.filter((r) => r.at < from || r.e.type === 'resumed');
      }
      if (e.type !== 'resumed' && (!wanted(e.type) || (where && !where(e)))) return;
      read.push({ e, at });
    }, { head: head || undefined, keep });
    const all = read.map((r) => r.e).filter((e) => wanted(e.type));
    // The wall-clock time (Line A1) is a record of when, not part of the island: the app's readers (reports, replays, the
    // memory check) work in run time and get the events as they always were. The export asks for it.
    return opts.wall ? all : all.map(withoutWall);
  }

  /**
   * Whether the log holds an event written after `s` was saved (H1), a crash's own note and a resume's line aside: then
   * `s` is not where the run got to, though its time may be the log's last. False for a snapshot from before, which has
   * no `logBytes` (its time is all there is to go by).
   */
  writtenSince(s: Snapshot): boolean {
    const file = path.join(this.dir, 'events.jsonl');
    if (!finite(s.logBytes) || !fs.existsSync(file)) return false;
    let written = false;
    eachJsonl(file, isEvent, (e) => {
      if (e.type !== 'resumed' && !(e.type === 'paused' && e.reason === 'crash_resume')) written = true;
    }, undefined, s.logBytes);
    return written;
  }

  /**
   * The latest time in the log's last lines that the run kept (Ruling JB: where a crash-interrupted log ends), reading
   * only its tail; a partial last line a crash left is skipped. A `resumed` drops what was written before it with a later
   * time, the abandoned stretch (Ruling Z, bug check N2), as cleanEvents does. Null with no log. Events still buffered
   * are not counted.
   */
  lastEventT(): number | null {
    const file = path.join(this.dir, 'events.jsonl');
    if (!fs.existsSync(file)) return null;
    const size = fs.statSync(file).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buf, 0, len, size - len);
    } finally {
      fs.closeSync(fd);
    }
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift();                       // the first line may be cut off
    let last: number | null = null;
    for (const line of lines) {
      try {
        const e: unknown = JSON.parse(line);
        if (!isEvent(e)) continue;
        last = e.type === 'resumed' || last === null ? e.t : Math.max(last, e.t);
      } catch { /* a partial or empty line */ }
    }
    return last;
  }

  /**
   * The frames the run kept between two times, in order. Frames are written one island moment after another, so one that
   * goes back in time is the first after a resume: the frames written before it from that moment on were an abandoned
   * stretch (Ruling Z), and are dropped (final review M8), as cleanEvents drops its events. Only the window's frames are
   * parsed (final review I1): every other line is read for its time alone, which is all the rule needs.
   */
  readFrames(t0: number, t1: number): Frame[] {
    const file = path.join(this.dir, 'frames.jsonl');
    if (!fs.existsSync(file)) return [];
    let kept: Frame[] = [];
    let last = -Infinity;                                   // the time of the frame read last, in the window or not
    let seenAt = -1;                                        // where the line whose time was read from its start begins
    const step = (t: number) => {
      if (t <= last) kept = kept.filter((k) => k.t < t);
      last = t;
    };
    eachJsonl(file, isFrame, (f, at) => {
      if (at !== seenAt) step(f.t);
      if (f.t >= t0 && f.t <= t1) kept.push(f);
    }, {
      head: (h, at) => {
        if (h.type !== null) return undefined;              // not written as a frame is: parsed, and checked
        step(h.t);
        seenAt = at;
        return h.t >= t0 && h.t <= t1;
      },
    });
    return kept;
  }
}
