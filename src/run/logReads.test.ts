import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld } from '../shared/config';
import type { Frame, RunEvent } from '../shared/events';
import { cleanEvents } from './highlights';
import { getReplay } from './replay';
import type { Snapshot } from './snapshot';
import { RunStore } from './store';
import { decision } from './testEvents';

// Final review I1: a week-long run's log is too big to read whole for every replay or inspect. A read for some kinds of
// event, or a replay's window of frames, parses only the lines it keeps, and gives what a whole read would have.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-reads-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

const cfg = () => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')] });
const snap = (t: number): Snapshot => ({
  t, life: 1, edits: [], items: [], objects: [], agents: [], notebooks: {}, minds: {}, idCounters: {}, rngState: 1, nextDecisionT: t, extra: {},
});
const frame = (t: number): Frame => ({ t, agents: [['agent-1', t, 1, 2, 0, 'idle']], items: [] });
const block = (t: number): RunEvent => ({ t, type: 'block', cell: t, b: 1 });
const appendRaw = (s: RunStore, name: string, lines: string[]) => fs.appendFileSync(path.join(s.dir, name), lines.join('\n') + '\n');

/** readFrames as it was before (final review M8): every frame parsed, a step back in time drops what it replays. */
function oldReadFrames(s: RunStore, t0: number, t1: number): Frame[] {
  let kept: Frame[] = [];
  for (const text of fs.readFileSync(path.join(s.dir, 'frames.jsonl'), 'utf8').split('\n')) {
    let f: unknown;
    try { f = JSON.parse(text); } catch { continue; }
    if (!f || typeof f !== 'object' || Array.isArray(f)) continue;
    const v = f as Frame;
    if (typeof v.t !== 'number' || !Number.isFinite(v.t) || !Array.isArray(v.agents) || !Array.isArray(v.items)) continue;
    const last = kept.at(-1);
    if (last && v.t <= last.t) kept = kept.filter((k) => k.t < v.t);
    kept.push(v);
  }
  return kept.filter((f) => f.t >= t0 && f.t <= t1);
}

/** getReplay as it was before: the whole log read, then filtered (its frames by the old reader). */
function oldReplay(s: RunStore, t0: number, t1: number) {
  const types = new Set(['block', 'item_spawned', 'world_delta', 'speech', 'attack', 'gesture', 'relationship', 'power', 'rescue']);
  const base = s.snapshotBefore(t0)!;
  const kept = cleanEvents(s.readEvents());
  const events = kept.filter((e) => types.has(e.type) && e.t > base.t && e.t <= t1);
  const nightSkips = kept.flatMap((e) => (e.type === 'night_skip' && e.to > t0 && e.from < t1 ? [{ from: e.from, to: e.to }] : []));
  return { events, nightSkips, frames: oldReadFrames(s, base.t, t1).filter((f) => f.t >= t0) };
}

/** How many times JSON.parse runs while `f` does. */
function parses<T>(f: () => T): { result: T; count: number } {
  const spy = vi.spyOn(JSON, 'parse');
  try {
    const result = f();
    return { result, count: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
}

describe('reading a long log in part (final review I1)', () => {
  it("a replay's frames: only the window's lines are parsed, and the frames are the ones a whole read keeps", () => {
    const s = RunStore.create(root, cfg());
    for (let t = 0; t < 2000; t++) s.appendFrame(frame(t));
    s.flush();
    const { result, count } = parses(() => s.readFrames(1000, 1009));
    expect(result.map((f) => f.t)).toEqual([1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009]);
    expect(count).toBeLessThanOrEqual(10);
    expect(result).toEqual(oldReadFrames(s, 1000, 1009));
  });

  it('frames: a step back in time, a cut-off line, blank lines, odd lines and another key order give what a whole read gives', () => {
    const s = RunStore.create(root, cfg());
    for (let t = 0; t <= 20; t++) s.appendFrame(frame(t));
    s.flush();
    appendRaw(s, 'frames.jsonl', [
      '{"t":21,"agents":[["agent-1",1,1,1,0,"id',            // cut off by a crash; the resume's first write closed it
      '', 'null', '42', '{"t":"12","agents":[],"items":[]}', '{"t":1e400,"agents":[],"items":[]}',
      '{"agents":[["agent-1",9,9,9,0,"idle"]],"items":[],"t":14}',   // another key order: a step back to 14
      ' {"t":14.5,"agents":[],"items":[]}',                            // a leading space
      '{"t":-0,"agents":[],"items":[]}',
      '{"t":3,"agents":[],"items":[]}',                                // back again, to 3
    ]);
    for (let t = 4; t <= 30; t++) s.appendFrame(frame(t));
    s.flush();
    for (const [t0, t1] of [[0, 40], [2, 5], [10, 16], [14, 14.5], [21, 21], [-1, 0], [25, 30]]) {
      expect(s.readFrames(t0, t1), `${t0}..${t1}`).toEqual(oldReadFrames(s, t0, t1));
    }
  });

  it('events of some kinds: lines of other kinds are never parsed', () => {
    const s = RunStore.create(root, cfg());
    for (let t = 0; t < 1000; t++) s.append(decision(t, t % 2 ? 'agent-1' : 'agent-2', { observation: 'x'.repeat(200) }));
    s.append(block(500)); s.append(block(600));
    s.flush();
    const { result, count } = parses(() => s.readEvents(['block']));
    expect(result.map((e) => e.t)).toEqual([500, 600]);
    expect(count).toBeLessThanOrEqual(2);
  });

  it('events of some kinds: the same as a whole read cut down, with odd lines, nested kinds and resumes (H1 and before)', () => {
    const s = RunStore.create(root, cfg());
    s.append(block(1)); s.append(decision(2, 'agent-1', { actions: [{ tool: 'build', args: { type: 'block' } }] }));
    s.saveSnapshot(snap(2));
    const logBytes = s.latestSnapshot()!.logBytes!;
    s.append(block(3)); s.append({ t: 4, type: 'speech', agentId: 'agent-1', volume: 'say', text: '"type":"block"', heardBy: [] });
    s.flush();
    appendRaw(s, 'events.jsonl', [
      '{"t":5,"type":"block","cell":5,"b"',                          // cut off by a crash
      '', 'null', '{"type":"block","t":6,"cell":6,"b":1}',           // another key order
      '{"t":0x10,"type":"block","cell":8,"b":1}', '{"t":,"type":"block"}',
    ]);
    s.append({ t: 2, type: 'resumed', from: logBytes });
    s.append(block(8)); s.append(decision(9, 'agent-2'));
    s.append({ t: 8.5, type: 'resumed' });                           // one from before H1: no `from`
    s.append(block(10)); s.append({ t: 11, type: 'night_skip', from: 10, to: 11 });
    s.flush();
    const all = s.readEvents();
    for (const types of [['block'], ['speech', 'block'], ['decision', 'resumed'], ['night_skip', 'resumed', 'block'], ['resumed']] as RunEvent['type'][][]) {
      expect(s.readEvents(types), types.join()).toEqual(all.filter((e) => types.includes(e.type)));
    }
    expect(s.readEvents(['block'], { abandoned: true }).map((e) => e.t)).toEqual([1, 3, 6, 8, 10]);
  });

  it("a replay parses only its window's frames and the events it shows, and gives what a whole read gives", () => {
    const s = RunStore.create(root, cfg());
    s.saveSnapshot(snap(0));
    for (let t = 0; t < 3000; t++) {
      s.appendFrame(frame(t));
      s.append(decision(t, t % 2 ? 'agent-1' : 'agent-2', { observation: 'x'.repeat(200) }));
      if (t % 100 === 0) s.append(block(t + 0.5));
      if (t === 1990) s.append({ t: 1995, type: 'night_skip', from: 1950, to: 1995 });
    }
    s.saveSnapshot(snap(1800));
    s.flush();
    const { result, count } = parses(() => getReplay(s, 2000, 2010));
    expect(result.frames.map((f) => f.t)).toEqual([2000, 2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009, 2010]);
    expect(count).toBeLessThan(500);                                   // a whole read parses over 6,000 lines
    const old = oldReplay(s, 2000, 2010);
    expect(result.events).toEqual(old.events);
    expect(result.frames).toEqual(old.frames);
    expect(result.nightSkips ?? []).toEqual(old.nightSkips);
    const skipped = getReplay(s, 1960, 1970);
    expect(skipped.nightSkips).toEqual([{ from: 1950, to: 1995 }]);
    expect(skipped.events).toEqual(oldReplay(s, 1960, 1970).events);
  });
});
