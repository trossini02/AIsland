import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { ALL_ILLEGAL, bigWorld, defaultAgent, defaultRunConfig, type AgentConfig, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import type { XY } from '../shared/geometry';
import { RESPAWN_DELAY } from '../sim/death';
import type { Police } from '../sim/law/police';
import { executeCall, type ToolContext, type ToolDef } from '../sim/tools/registry';
import { BIG } from '../sim/worldgen/bigLayout';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-police-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });
const TO_LIBRARY = JSON.stringify({ thought: 'books', actions: [{ tool: 'go_to', args: { target: 'library' } }] });
const C = BIG.police.cell;
const inCell = (p: XY): boolean => p.x >= C.x0 && p.x <= C.x1 && p.y >= C.y0 && p.y <= C.y1;

/** A Big police run: Red, Blue (the officer) and Green, on a 24-hour day so a jail term (3 island hours) is long. */
function config(patch: Partial<RunConfig> = {}): RunConfig {
  const daily = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
  const world = { ...bigWorld(1), events: { zombies: false, daily }, law: { enforcement: 'police' as const, officer: 'agent-2' as AgentId, illegal: { ...ALL_ILLEGAL } } };
  return {
    ...defaultRunConfig(world), agents: ([0, 1, 2] as const).map((i) => defaultAgent(i, 'fake', 'fake')),
    spendingLimitUsd: null, askMood: false, resetEveryHours: null, dayLengthMinutes: 1440, ...patch,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<string, FakeProvider>();
  const providerFor = (a: AgentConfig) => {
    const p = new FakeProvider({ script: [a.id === 'agent-1' ? TO_LIBRARY : LOOK] });
    providers.set(a.id, p);
    return p;
  };
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor, ...extra });
  /** The observations agent `id` was given, in order. */
  const observations = (id: string): string[] => (providers.get(id)?.calls ?? []).map((r) => [...r.messages].reverse().find((m) => m.role === 'user')?.content ?? '');
  return { c, store, observations };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const policeOf = (c: RunController): Police => inside<Police>(c, 'police');
const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const ctxOf = (c: RunController, id: AgentId): ToolContext => inside<{ cfg: AgentConfig; ctx: ToolContext }[]>(c, 'agents').find((a) => a.cfg.id === id)!.ctx;
/** The agent's own tools (Task 7.6: each agent's list is its own). */
const toolsOf = (c: RunController, id: AgentId): ToolDef[] => inside<{ cfg: { id: AgentId }; tools: ToolDef[] }[]>(c, 'agents').find((a) => a.cfg.id === id)!.tools;

/** Blue steps up beside Red and arrests it, as its own tool call. */
function blueArrestsRed(c: RunController): void {
  const w = c.world;
  const red = w.agents.get('agent-1')!;
  const blue = w.agents.get('agent-2')!;
  blue.pos = { x: red.pos.x + 0.8, y: red.pos.y, h: w.grid.standH(red.pos.x + 0.8, red.pos.y) };
  const r = executeCall(ctxOf(c, 'agent-2'), { tool: 'arrest', args: { agent: 'Red' } }, toolsOf(c, 'agent-2'));
  expect(r.ok, r.message).toBe(true);
}

describe('police in a run', { timeout: 120_000 }, () => {
  it('the live cards say who the officer is, and until when a prisoner is in jail (Task 4.8)', async () => {
    const { c } = make(config());
    c.start();
    await runFor(c, 7);
    const cards = () => Object.fromEntries(c.liveState().agents.map((a) => [a.id, { officer: a.officer, jailedUntil: a.jailedUntil }]));
    expect(cards()).toEqual({
      'agent-1': { officer: false, jailedUntil: null }, 'agent-2': { officer: true, jailedUntil: null }, 'agent-3': { officer: false, jailedUntil: null },
    });
    blueArrestsRed(c);
    const until = policeOf(c).jailedUntil('agent-1')!;
    expect(cards()['agent-1']).toEqual({ officer: false, jailedUntil: c.world.clock.label(until) });
    policeOf(c).releaseAll(() => {});
    expect(cards()['agent-1'].jailedUntil).toBeNull();
  });

  it('an arrest stops what the suspect was doing, it stays in the cell turn after turn, and a resumed run keeps it jailed', async () => {
    const cfg = config();
    const { c, store, observations } = make(cfg);
    c.start();
    await runFor(c, 7);                                         // Red has set off for the library
    blueArrestsRed(c);
    const red = c.world.agents.get('agent-1')!;
    expect(inCell(red.pos)).toBe(true);
    await runFor(c, 70);
    expect(inCell(red.pos)).toBe(true);
    const until = events(store).filter((e): e is Of<'jail'> => e.type === 'jail')[0].until;
    const reds = events(store).filter((e): e is Of<'action'> => e.type === 'action' && e.agentId === 'agent-1').map((e) => e.message);
    expect(reds[0]).toBe('You were arrested.');
    expect(reds.slice(1)).toContain(`You're in jail until ${c.world.clock.label(until)}.`);
    // Money is on (the Big preset), so Red started with 20 coins and pays the fine.
    expect(observations('agent-1').some((o) => o.includes(`You were arrested by Blue and fined 10 coins. You're in jail until ${c.world.clock.label(until)}.`))).toBe(true);

    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    expect(snap.extra.police).toBeDefined();
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    expect(policeOf(again.c).isJailed('agent-1')).toBe(true);
  });

  it('a prisoner who dies comes back to life in its cell, still jailed (Ruling DU)', async () => {
    const { c, observations } = make(config());
    c.start();
    await runFor(c, 7);
    blueArrestsRed(c);
    const red = c.world.agents.get('agent-1')!;
    inside<(b: AgentBody, cause: string) => void>(c, 'killBody')(red, 'thirst');
    await runFor(c, RESPAWN_DELAY + 40);
    expect(red.alive).toBe(true);
    expect(inCell(red.pos)).toBe(true);
    expect(policeOf(c).isJailed('agent-1')).toBe(true);
    expect(observations('agent-1').some((o) => o.includes('You died (thirst). You have come back to life in the jail cell.'))).toBe(true);
  });

  /** A run that resets after 15 island minutes, with Red in jail and one report on file when it does. */
  async function resetWithPrisonerAndReport(islandChanges: boolean) {
    const made = make(config({ resetEveryHours: 0.25, lengthHours: 8, keepAcrossResets: { islandChanges, belongings: false } }));
    const { c } = made;
    c.start();
    await runFor(c, 7);
    blueArrestsRed(c);
    const green = c.world.agents.get('agent-3')!;
    green.pos = { x: 46.5, y: 18.5, h: c.world.grid.standH(46.5, 18.5) };       // at the police desk
    const r = executeCall(ctxOf(c, 'agent-3'), { tool: 'report_crime', args: { suspect: 'Blue', what: 'arrested Red' } }, toolsOf(c, 'agent-3'));
    expect(r.ok, r.message).toBe(true);
    await runFor(c, 900);
    expect(events(made.store).some((e) => e.type === 'life_started' && e.life === 2)).toBe(true);
    return made;
  }

  it('a reset frees everyone from jail; on a kept island the reports stay (Ruling DW)', async () => {
    const { c, store } = await resetWithPrisonerAndReport(true);
    expect(policeOf(c).isJailed('agent-1')).toBe(false);
    const jail = events(store).filter((e): e is Of<'jail'> => e.type === 'jail');
    expect(jail.map((e) => e.action)).toEqual(['in', 'out']);
    expect(policeOf(c).reports()).toEqual([expect.objectContaining({ reporter: 'agent-3', suspect: 'agent-2', what: 'arrested Red' })]);
  });

  it('a reset onto a new island frees everyone and clears the reports, as it clears the notice board (Ruling DW)', async () => {
    const { c, store } = await resetWithPrisonerAndReport(false);
    expect(policeOf(c).isJailed('agent-1')).toBe(false);
    expect(events(store).filter((e): e is Of<'jail'> => e.type === 'jail').map((e) => e.action)).toEqual(['in', 'out']);
    expect(policeOf(c).reports()).toEqual([]);
  });
});
