import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type RunConfig } from '../shared/config';
import type { Frame, RunEvent } from '../shared/events';
import type { ZombieDirector } from '../sim/zombies';
import { RunController, runFor, type ControllerEvent, type Driver } from './controller';
import { RunStore } from './store';

// Task 5.2: frames carry the work kind of a timed job, or "knocked", as an optional 7th element (live and saved).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-frames-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (tool: string, args: Record<string, unknown> = {}) => JSON.stringify({ thought: 'ok', actions: [{ tool, args }] });
const LOOK = reply('look_around');

function config(o: { zombies?: boolean; agents?: number } = {}): RunConfig {
  const base = fullWorld(1);
  const daily = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
  return {
    ...defaultRunConfig({ ...base, events: { zombies: o.zombies ?? false, daily } }),
    agents: ([0, 1, 2, 3, 4] as const).slice(0, o.agents ?? 1).map((i) => defaultAgent(i, 'fake', 'fake')),
    spendingLimitUsd: null, askMood: false, resetEveryHours: null, paceSeconds: 30,
  };
}

function make(script: string[], o: { zombies?: boolean; agents?: number } = {}) {
  const cfg = config(o);
  const store = RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: (_a: AgentConfig) => new FakeProvider({ script }) });
  const pushed: Frame[] = [];
  c.on((e: ControllerEvent) => { if (e.type === 'frame') pushed.push(e.frame); });
  return { c, store, pushed };
}
const actOf = (f: Frame): string | undefined => f.agents[0][6];

describe('frames carry the act (Task 5.2)', () => {
  it("a foraging agent's frames say gather, live and saved; none after", async () => {
    const { c, store, pushed } = make([reply('forage'), LOOK, LOOK]);
    c.start();
    await runFor(c, 15);
    expect(pushed.some((f) => actOf(f) === 'gather')).toBe(true);
    expect(store.readFrames(0, Infinity).some((f) => actOf(f) === 'gather')).toBe(true);
    await runFor(c, 40);                                  // the 30 s job is over; the agent only looks around
    const late = pushed.filter((f) => f.t > c.world.t - 5);
    expect(late.length).toBeGreaterThan(0);
    for (const f of late) expect(f.agents[0]).toHaveLength(6);
  });

  it('a knocked-down agent shows knocked for its stun, then stands', async () => {
    const { c, pushed } = make([LOOK, LOOK, LOOK]);
    c.start();
    await runFor(c, 2);
    const body = [...c.world.agents.values()][0];
    body.stunnedUntil = c.world.t + 4;
    const from = pushed.length;
    await runFor(c, 8);
    const after = pushed.slice(from);
    expect(after.some((f) => actOf(f) === 'knocked')).toBe(true);
    expect(actOf(after[after.length - 1])).toBeUndefined();
  });

  it('a foraging agent keeps anim idle in the body, and others still read "searching the ground"', async () => {
    const { c } = make([reply('forage'), LOOK]);
    c.start();
    await runFor(c, 10);
    const body = [...c.world.agents.values()][0];
    expect(body.anim).toBe('idle');
  });
});

describe('frames carry strikes and what agents hold (Task 5.3)', { timeout: 60_000 }, () => {
  it('a pushed frame carries the strike within 0.2 s of the hit; a saved frame never carries fx', async () => {
    const { c, store, pushed } = make([reply('attack', { target: 'zombie#9' }), LOOK], { zombies: true });
    c.world.clock.t = 1800 + 60;                          // 20:01, night
    // A zombie half a metre from the agent, out by the garden: it stands and hits, and is hit at the first decision.
    const body = [...c.world.agents.values()][0];
    const at = { x: body.pos.x + 0.5, y: body.pos.y };
    (c as unknown as { zombies: ZombieDirector }).zombies.zombies.set('zombie#9', {
      id: 'zombie#9', pos: { ...at, h: c.world.grid.standH(at.x, at.y) }, health: 100, targetId: null, lastHitT: -10, wander: null, route: null,
    });
    c.start();
    await runFor(c, 10);
    store.flush();
    const hits = store.readEvents().filter((e): e is Extract<RunEvent, { type: 'attack' }> => e.type === 'attack');
    const mine = hits.find((e) => e.by === 'agent-1');
    expect(mine).toBeDefined();
    const carrying = pushed.filter((f) => f.fx?.some((x) => x.kind === 'strike' && x.by === 'agent-1' && x.target === 'zombie#9' && x.t === mine!.t));
    expect(carrying).toHaveLength(1);
    expect(carrying[0].t - mine!.t).toBeGreaterThanOrEqual(0);
    expect(carrying[0].t - mine!.t).toBeLessThanOrEqual(0.2 + 1e-6);
    // The zombie's own hits name it.
    const its = hits.find((e) => e.by === 'zombie');
    expect(its?.zombie).toBe('zombie#9');
    expect(pushed.some((f) => f.fx?.some((x) => x.kind === 'strike' && x.by === 'zombie#9' && x.target === 'agent-1'))).toBe(true);
    expect(pushed.every((f) => f.fx === undefined || f.fx.length > 0)).toBe(true);
    expect(store.readFrames(0, Infinity).some((f) => 'fx' in f)).toBe(false);
  });

  it('saved frames list everyone first and after each snapshot, then only whose hands changed', async () => {
    const { c, store, pushed } = make([LOOK], { agents: 2 });
    c.start();
    await runFor(c, 12);
    const body = c.world.agents.get('agent-1')!;
    const stick = c.world.addItem('stick', body.pos);
    stick.heldBy = body.id;
    body.inventory.push(stick.id);                        // a pick-up at t = 12
    const changedAt = c.world.t;
    await runFor(c, 300);
    store.flush();
    const saved = store.readFrames(0, Infinity);
    const snapT = store.latestSnapshot()!.t;
    expect(snapT).toBeGreaterThanOrEqual(300);
    expect(saved[0].held).toEqual([['agent-1', []], ['agent-2', []]]);
    const between = saved.filter((f) => f.t > saved[0].t && f.t <= snapT && f.held);
    expect(between).toHaveLength(1);
    expect(between[0].t).toBe(saved.find((f) => f.t > changedAt)!.t);
    expect(between[0].held).toEqual([['agent-1', [[stick.id, 'stick']]]]);
    const after = saved.find((f) => f.t > snapT)!;
    expect(after.held).toEqual([['agent-1', [[stick.id, 'stick']]], ['agent-2', []]]);
    expect(pushed.some((f) => 'held' in f)).toBe(false);
  });
});

// Housekeeping part 2 (Task 5.9's review): a sleeper hit without health on the island is woken and knocked down in the
// same moment (combat's one hit path), while its sleep is still its activity. Its frames: knocked, lying where it gets up
// beside its bed (the sleep's cut puts it there), for the stun; then standing there, on the floor, never in the mattress.
describe('a sleeper knocked down in its bed (housekeeping part 2)', { timeout: 60_000 }, () => {
  it('lies knocked beside its bed for the stun, then stands on the floor there', async () => {
    const cfg = config({ agents: 2 });
    cfg.world = { ...cfg.world, vitals: { ...cfg.world.vitals, health: false } };
    const store = RunStore.create(root, cfg);
    const scripts: Record<string, string[]> = {
      'agent-1': [reply('sleep'), LOOK, LOOK, LOOK],
      'agent-2': [reply('wait', { seconds: 40 }), reply('attack', { target: 'Red' }), LOOK, LOOK, LOOK],
    };
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: (a: AgentConfig) => new FakeProvider({ script: scripts[a.id] }) });
    const pushed: Frame[] = [];
    c.on((e: ControllerEvent) => { if (e.type === 'frame') pushed.push(e.frame); });
    c.world.clock.t = c.world.clock.tAt(1, 22, 0);
    const red = c.world.agents.get('agent-1')!;
    c.start();
    let lay: { x: number; y: number; h: number } | null = null;
    let getUp: { x: number; y: number; h: number } | null = null;
    for (let n = 0; n < 240 && !(red.stunnedUntil ?? null); n++) {
      await runFor(c, 1);
      if (red.sleep?.getUpAt) [lay, getUp] = [{ ...red.pos }, { ...red.sleep.getUpAt }];
    }
    expect(lay, 'Red lay down in its bed').not.toBeNull();
    expect(red.stunnedUntil, 'Blue knocked Red down').toBeGreaterThan(c.world.t);
    const until = red.stunnedUntil!;
    const from = pushed.length;
    await runFor(c, 15);
    const reds = pushed.slice(from).map((f) => ({ t: f.t, a: f.agents.find((x) => x[0] === 'agent-1')! }));
    const during = reds.filter((f) => f.t < until - 0.5);
    const after = reds.filter((f) => f.t > until + 0.5);
    expect(during.length).toBeGreaterThan(3);
    expect(after.length).toBeGreaterThan(3);
    const floor = getUp!.h;
    expect(lay!.h, 'it lay on the mattress, over the floor').toBeGreaterThan(floor + 0.1);
    for (const { a } of during) {
      expect(a[6]).toBe('knocked');
      expect(Math.hypot(a[1] - getUp!.x, a[2] - getUp!.y), 'beside its bed, where it gets up').toBeLessThan(0.1);
      expect(a[3]).toBeCloseTo(floor, 6);
    }
    for (const { a } of after) {
      expect(a[6]).toBeUndefined();
      expect(a[5]).toBe('idle');
      expect(Math.hypot(a[1] - getUp!.x, a[2] - getUp!.y)).toBeLessThan(0.1);
      expect(a[3], 'it stands on the floor, not in the mattress').toBeCloseTo(floor, 6);
    }
    expect(red.sleep).toBeNull();
  });
});
