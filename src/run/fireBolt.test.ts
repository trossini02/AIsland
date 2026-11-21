import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { FeedItem } from '../shared/live';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

// Task 7.9 (Ruling HL): a shot of fire that worked carries where it went on its feed line, so the island can draw the bolt.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-bolt-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (tool: string, args: Record<string, unknown>): string => JSON.stringify({ thought: 'ok', actions: [{ tool, args }] });
const LOOK = reply('look_around', {});
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const NO_VITALS = { hunger: false, thirst: false, sleep: false, health: false };

function make(script: string[]): { c: RunController; feed: FeedItem[] } {
  const agents = [{ ...defaultAgent(0, 'fake', 'fake'), powers: ['shoot_fire' as const] }, defaultAgent(1, 'fake', 'fake')];
  const cfg: RunConfig = {
    ...defaultRunConfig({ ...fullWorld(1), vitals: NO_VITALS, events: { zombies: false, daily: NO_DAILY } }),
    agents, spendingLimitUsd: null, askMood: false, paceSeconds: 10,
  };
  const c = new RunController(cfg, {
    store: RunStore.create(root, cfg), driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => new FakeProvider({ script: a.id === 'agent-1' ? script : [LOOK] }),
  });
  const feed: FeedItem[] = [];
  c.on((e) => { if (e.type === 'feed') feed.push(e.item); });
  return { c, feed };
}

const lineOf = (feed: FeedItem[], tool: string, who: AgentId = 'agent-1') =>
  feed.find((f) => f.kind === 'action' && f.agentId === who && f.text.startsWith(`${tool}: `));

describe('the fire bolt on the feed (Task 7.9)', { timeout: 30_000 }, () => {
  it('a shot at an agent carries where that agent stood', async () => {
    const { c, feed } = make([reply('shoot_fire', { target: 'Blue' }), LOOK]);
    const red = c.world.agents.get('agent-1')!, blue = c.world.agents.get('agent-2')!;
    blue.pos = { ...red.pos, x: red.pos.x + 3 };
    c.start();
    await runFor(c, 8);
    const line = lineOf(feed, 'shoot_fire');
    expect(line?.text).toMatch(/^shoot_fire: /);
    expect(line?.bolt).toEqual({ x: blue.pos.x, y: blue.pos.y, h: blue.pos.h });
  });

  it('a shot that failed, and every other line, carry none', async () => {
    const { c, feed } = make([reply('shoot_fire', { target: 'Nobody' }), LOOK]);
    c.start();
    await runFor(c, 8);
    expect(lineOf(feed, 'shoot_fire')).toBeDefined();
    expect(feed.some((f) => f.bolt !== undefined)).toBe(false);
  });
});
