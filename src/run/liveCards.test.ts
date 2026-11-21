import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import { RESPAWN_DELAY } from '../sim/death';
import type { Relationships } from '../sim/relationships';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

/** What the live agent cards are told about each agent's body (Task 3.8). */

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-cards-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (...actions: { tool: string; args: Record<string, unknown> }[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });
const SLEEP = reply({ tool: 'sleep', args: {} });

function make(script: string[], death: 'respawn' | 'out_until_reset' = 'respawn', patch: Partial<RunConfig> = {}) {
  const cfg: RunConfig = {
    ...defaultRunConfig({ ...fullWorld(1), death }), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, askMood: false, ...patch,
  };
  const provider = new FakeProvider({ script });
  return new RunController(cfg, { store: RunStore.create(root, cfg), driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
}

const body = (c: RunController) => c.world.agents.get('agent-1')!;
const card = (c: RunController) => c.liveState().agents[0];

describe('the live card state of an agent', { timeout: 30_000 }, () => {
  it('is awake at first, with nothing to come back from and nothing worn', async () => {
    const c = make([LOOK]);
    c.start();
    await runFor(c, 6);
    expect(card(c)).toMatchObject({ state: 'awake', respawnIn: null, wearing: [], officer: false, jailedUntil: null });   // no police here
  });

  it('is asleep while it sleeps', async () => {
    const c = make([SLEEP]);
    body(c).vitals!.energy = 50;
    c.start();
    await runFor(c, 20);                                       // applied at 5 s; it walks to the cabin bed first (Task 2.5)
    expect(card(c).state).toBe('asleep');
  });

  it('is knocked down while stunned', async () => {
    const c = make([LOOK]);
    c.start();
    await runFor(c, 6);
    body(c).stunnedUntil = c.world.t + 10;
    expect(card(c)).toMatchObject({ state: 'knocked_down', doing: 'knocked down' });
  });

  it('is dead with the island seconds until it comes back, counting down', async () => {
    const c = make([LOOK]);
    c.start();
    await runFor(c, 6);
    const v = body(c).vitals!;
    v.thirst = 0;
    v.health = 0;
    await runFor(c, 1);
    expect(card(c).state).toBe('dead');
    const first = card(c).respawnIn!;
    expect(first).toBeGreaterThan(RESPAWN_DELAY - 2);
    expect(first).toBeLessThanOrEqual(RESPAWN_DELAY);
    await runFor(c, 60);
    expect(card(c).respawnIn).toBeCloseTo(first - 60, 0);
    await runFor(c, RESPAWN_DELAY);
    expect(card(c)).toMatchObject({ state: 'awake', respawnIn: null });
  });

  it('is dead with no countdown when it is out until the next reset', async () => {
    const c = make([LOOK], 'out_until_reset', { resetEveryHours: 1 });
    c.start();
    await runFor(c, 6);
    body(c).vitals!.health = 0;
    body(c).vitals!.thirst = 0;
    await runFor(c, 1);
    expect(card(c)).toMatchObject({ state: 'dead', respawnIn: null });
  });

  it('lists the kinds of what it wears, so the island can draw its shoes', async () => {
    const c = make([LOOK]);
    const shoes = c.world.addItem('running_shoes', body(c).pos);
    shoes.heldBy = 'agent-1';
    shoes.owner = 'agent-1';
    body(c).wearing.push(shoes.id);
    c.start();
    await runFor(c, 6);
    expect(card(c).wearing).toEqual(['running_shoes']);
  });

  it('shows its coins while the world has Money, and none without it (Task 5.4)', async () => {
    const c = make([LOOK]);
    c.start();
    await runFor(c, 6);
    expect(card(c).coins).toBe(20);
    body(c).coins = 7;
    expect(card(c).coins).toBe(7);
    const off = make([LOOK], 'respawn', { world: { ...fullWorld(1), money: false, places: { market: false, onsen: true, port: true } } });
    expect(card(off).coins).toBeNull();
  });

  it('says whom it is dating or partners with, and whether they live together (Task 7.9)', async () => {
    const agents = [{ ...defaultAgent(0, 'fake', 'fake'), sex: 'female' as const }, { ...defaultAgent(1, 'fake', 'fake'), sex: 'male' as const }];
    const c = make([LOOK], 'respawn', { world: { ...fullWorld(1), relationships: true }, agents });
    const love = (c as unknown as { relationships: Relationships }).relationships;
    const partners = () => c.liveState().agents.map((a) => a.partner);
    expect(partners()).toEqual([null, null]);
    love.ask('agent-2', 'agent-1', 'date', 0, 100);
    expect(partners()).toEqual([null, null]);                               // a question is no couple yet
    love.accept('agent-2', 'agent-1');
    expect(partners()).toEqual([
      { id: 'agent-2', status: 'dating', together: false }, { id: 'agent-1', status: 'dating', together: false },
    ]);
    love.ask('agent-1', 'agent-2', 'partners', 0, 100);
    love.accept('agent-1', 'agent-2');
    love.ask('agent-1', 'agent-2', 'move_in', 0, 100);
    love.accept('agent-1', 'agent-2');
    expect(partners()).toEqual([
      { id: 'agent-2', status: 'partners', together: true }, { id: 'agent-1', status: 'partners', together: true },
    ]);
    love.breakUp('agent-1', 'agent-2');
    expect(partners()).toEqual([null, null]);
  });
});
