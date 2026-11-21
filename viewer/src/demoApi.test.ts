import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_METHODS } from '../../src/shared/ipc';
import { createDemoApi, DESKTOP_ONLY } from './demoApi';
import { replayKey, type DemoManifest } from './demoFormat';

const manifest: DemoManifest = {
  version: 1, runId: 'run-1', meta: { id: 'run-1', name: 'Demo' } as DemoManifest['meta'], report: 'report.json', sync: 'sync.json',
  replays: { [replayKey(10, 50)]: 'replays/w.json' }, full: { file: 'replays/full.json', t0: 0, t1: 100 }, inspect: { 'agent-1': 'inspect/agent-1.json' },
};
const snapshot = { t: 0, edits: [], items: [], objects: [], agents: [] };
const frames = [0, 20, 40, 60].map((t) => ({ t, agents: [], items: [] }));
const files: Record<string, unknown> = {
  'manifest.json': manifest,
  'report.json': { name: 'Demo', highlights: [] },
  'snapshots/0.json': snapshot,
  'replays/w.json': { t0: 10, t1: 50, baseT: 0, events: [], frames: frames.slice(1, 3) },
  'replays/full.json': { t0: 0, t1: 100, baseT: 0, events: [{ t: 30, type: 'speech' }, { t: 90, type: 'speech' }], frames },
  'inspect/agent-1.json': { prompts: ['SYSTEM A'], views: [{ t: 5, systemPrompt: 0 }, { t: 15, systemPrompt: 0 }] },
};

function serve(): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const file = url.replace('/base/demo/', '');
    asked.push(file);
    return file in files ? { ok: true, status: 200, json: async () => structuredClone(files[file]) } : { ok: false, status: 404, json: async () => null };
  }));
  return asked;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('the web viewer stand-in API', () => {
  it('has every method path the desktop app answers, and refuses the desktop-only ones', async () => {
    serve();
    const { api } = createDemoApi('/base/demo/');
    for (const path of API_METHODS) {
      const [g, n] = path.split('.');
      const fn = n === undefined ? (api as unknown as Record<string, unknown>)[g] : ((api as unknown as Record<string, Record<string, unknown>>)[g] ?? {})[n];
      expect(typeof fn, path).toBe('function');
    }
    await expect(api.runs.start({} as never)).rejects.toThrow(DESKTOP_ONLY);
    await expect(api.runs.exportRun('run-1', 'csv')).rejects.toThrow('Available in the desktop app');
    await expect(api.keys.set('openai', 'x')).rejects.toThrow('Available in the desktop app');
    expect(typeof api.on('live', () => {})).toBe('function');
  });

  it('reads the packed run, once per file', async () => {
    const asked = serve();
    const { api } = createDemoApi('/base/demo/');
    expect((await api.runs.list()).map((r) => r.id)).toEqual(['run-1']);
    expect((await api.runs.report('run-1')).name).toBe('Demo');
    await api.runs.report('run-1');
    expect(asked.filter((f) => f === 'report.json')).toHaveLength(1);
    await expect(api.runs.report('another')).rejects.toThrow("Couldn't find that run.");
  });

  it('gives a packed replay window with its snapshot, and cuts any other from the whole run', async () => {
    serve();
    const { api } = createDemoApi('/base/demo/');
    const packed = await api.runs.replay('run-1', 10, 50);
    expect(packed.base).toEqual(snapshot);
    expect(packed.frames.map((f) => f.t)).toEqual([20, 40]);
    const cut = await api.runs.replay('run-1', 50, 70);
    expect(cut.base).toEqual(snapshot);
    expect(cut.frames.map((f) => f.t)).toEqual([60]);
    expect(cut.events.map((e) => e.t)).toEqual([30]);
  });

  it('inspects the latest decision at or before a moment, with its system prompt', async () => {
    serve();
    const { api } = createDemoApi('/base/demo/');
    expect(await api.runs.inspect('run-1', 'agent-1', 2)).toBeNull();
    const v = await api.runs.inspect('run-1', 'agent-1', 12);
    expect(v?.t).toBe(5);
    expect(v?.systemPrompt).toBe('SYSTEM A');
    expect(await api.runs.inspect('run-1', 'agent-9', 12)).toBeNull();
  });

  it('keeps the blind ranking for the visit', async () => {
    serve();
    const { api } = createDemoApi('/base/demo/');
    expect(await api.runs.ranking('run-1')).toEqual({ order: null, revealed: false });
    await api.runs.rank('run-1', ['agent-2', 'agent-1']);
    expect((await api.runs.ranking('run-1')).order).toEqual(['agent-2', 'agent-1']);
  });
});
