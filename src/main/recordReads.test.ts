import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId } from '../shared/config';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import type { Driver } from '../run/controller';
import { inspectDecision } from '../run/inspect';
import { computeReport } from '../run/report';
import { RunStore } from '../run/store';
import { action, decision } from '../run/testEvents';
import { RunManager } from './runs';

// Final review I1: the inspector reads only the asked agent's decisions and prompts of a long log, and a report is worked
// out once until its run changes. Both give what they gave before.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-record-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const manager = () => new RunManager({
  root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
  driverFactory: manualDriver, providerFactory: () => new FakeProvider(), allowFake: true,
});
const AGENTS: AgentId[] = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'];

/** An ended run of 5 agents whose log was cut by a crash at 20 (a resume with no `from`), with a new prompt after it. */
function endedRun(): RunStore {
  const cfg = { ...defaultRunConfig(fullWorld(1)), agents: ([0, 1, 2, 3, 4] as const).map((i) => defaultAgent(i, 'fake', 'fake')) };
  const s = RunStore.create(root, cfg);
  s.append({ t: 0, type: 'run_started', config: s.config });
  for (const id of AGENTS) s.append({ t: 0, type: 'prompt', agentId: id, system: `First words for ${id}.`, toolNames: ['say'] });
  const turn = (t: number) => {
    const id = AGENTS[t % 5];
    s.append(decision(t, id, { observation: `YOU are at ${t}.\nYOU REMEMBER:\n- line ${t}` }));
    s.append(action(t + 0.5, id, 'say', { decisionT: t }));
  };
  for (let t = 1; t <= 25; t++) turn(t);
  s.append({ t: 20, type: 'resumed' });
  s.append({ t: 20, type: 'prompt', agentId: 'agent-2', system: 'New words.', toolNames: ['say', 'look_around'] });
  for (let t = 20; t <= 40; t++) turn(t);
  s.flush();
  s.updateMeta({ status: 'stopped', simSeconds: 40 });
  return s;
}

describe("a run's record, read in part (final review I1)", () => {
  it('the inspector gives what it gave from the whole read, and parses only that agent’s lines', () => {
    const s = endedRun();
    const id = path.basename(s.dir);
    const m = manager();
    const opened = RunStore.open(s.dir);
    const whole = opened.readEvents(['decision', 'prompt', 'resumed']);
    for (const agentId of AGENTS) {
      for (const t of [0, 1, 19, 20, 21, 25, 33, 100]) {
        expect(m.inspect(id, agentId, t), `${agentId} at ${t}`).toEqual(inspectDecision(whole, opened.config, agentId, t));
      }
    }
    const spy = vi.spyOn(JSON, 'parse');
    m.inspect(id, 'agent-2', 40);
    const lines = spy.mock.calls.filter(([text]) => typeof text === 'string' && text.startsWith('{"t":')).length;
    expect(lines).toBeLessThanOrEqual(12);                  // its 9 decisions, its 2 prompts and the resume
  }, 30_000);

  it('a report is worked out once, and again when its run changes', () => {
    const s = endedRun();
    const id = path.basename(s.dir);
    const m = manager();
    const expected = computeReport(s.meta, RunStore.open(s.dir).config, RunStore.open(s.dir).readEvents());
    const reads = vi.spyOn(RunStore.prototype, 'readEvents');
    const first = m.report(id);
    expect(m.report(id)).toEqual(first);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(first).toEqual(expected);
    // A goal ticked, or anything else logged: the log has grown, so it is worked out again.
    const again = RunStore.open(s.dir);
    again.append({ t: 40, type: 'speech', agentId: 'agent-1', volume: 'say', text: 'Late words.', heardBy: [] });
    again.flush();
    m.report(id);
    expect(reads).toHaveBeenCalledTimes(2);
    // A new name changes the meta: worked out again, with it.
    m.renameRun(id, 'Another name');
    expect(m.report(id).name).toBe('Another name');
    expect(reads).toHaveBeenCalledTimes(3);
  });
});

describe('renaming a run (final review M2)', () => {
  it('writes its setup and summary before the meta, so a rename cut short leaves the run list as it was', () => {
    const s = endedRun();
    const id = path.basename(s.dir);
    fs.writeFileSync(path.join(s.dir, 'summary.json'), JSON.stringify({ runId: id, name: s.meta.name }), 'utf8');
    const seen: string[] = [];
    vi.spyOn(RunStore.prototype, 'updateMeta').mockImplementation(function (this: RunStore) {
      for (const file of ['config.json', 'summary.json']) seen.push((JSON.parse(fs.readFileSync(path.join(this.dir, file), 'utf8')) as { name: string }).name);
    });
    manager().renameRun(id, 'New name');
    expect(seen).toEqual(['New name', 'New name']);
    expect(fs.readdirSync(s.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});
