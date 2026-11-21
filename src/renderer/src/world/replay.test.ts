import { describe, expect, it, vi } from 'vitest';
import type { RunConfig } from '../../../shared/config';
import type { Frame, RunEvent } from '../../../shared/events';
import type { ReplayData } from '../../../shared/report';
import { SimClock } from '../../../sim/clock';
import { frameIndexAt, ReplayPlayer, replayWindow } from './replay';

const frame = (t: number): Frame => ({ t, agents: [['agent-1', t, 0, 0, 0, 'walk']], items: [] });
const data = (events: RunEvent[]): ReplayData => ({
  t0: 100, t1: 140, events, frames: [100, 101, 102, 103, 104, 105, 110, 120, 140].map(frame),
  base: { t: 90, life: 1, edits: [], items: [], objects: [], agents: [], notebooks: {}, minds: {}, idCounters: {}, rngState: 0, nextDecisionT: 0, extra: {} },
});
const config = { world: {}, agents: [{ id: 'agent-1', name: 'Red', color: 'red' }], dayLengthMinutes: 30 } as unknown as RunConfig;
const fakeView = () => ({
  load: vi.fn().mockResolvedValue(undefined), pushFrame: vi.fn(), applyDelta: vi.fn(), showSpeech: vi.fn(), setClock: vi.fn(),
  queueFx: vi.fn(), setHeld: vi.fn(),
});
/** The hour of island time `t` on a 30-minute day that starts at 08:00, as the run's clock gives it. */
const hourAt = (t: number): number => new SimClock(1800).hourOfDay(t);

describe('frameIndexAt', () => {
  it('finds the last frame at or before t', () => {
    const f = data([]).frames;
    expect(frameIndexAt(f, 99)).toBe(-1);
    expect(frameIndexAt(f, 100)).toBe(0);
    expect(frameIndexAt(f, 104.5)).toBe(4);
    expect(frameIndexAt(f, 115)).toBe(6);
    expect(frameIndexAt(f, 500)).toBe(8);
  });
});

describe('replayWindow', () => {
  it('is 20 s either side, never before the start of the run', () => {
    expect(replayWindow(100)).toEqual({ t0: 80, t1: 120 });
    expect(replayWindow(5)).toEqual({ t0: 0, t1: 25 });
  });
  it("never runs past the end of the run (Bug check 2026-11-14 R4)", () => {
    expect(replayWindow(100, 104.5)).toEqual({ t0: 80, t1: 104.5 });
    expect(replayWindow(0.5, 1.1)).toEqual({ t0: 0, t1: 1.1 });
    expect(replayWindow(100, 500)).toEqual({ t0: 80, t1: 120 });
  });
});

describe('ReplayPlayer', () => {
  it('loads the base then applies earlier world changes', async () => {
    const view = fakeView();
    const blk: RunEvent = { t: 95, type: 'block', cell: 7, b: 3 };
    const p = new ReplayPlayer(view, data([blk]), config);
    await p.ready();
    expect(view.load).toHaveBeenCalledTimes(1);
    expect(view.applyDelta).toHaveBeenCalledWith(expect.objectContaining({ blocks: [[7, 3]] }));
  });
  it('seeks forward by pushing the frame and applying changes up to t', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, data([{ t: 110, type: 'block', cell: 1, b: 2 }]), config);
    await p.ready();
    const times: number[] = [];
    p.onTime((t) => times.push(t));
    await p.seek(115);
    expect(view.pushFrame).toHaveBeenLastCalledWith(expect.objectContaining({ t: 110 }));
    expect(view.applyDelta).toHaveBeenCalledWith(expect.objectContaining({ blocks: [[1, 2]] }));
    expect(times.at(-1)).toBe(115);
  });
  it('clamps seeks to the window and reloads the base when going back', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, data([]), config);
    await p.ready();
    await p.seek(9999);
    expect(p.time).toBe(140);
    await p.seek(-5);
    expect(p.time).toBe(100);
    expect(view.load).toHaveBeenCalledTimes(2);
  });
  it('lights the island by its clock as it plays (Task 2.7)', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, data([]), config);
    await p.ready();
    expect(view.setClock).toHaveBeenLastCalledWith(hourAt(100), 'day', false, true);   // loading is a seek: at once
    p.advance(2.5);
    expect(view.setClock).toHaveBeenLastCalledWith(hourAt(102.5), 'day', false, false);
  });
  it('jumps a skipped night as it passed live, with the light sweeping from its hour to the end of it (Task 2.7, Ruling ME)', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, { ...data([]), nightSkips: [{ from: 105, to: 130 }] }, config);
    await p.ready();
    p.advance(2);
    expect(p.time).toBe(102);
    view.setClock.mockClear();
    view.pushFrame.mockClear();
    p.advance(4);                                                  // reaches the night's start: on to its end
    expect(p.time).toBe(130);
    expect(view.setClock.mock.calls).toEqual([[hourAt(102), 'day', true, false], [hourAt(130), 'day', false, false]]);
    expect(view.pushFrame.mock.calls.map((c) => (c[0] as Frame).t)).toEqual([103, 104, 105, 110, 120]);
    p.advance(1);                                                  // past it, play goes on as usual
    expect(p.time).toBe(131);
    expect(view.setClock).toHaveBeenLastCalledWith(hourAt(131), 'day', false, false);
    // Sought back before the night within the sweep's time: the light goes there at once (fix round 1).
    await p.seek(101);
    expect(view.setClock).toHaveBeenLastCalledWith(hourAt(101), 'day', false, true);
    await p.seek(120);
    expect(view.setClock).toHaveBeenLastCalledWith(hourAt(120), 'day', false, true);
  });
  it('a skipped night that outlasts the window plays through, so a moment inside it can be watched', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, { ...data([]), nightSkips: [{ from: 90, to: 200 }] }, config);
    await p.ready();
    p.advance(2);
    expect(p.time).toBe(102);
    expect(p.playing).toBe(false);
    expect(view.setClock.mock.calls.every((c) => c[2] === false)).toBe(true);
  });
  it('a window that opens inside a skipped night jumps to its end at the first step; a seek lands where it is asked', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, { ...data([]), nightSkips: [{ from: 90, to: 110 }] }, config);
    await p.ready();
    await p.seek(104);
    expect(p.time).toBe(104);
    p.advance(0.5);
    expect(p.time).toBe(110);
  });
  it('advance moves time by dt and stops at the end', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, data([]), config);
    await p.ready();
    p.advance(2.5);
    expect(p.time).toBeCloseTo(102.5);
    p.advance(100);
    expect(p.time).toBe(140);
    expect(p.playing).toBe(false);
  });
  it('says it has stopped by the time it reports the end, and that it plays from the time a restart reports (Bug check 2026-11-14 R4)', async () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    try {
      const view = fakeView();
      const p = new ReplayPlayer(view, data([]), config);
      await p.ready();
      const seen: [number, boolean][] = [];
      p.onTime((t) => seen.push([t, p.playing]));
      p.play();
      p.advance(100);
      expect(seen.at(-1)).toEqual([140, false]);
      seen.length = 0;
      p.play();                                                   // at the end: it starts again from the beginning
      expect(p.playing).toBe(true);
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
      expect(seen.every(([, playing]) => playing)).toBe(true);
      expect(p.time).toBe(100);
      p.pause();
      expect(p.playing).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('applies item and object changes the way the live path does, at the island time they happened (boats glide between them)', async () => {
    const view = fakeView();
    const item = { id: 'stick#1', kind: 'stick', pos: { x: 1, y: 2, h: 0 }, vel: null, heldBy: null, owner: null, meta: {} };
    const ev: RunEvent = { t: 105, type: 'world_delta', itemsAdded: [item], itemsRemoved: ['ball#2'], objectsChanged: [], objectsRemoved: ['sign#1'] } as RunEvent;
    const p = new ReplayPlayer(view, data([ev]), config);
    await p.ready();
    await p.seek(110);
    expect(view.applyDelta).toHaveBeenCalledWith({
      blocks: [], itemsAdded: [item], itemsRemoved: ['ball#2'], objectsChanged: [], objectsRemoved: ['sign#1'], fires: { started: [], ended: [] },
    }, 105, true);
  });
  it('a seek draws the world changes it passes at rest; playing on draws them as they come (Task 5.9)', async () => {
    const view = fakeView();
    const change = (t: number): RunEvent => ({ t, type: 'world_delta', itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [] } as unknown as RunEvent);
    const p = new ReplayPlayer(view, data([change(103), change(108)]), config);
    await p.ready();
    await p.seek(104);                                                // caught up by a seek: a door at its state, no lid opening
    expect(view.applyDelta).toHaveBeenLastCalledWith(expect.anything(), 103, true);
    p.advance(5);                                                     // played on: it swings, it opens
    expect(view.applyDelta).toHaveBeenLastCalledWith(expect.anything(), 108, false);
  });
  it('draws the fires burning in the base, then the ones the log says caught or went out (Task 4.5)', async () => {
    const view = fakeView();
    const ev = { t: 105, type: 'world_delta', itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: { started: [9], ended: [4] } } as RunEvent;
    const p = new ReplayPlayer(view, { ...data([ev]), fires: [4, 5] }, config);
    await p.ready();
    expect(view.load).toHaveBeenCalledWith(expect.objectContaining({ fires: [4, 5] }));
    await p.seek(110);
    expect(view.applyDelta).toHaveBeenCalledWith(expect.objectContaining({ fires: { started: [9], ended: [4] } }), 105, true);
  });
  it('pushes every frame it passes, so moved items are not lost on a seek', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, data([]), config);
    await p.ready();
    view.pushFrame.mockClear();
    await p.seek(104);
    expect(view.pushFrame.mock.calls.map((c) => (c[0] as Frame).t)).toEqual([101, 102, 103, 104]);
  });
  it('does not step while a reload is in flight', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, data([]), config);
    await p.ready();
    await p.seek(120);
    let release: () => void = () => {};
    view.load.mockReturnValueOnce(new Promise<void>((r) => { release = r; }));
    const back = p.seek(110);
    await Promise.resolve();
    view.pushFrame.mockClear();
    p.advance(5);
    expect(view.pushFrame).not.toHaveBeenCalled();
    release();
    await back;
    expect(p.time).toBe(110);
  });
  it('dispose stops playback and silences listeners', async () => {
    const view = fakeView();
    const p = new ReplayPlayer(view, data([]), config);
    await p.ready();
    const cb = vi.fn();
    p.onTime(cb);
    p.dispose();
    p.advance(3);
    await p.seek(120);
    expect(p.playing).toBe(false);
    expect(cb).not.toHaveBeenCalled();
    const calls = view.pushFrame.mock.calls.length;
    p.advance(3);
    expect(view.pushFrame.mock.calls.length).toBe(calls);
  });

  it('plays effects only while playing forward; a seek plays no effects', async () => {
    const hit: RunEvent = { t: 102, type: 'attack', by: 'zombie', zombie: 'zombie#1', target: 'agent-1', damage: 5 };
    const punch: RunEvent = { t: 103, type: 'attack', by: 'agent-1', target: 'zombie#1', damage: 25 };
    const shot: RunEvent = { t: 103, type: 'power', agentId: 'agent-1', power: 'shoot_fire', target: 'zombie#1', detail: 'hit', until: null };
    const wave: RunEvent = { t: 115, type: 'gesture', agentId: 'agent-1', kind: 'wave', target: null };
    const view = fakeView();
    const p = new ReplayPlayer(view, data([hit, punch, shot, wave]), config);
    await p.ready();
    expect(view.queueFx).not.toHaveBeenCalled();
    p.advance(2.5);
    expect(view.queueFx).toHaveBeenCalledTimes(1);
    expect(view.queueFx).toHaveBeenLastCalledWith([{ t: 102, kind: 'strike', by: 'zombie#1', target: 'agent-1' }]);
    p.advance(1);                                                    // one step's events, in one batch: the shot marks its hit
    expect(view.queueFx).toHaveBeenCalledTimes(2);
    expect(view.queueFx).toHaveBeenLastCalledWith([
      { t: 103, kind: 'strike', by: 'agent-1', target: 'zombie#1', ranged: true },
      { t: 103, kind: 'bolt', by: 'agent-1', target: 'zombie#1' },
    ]);
    await p.seek(120);                                               // a seek over the wave plays none
    await p.seek(101);                                               // nor does going back (a reload)
    expect(view.queueFx).toHaveBeenCalledTimes(2);
    p.advance(1.5);                                                  // playing on from there plays the hit again
    expect(view.queueFx).toHaveBeenCalledTimes(3);
    expect(view.queueFx).toHaveBeenLastCalledWith([{ t: 102, kind: 'strike', by: 'zombie#1', target: 'agent-1' }]);
  });

  // Task 5.12 fix round 1 (review minor 2): a rescue lift is no effect but where a body is, so a seek passes it on too (its
  // body then jumps, never glides through rock); still no strike or gesture on a seek.
  it('a seek passes a rescue lift on to the view, and nothing else it passes', async () => {
    const lift: RunEvent = { t: 104, type: 'rescue', agentId: 'agent-1', from: { x: 1, y: 2, h: 3 }, to: { x: 2, y: 2, h: 5 } };
    const wave: RunEvent = { t: 105, type: 'gesture', agentId: 'agent-1', kind: 'wave', target: null };
    const view = fakeView();
    const p = new ReplayPlayer(view, data([lift, wave]), config);
    await p.ready();
    await p.seek(110);
    expect(view.queueFx.mock.calls).toEqual([[[{ t: 104, kind: 'lift', agentId: 'agent-1' }]]]);
    await p.seek(102);                                               // going back reloads before it: nothing yet
    expect(view.queueFx).toHaveBeenCalledTimes(1);
    p.advance(3);                                                    // played on: the lift as it comes, and the wave
    expect(view.queueFx).toHaveBeenLastCalledWith([
      { t: 104, kind: 'lift', agentId: 'agent-1' }, { t: 105, kind: 'gesture', agentId: 'agent-1', gesture: 'wave', with: null },
    ]);
  });

  it('gives the view what each holds after a reload', async () => {
    const view = fakeView();
    const held = { 'agent-1': [{ id: 'axe#1', kind: 'axe' }] };
    const p = new ReplayPlayer(view, { ...data([]), held }, config);
    await p.ready();
    expect(view.setHeld).toHaveBeenCalledTimes(1);
    expect(view.setHeld).toHaveBeenCalledWith(held);
    // Before the window's frames go in, so each frame's own change of hands lands on it.
    expect(view.setHeld.mock.invocationCallOrder[0]).toBeLessThan(view.pushFrame.mock.invocationCallOrder[0]);
    await p.seek(120);
    await p.seek(105);
    expect(view.setHeld).toHaveBeenCalledTimes(2);
    expect(view.setHeld).toHaveBeenLastCalledWith(held);
    // An old run's replay has no list: nothing in anyone's hands.
    const old = fakeView();
    await new ReplayPlayer(old, data([]), config).ready();
    expect(old.setHeld).toHaveBeenCalledWith({});
  });
});
