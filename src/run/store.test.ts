import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_ILLEGAL, defaultAgent, defaultRunConfig, fullWorld, withCurrentVersions } from '../shared/config';
import type { Frame, RunEvent } from '../shared/events';
import { RunStore } from './store';
import type { Snapshot } from './snapshot';
import { SimClock } from '../sim/clock';
import { decision } from './testEvents';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const cfg = () => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')] });
const snap = (t: number): Snapshot => ({
  t, life: 1, edits: [], items: [], objects: [], agents: [], notebooks: {}, minds: {}, idCounters: {}, rngState: 1, nextDecisionT: t, extra: {},
});
const ev = (t: number): RunEvent => ({ t, type: 'resumed' });
const frame = (t: number): Frame => ({ t, agents: [], items: [] });

describe('RunStore', () => {
  it('names the folder with date, time and slug', () => {
    const s = RunStore.create(root, cfg(), new Date(2026, 10, 9, 14, 5, 7));
    expect(path.basename(s.dir)).toMatch(/\d{8}-\d{6}-island-run$/);
    expect(path.basename(s.dir)).toBe('20261109-140507-island-run');
    expect(fs.existsSync(path.join(s.dir, 'config.json'))).toBe(true);
    expect(s.meta.status).toBe('paused');
    expect(s.meta.agents[0].id).toBe('agent-1');
  });

  it('open gives a config saved before custom laws every act illegal (Ruling DB), so an old run resumes as it was', () => {
    const s = RunStore.create(root, cfg());
    const file = path.join(s.dir, 'config.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { world: { law: Record<string, unknown> } };
    delete saved.world.law.illegal;
    fs.writeFileSync(file, JSON.stringify(saved), 'utf8');
    const opened = RunStore.open(s.dir);
    expect(opened.config.world.law).toEqual({ enforcement: 'laws_only', officer: null, illegal: ALL_ILLEGAL });
    expect(opened.config).toEqual(withCurrentVersions(cfg()));          // as saved: the versions and one house per agent stamped
  });

  it('keeps the link to the first run in the meta, so the run list knows each pair (Task 8.0j); none without one', () => {
    const linked = RunStore.create(root, { ...cfg(), parent: { runId: '20261113-101010-kind-island', changed: true } });
    expect(linked.meta.parent).toEqual({ runId: '20261113-101010-kind-island', changed: true });
    expect(RunStore.list(root)[0].parent).toEqual({ runId: '20261113-101010-kind-island', changed: true });
    expect(RunStore.create(root, cfg()).meta.parent).toBeNull();
  });

  it('starts the island clock label at day 1, 08:00', () => {
    expect(RunStore.create(root, cfg()).meta.clockLabel).toBe('Day 1, 08:00');
  });

  it('falls back to "run" for an empty slug', () => {
    const s = RunStore.create(root, { ...cfg(), name: '!!!' });
    expect(path.basename(s.dir)).toMatch(/-run$/);
  });

  it('reads back appended events', () => {
    const s = RunStore.create(root, cfg());
    const events = [ev(1), ev(2), { t: 3, type: 'paused', reason: 'user', message: 'x' } as RunEvent];
    for (const e of events) s.append(e);
    s.flush();
    expect(s.readEvents()).toEqual(events);
  });

  it('reads only the events of the types asked for, in the order written, whatever text an event holds (Task 8.0a)', () => {
    const s = RunStore.create(root, cfg());
    const prompt: RunEvent = { t: 0, type: 'prompt', agentId: 'agent-1', system: 'You are Red.', toolNames: ['look_around'] };
    // An action whose args hold the words "type":"prompt" is still an action.
    const action: RunEvent = { t: 1, type: 'action', agentId: 'agent-1', tool: 'say', args: { text: '{"type":"prompt"}', type: 'prompt' }, ok: true, message: 'ok', category: 'talking' };
    s.append(prompt); s.append(action); s.append(ev(5)); s.append({ ...prompt, t: 5, system: 'Other words.' });
    s.flush();
    expect(s.readEvents(['prompt'])).toEqual([prompt, { ...prompt, t: 5, system: 'Other words.' }]);
    expect(s.readEvents(['resumed', 'prompt']).map((e) => [e.t, e.type])).toEqual([[0, 'prompt'], [5, 'resumed'], [5, 'prompt']]);
    expect(s.readEvents()).toHaveLength(4);
  });

  it('skips a truncated last line and blank lines', () => {
    const s = RunStore.create(root, cfg());
    s.append(ev(1)); s.append(ev(2)); s.flush();
    fs.appendFileSync(path.join(s.dir, 'events.jsonl'), '\n\n{"t":');
    expect(s.readEvents()).toEqual([ev(1), ev(2)]);
  });

  it('tells the log\'s last time from its tail, past a partial line a crash left, however long the log (Ruling JB)', () => {
    const s = RunStore.create(root, cfg());
    expect(s.lastEventT()).toBeNull();
    // A decision is logged at its round's earlier time. (Not `resumed` lines: since bug check N2, a resume sets where the kept log is.)
    const said = (t: number): RunEvent => ({ t, type: 'outcome', agentId: 'agent-1', text: 'x' });
    s.append(said(1)); s.append(said(7)); s.append(said(5)); s.flush();
    expect(s.lastEventT()).toBe(7);
    fs.appendFileSync(path.join(s.dir, 'events.jsonl'), '{"t":99,"ty');
    expect(s.lastEventT()).toBe(7);
    const long = RunStore.open(s.dir);
    for (let i = 0; i < 3000; i++) long.append({ t: 10 + i, type: 'notebook', agentId: 'agent-1', mode: 'append', text: 'x'.repeat(40), length: 40 });
    long.flush();
    expect(long.lastEventT()).toBe(3009);
  });

  it('keeps a new event after a crash left a partial last line', () => {
    const s = RunStore.create(root, cfg());
    s.append(ev(1)); s.flush();
    fs.appendFileSync(path.join(s.dir, 'events.jsonl'), '{"t":');
    const again = RunStore.open(s.dir);
    again.append(ev(2)); again.flush();
    expect(again.readEvents()).toEqual([ev(1), ev(2)]);
    fs.appendFileSync(path.join(s.dir, 'frames.jsonl'), '{"t":');
    const third = RunStore.open(s.dir);
    third.appendFrame(frame(5)); third.flush();
    expect(third.readFrames(0, 9).map((f) => f.t)).toEqual([5]);
  });

  it('never reuses a folder for a same-second same-name run', () => {
    const now = new Date(2026, 0, 1, 10, 0, 0);
    const a = RunStore.create(root, cfg(), now);
    const b = RunStore.create(root, cfg(), now);
    const c = RunStore.create(root, cfg(), now);
    expect(path.basename(b.dir)).toBe(path.basename(a.dir) + '-2');
    expect(path.basename(c.dir)).toBe(path.basename(a.dir) + '-3');
    expect(b.meta.id).toBe(path.basename(b.dir));
  });

  it('list skips metas that are not objects with a string id', () => {
    const a = RunStore.create(root, cfg());
    for (const [name, body] of [['x1', 'null'], ['x2', '[]'], ['x3', '{"id":5}'], ['x4', '"hi"']]) {
      fs.mkdirSync(path.join(root, name));
      fs.writeFileSync(path.join(root, name, 'meta.json'), body);
    }
    expect(RunStore.list(root).map((m) => m.id)).toEqual([a.meta.id]);
  });

  it('returns no events before any are written', () => {
    expect(RunStore.create(root, cfg()).readEvents()).toEqual([]);
  });

  it('updateMeta is atomic and leaves no tmp file', () => {
    const s = RunStore.create(root, cfg());
    s.updateMeta({ costUsd: 1.5, status: 'running' });
    expect(fs.readdirSync(s.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(RunStore.open(s.dir).meta.costUsd).toBe(1.5);
  });

  it('lists newest first and skips folders without meta', () => {
    const a = RunStore.create(root, { ...cfg(), name: 'A' }, new Date(2026, 0, 1, 10, 0, 0));
    const b = RunStore.create(root, { ...cfg(), name: 'B' }, new Date(2026, 0, 2, 10, 0, 0));
    fs.mkdirSync(path.join(root, 'junk'));
    expect(RunStore.list(root).map((m) => m.id)).toEqual([b.meta.id, a.meta.id]);
  });

  it('lists nothing for a missing root', () => {
    expect(RunStore.list(path.join(root, 'nope'))).toEqual([]);
  });

  it('snapshotBefore picks the latest at or before t', () => {
    const s = RunStore.create(root, cfg());
    for (const t of [0, 300, 600]) s.saveSnapshot(snap(t));
    expect(s.snapshotBefore(450)?.t).toBe(300);
    expect(s.snapshotBefore(-1)).toBeNull();
    expect(s.latestSnapshot()?.t).toBe(600);
  });

  describe('a resume cuts the log where its snapshot was saved (H1)', () => {
    const said = (t: number, text: string): RunEvent => ({ t, type: 'outcome', agentId: 'agent-1', text });
    const BEFORE = 'before: Zoë said "¡Hola!" 😀😀 — 日本';
    /** A log with a snapshot at 300 and, written after it, lines at its own time and later, as a crash leaves them. */
    function crashed(): { s: RunStore; logBytes: number } {
      const s = RunStore.create(root, cfg());
      // Lines of many-byte characters before the save (H1 fix round): the cut is by bytes, never by characters.
      s.append(said(290, BEFORE)); s.append(said(300, 'at the save'));
      s.saveSnapshot(snap(300));                                     // it writes the log first, and stamps its length
      const logBytes = s.latestSnapshot()!.logBytes!;
      expect(logBytes).toBe(fs.statSync(path.join(s.dir, 'events.jsonl')).size);
      s.append(said(300, 'after the save, at its time')); s.append(said(304, 'later')); s.append({ t: 304, type: 'paused', reason: 'crash_resume', message: 'x' });
      s.flush();
      return { s, logBytes };
    }

    it('a `resumed` with `from` drops every line written from there, a filtered read too; later lines stay', () => {
      const { s, logBytes } = crashed();
      s.append({ t: 300, type: 'resumed', from: logBytes }); s.append(said(300, 'after the resume')); s.flush();
      const texts = (es: RunEvent[]) => es.map((e) => (e.type === 'outcome' ? e.text : e.type));
      expect(texts(s.readEvents())).toEqual([BEFORE, 'at the save', 'resumed', 'after the resume']);
      expect(texts(s.readEvents(['outcome']))).toEqual([BEFORE, 'at the save', 'after the resume']);
      expect(texts(s.readEvents(['paused']))).toEqual([]);
      // The rebuilt meta's costs still count what the abandoned stretch paid for.
      expect(texts(s.readEvents(['outcome'], { abandoned: true }))).toEqual([BEFORE, 'at the save', 'after the save, at its time', 'later', 'after the resume']);
    });

    it('a log from before, whose `resumed` has no `from`, is read as it always was (Ruling Z: by time; R-OF8)', () => {
      const { s } = crashed();
      s.append({ t: 300, type: 'resumed' }); s.flush();
      expect(s.readEvents(['outcome']).map((e) => e.type === 'outcome' && e.text)).toEqual([BEFORE, 'at the save', 'after the save, at its time', 'later']);
    });

    it('a second crash before a new snapshot cuts at the same place again; every `resumed` line stays', () => {
      const { s, logBytes } = crashed();
      s.append({ t: 300, type: 'resumed', from: logBytes }); s.append(said(302, 'second try')); s.flush();
      s.append({ t: 300, type: 'resumed', from: logBytes }); s.append(said(301, 'third try')); s.flush();
      expect(s.readEvents().map((e) => (e.type === 'outcome' ? e.text : e.type))).toEqual([BEFORE, 'at the save', 'resumed', 'resumed', 'third try']);
    });

    it('writtenSince: anything logged after the save but a crash note or a resume line', () => {
      const s = RunStore.create(root, cfg());
      s.append(said(290, BEFORE));
      s.saveSnapshot(snap(300));
      const saved = s.latestSnapshot()!;
      expect(s.writtenSince(saved)).toBe(false);
      s.append({ t: 300, type: 'resumed' }); s.append({ t: 300, type: 'paused', reason: 'crash_resume', message: 'x' }); s.flush();
      expect(s.writtenSince(saved)).toBe(false);
      s.append(said(300, 'at its time')); s.flush();
      expect(s.writtenSince(saved)).toBe(true);
      expect(s.writtenSince({ ...saved, logBytes: undefined })).toBe(false);   // a snapshot from before can't tell
    });
  });

  it('keeps every hourly snapshot plus the last 3', () => {
    const s = RunStore.create(root, cfg());
    for (const t of [0, 300, 600, 900, 1200, 3600, 3900, 4200, 4500]) s.saveSnapshot(snap(t));
    const files = fs.readdirSync(path.join(s.dir, 'snapshots')).sort();
    expect(files).toEqual(['000000000.json', '000003600.json', '000004200.json', '000004500.json', '000003900.json'].sort());
  });

  it('readFrames returns frames within the range', () => {
    const s = RunStore.create(root, cfg());
    for (let t = 0; t <= 5; t++) s.appendFrame(frame(t));
    s.flush();
    expect(s.readFrames(1, 3).map((f) => f.t)).toEqual([1, 2, 3]);
  });
});

describe('RunStore after a power cut or a hand edit (final review M4, bug check N4-N7, Ruling KS)', () => {
  const stopped = (t: number): RunEvent => ({ t, type: 'stopped' });
  const pausedEv = (t: number): RunEvent => ({ t, type: 'paused', reason: 'user', message: 'You paused the run.' });
  const metaFile = (s: RunStore) => path.join(s.dir, 'meta.json');

  it('flushes a meta write that changes the run’s status to disk; the every-second ones are left to the system', () => {
    const s = RunStore.create(root, cfg());
    const spy = vi.spyOn(fs, 'writeFileSync');
    try {
      s.updateMeta({ status: 'running' });
      s.updateMeta({ status: 'running', simSeconds: 1 });
      s.updateMeta({ status: 'paused', pauseReason: 'user', pauseMessage: 'You paused the run.' });
      const flushed = spy.mock.calls.filter(([f]) => String(f).endsWith('meta.json.tmp')).map(([, , o]) => (o as { flush?: boolean }).flush === true);
      expect(flushed).toEqual([true, false, true]);
    } finally {
      spy.mockRestore();
    }
  });

  it('rebuilds an empty meta from the setup and the log: time, every paid cost, unknown costs and life; the original is kept as meta.json.bak', () => {
    const s = RunStore.create(root, { ...cfg(), spendingLimitUsd: 2 });
    s.append({ t: 0, type: 'run_started', config: s.config });
    s.append(decision(0, 'agent-1', { cost: 0.01 }));
    s.append({ ...decision(10, 'agent-1', { cost: 0.02 }), costUnknown: true } as RunEvent);
    s.append(decision(45, 'agent-1', { cost: 0.5 }));     // a crash at 47 went back to 40: abandoned, but paid for
    s.append({ t: 40, type: 'resumed' });
    s.append(decision(30, 'agent-1', { cost: 0.04 }));
    s.append({ ...decision(35, 'agent-1'), costUsd: 'x' } as unknown as RunEvent);   // not a number: no cost counted (review I2)
    s.flush();
    fs.writeFileSync(metaFile(s), '');                   // what a power cut can leave
    const opened = RunStore.open(s.dir);
    expect(opened.meta).toMatchObject({
      id: path.basename(s.dir), name: 'Island run', status: 'running', simSeconds: 40, life: 1, spendingLimitUsd: 2,
      agents: [{ id: 'agent-1', name: 'Red', color: 'red', provider: 'fake', model: 'fake' }], costUnknown: ['agent-1'],
    });
    // Every answer paid for counts, the abandoned stretch's too, as the live run counted it (review I2): the limit holds.
    expect(opened.meta.costUsd).toBeCloseTo(0.57, 9);
    expect(opened.meta.agentCostUsd?.['agent-1']).toBeCloseTo(0.57, 9);
    expect(opened.meta.clockLabel).toBe(new SimClock(s.config.dayLengthMinutes * 60).label(40));
    expect(JSON.parse(fs.readFileSync(metaFile(s), 'utf8'))).toMatchObject({ status: 'running', simSeconds: 40, costUsd: opened.meta.costUsd });
    expect(fs.readFileSync(path.join(s.dir, 'meta.json.bak'), 'utf8')).toBe('');
    expect(RunStore.list(root).map((m) => m.id)).toEqual([opened.meta.id]);
    expect(fs.existsSync(path.join(s.dir, 'meta.json.bak.2'))).toBe(false);   // a whole rebuilt meta is read as it is next time
  });

  it('never overwrites a kept original: a second loss keeps the first as meta.json.bak and numbers the next (review I1)', () => {
    const s = RunStore.create(root, cfg());
    fs.writeFileSync(metaFile(s), '{"id": "first');
    RunStore.open(s.dir);
    fs.writeFileSync(metaFile(s), '{"id": "second');
    RunStore.open(s.dir);
    expect(fs.readFileSync(path.join(s.dir, 'meta.json.bak'), 'utf8')).toBe('{"id": "first');
    expect(fs.readFileSync(path.join(s.dir, 'meta.json.bak.2'), 'utf8')).toBe('{"id": "second');
  });

  it('a rebuilt meta takes its status from the log: paused, stopped, or not begun', () => {
    const paused = RunStore.create(root, { ...cfg(), name: 'P' });
    paused.append({ t: 0, type: 'run_started', config: paused.config }); paused.append(pausedEv(12)); paused.flush();
    fs.writeFileSync(metaFile(paused), '{"id": "trunc');
    expect(RunStore.open(paused.dir).meta).toMatchObject({ status: 'paused', pauseReason: 'user', pauseMessage: 'You paused the run.', simSeconds: 12 });

    const ended = RunStore.create(root, { ...cfg(), name: 'S' });
    ended.append({ t: 0, type: 'run_started', config: ended.config }); ended.append(stopped(20)); ended.flush();
    fs.rmSync(metaFile(ended));
    expect(RunStore.open(ended.dir).meta).toMatchObject({ status: 'stopped', simSeconds: 20 });

    const unborn = RunStore.create(root, { ...cfg(), name: 'U' });   // a crash while the island was still being built
    fs.writeFileSync(metaFile(unborn), '');
    expect(RunStore.open(unborn.dir).meta).toMatchObject({ status: 'paused', pauseReason: null, simSeconds: 0, costUsd: 0 });
  });

  it('prefers a complete meta.json.tmp, the newer write, to a broken meta.json, keeping the broken one as meta.json.bak (review I1)', () => {
    const s = RunStore.create(root, cfg());
    s.updateMeta({ status: 'paused', pauseReason: 'user', pauseMessage: 'You paused the run.', simSeconds: 77, costUsd: 0.3 });
    fs.copyFileSync(metaFile(s), `${metaFile(s)}.tmp`);
    fs.writeFileSync(metaFile(s), '');
    expect(RunStore.open(s.dir).meta).toMatchObject({ simSeconds: 77, costUsd: 0.3, status: 'paused' });
    expect(fs.readFileSync(path.join(s.dir, 'meta.json.bak'), 'utf8')).toBe('');
    expect(JSON.parse(fs.readFileSync(metaFile(s), 'utf8'))).toMatchObject({ simSeconds: 77, costUsd: 0.3 });
  });

  it('a meta whole but for its id (a folder renamed or copied in Explorer) keeps its own figures under the folder name (review M3)', () => {
    const s = RunStore.create(root, { ...cfg(), spendingLimitUsd: 2 });
    s.updateMeta({ status: 'paused', pauseReason: 'user', pauseMessage: 'You paused the run.', simSeconds: 77, realSeconds: 123, costUsd: 0.3, spendingLimitUsd: 9 });
    const copy = path.join(root, 'my copy');
    fs.cpSync(s.dir, copy, { recursive: true });
    const opened = RunStore.open(copy);
    expect(opened.meta).toEqual({ ...s.meta, id: 'my copy' });
    expect(JSON.parse(fs.readFileSync(path.join(copy, 'meta.json.bak'), 'utf8'))).toMatchObject({ id: s.meta.id });
    RunStore.open(copy);
    expect(fs.existsSync(path.join(copy, 'meta.json.bak.2'))).toBe(false);   // written once: its id is right from then on
  });

  it('keeps the meta in memory as it was when its write fails (review M2)', () => {
    const s = RunStore.create(root, cfg());
    const before = s.meta;
    const write = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('EPERM'); });
    try {
      expect(() => s.updateMeta({ status: 'running' })).toThrow('EPERM');
    } finally {
      write.mockRestore();
    }
    expect(s.meta).toBe(before);
  });

  it('reads a meta or a setup saved with a byte-order mark', () => {
    const s = RunStore.create(root, cfg());
    fs.writeFileSync(metaFile(s), '\uFEFF' + fs.readFileSync(metaFile(s), 'utf8'));
    const configFile = path.join(s.dir, 'config.json');
    fs.writeFileSync(configFile, '\uFEFF' + fs.readFileSync(configFile, 'utf8'));
    expect(fs.readFileSync(configFile)[0]).toBe(0xef);   // the mark is really there
    expect(RunStore.open(s.dir).meta).toEqual(s.meta);
  });

  it('skips log and frame lines that are not events or frames: null, a number, no time, no type', () => {
    const s = RunStore.create(root, cfg());
    s.append(ev(1)); s.appendFrame(frame(1)); s.flush();
    fs.appendFileSync(path.join(s.dir, 'events.jsonl'), 'null\n5\n"x"\n{"type":"resumed"}\n{"t":3}\n{"t":"4","type":"resumed"}\n');
    fs.appendFileSync(path.join(s.dir, 'frames.jsonl'), 'null\n{"t":2}\n{"t":3,"agents":[],"items":[]}\n');
    expect(RunStore.open(s.dir).readEvents()).toEqual([ev(1)]);
    expect(RunStore.open(s.dir).readFrames(0, 9).map((f) => f.t)).toEqual([1, 3]);
  });

  it('falls back to an older save point when the newest is valid JSON of the wrong shape', () => {
    const s = RunStore.create(root, cfg());
    s.saveSnapshot(snap(0)); s.saveSnapshot(snap(300));
    fs.writeFileSync(path.join(s.dir, 'snapshots', '000000300.json'), JSON.stringify({ t: 300, edits: 5 }));
    expect(s.latestSnapshot()?.t).toBe(0);
  });

  it('says why a folder can’t be opened, and leaves out folders that hold no run file at all', () => {
    const good = RunStore.create(root, cfg());
    fs.mkdirSync(path.join(root, 'My photos'));
    fs.writeFileSync(path.join(root, 'My photos', 'cat.png'), 'x');
    const noSetup = path.join(root, 'no-setup');
    fs.mkdirSync(noSetup); fs.writeFileSync(path.join(noSetup, 'meta.json'), '{}');
    const badSetup = path.join(root, 'bad-setup');
    fs.cpSync(good.dir, badSetup, { recursive: true }); fs.writeFileSync(path.join(badSetup, 'config.json'), '{');
    const { runs, broken, unreadable } = RunStore.scan(root);
    expect(runs.map((r) => r.id)).toEqual([good.meta.id]);
    expect(broken).toEqual([
      { folder: 'bad-setup', reason: 'Its setup file (config.json) is damaged.' },
      { folder: 'no-setup', reason: 'Its setup file (config.json) is missing.' },
    ]);
    expect(unreadable).toEqual(['bad-setup', 'no-setup']);
  });

  it('tells where the kept log ends, past an abandoned stretch a crash left before a resume (bug check N2)', () => {
    const s = RunStore.create(root, cfg());
    s.append(ev(300)); s.append(stopped(341)); s.append({ t: 315, type: 'resumed' }); s.append(stopped(319)); s.flush();
    expect(s.lastEventT()).toBe(319);
  });
});
