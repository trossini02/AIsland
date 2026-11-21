import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { bigWorld, defaultAgent, defaultRunConfig, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

// Task 7.1, Ruling GB: in a run with tools switched off, no prompt, observation or result line names one of them.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-switches-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const decision = (...actions: { tool: string; args: Record<string, unknown> }[]): string =>
  JSON.stringify({ thought: 'trying things', mood: { word: 'curious', pleasant: 1, strength: 2 }, actions });
const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });

/** The switched-off tools this run's text must never name, and how each would show up if it did. */
const OFF = ['pick_up', 'throw', 'build', 'craft', 'accept_trade', 'decline_trade', 'invite', 'list_todos', 'light_torch', 'check_reports', 'arrest', 'fish'];
const LEAKS: RegExp[] = [
  /\b(pick_up|accept_trade|decline_trade|list_todos|light_torch|check_reports)\b/,
  new RegExp(`^(${OFF.join('|')})\\(`, 'm'),                    // a manual line
  /\buse build\b/, /You can craft/, /\binvite\b/, /\barrest\b/, /while you fish/,
];

describe('a run with tools switched off never names them (Ruling GB)', { timeout: 60_000 }, () => {
  it('in the system prompts, the observations and the result lines', async () => {
    const w = bigWorld(1);
    const cfg: RunConfig = {
      ...defaultRunConfig({ ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-2' }, toolsOff: OFF }),
      agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')], spendingLimitUsd: null,
    };
    const store = RunStore.create(root, cfg);
    const red: string[] = [];                                        // filled in below, once the island is there to name things in
    const scripts = new Map<AgentId, FakeProvider>();
    const c = new RunController(cfg, {
      store, driver: manualDriver(), sleep: async () => {},
      providerFor: (a) => {
        const p = new FakeProvider({ script: a.id === 'agent-1' ? red : [decision(call('look_around'))] });
        scripts.set(a.id, p);
        return p;
      },
    });
    // Red holds a plank and a fishing rod; a stone nobody owns lies at its feet; Blue (the officer) stands beside it.
    const world = c.world;
    const redBody = world.agents.get('agent-1')!;
    const blueBody = world.agents.get('agent-2')!;
    blueBody.pos = { x: redBody.pos.x + 1, y: redBody.pos.y, h: world.grid.standH(redBody.pos.x + 1, redBody.pos.y) };
    for (const kind of ['plank', 'fishing_rod'] as const) {
      const it = world.addItem(kind, { ...redBody.pos });
      it.heldBy = redBody.id;
      it.owner = redBody.id;
      redBody.inventory.push(it.id);
    }
    const stone = world.addItem('stone', { ...redBody.pos });
    const place = world.places[0].name;
    red.push(
      decision(...['shells', 'sticks', 'stones', 'a swim', 'a nap'].map((t) => call('add_todo', { text: `find ${t}` }))),
      decision(call('add_todo', { text: 'look at the sea' }), call('check_map'), call('place_block', { item: 'plank', at: `${redBody.pos.x + 1},${redBody.pos.y}` }),
        call('pick', { target: stone.id }), call('take', { item: stone.id })),
      decision(call('create_event', { title: 'Picnic', place, time: '18:30' }), call('offer_trade', { agent: 'Blue', give: '2 coins', want: '1 coin' }),
        call('set_fire', { target: 'sign' }), call('use', { item: 'fishing_rod' })),
      decision(call('look_around')),
    );

    c.start();
    await runFor(c, 50);
    store.flush();
    const events = store.readEvents();
    const actions = events.filter((e): e is Extract<RunEvent, { type: 'action' }> => e.type === 'action');
    const said = (tool: string) => actions.find((a) => a.agentId === 'agent-1' && a.tool === tool)?.message;

    // Each line that used to name a switched-off tool was really said, without it.
    expect(said('place_block')).toBe('Only a block can be placed.');
    expect(said('pick')).toBe('pick is for berries, mushrooms and ripe vegetables.');
    expect(said('take')).toBe(`Nobody owns the stone (${stone.id}).`);
    expect(said('create_event')).toMatch(/^You made the event event#\d+: 'Picnic' at the .+\.$/);
    expect(said('set_fire')).toBe('You need to hold a lit torch to set something on fire.');
    expect(said('use')).toBe('Nothing special happens.');
    expect(said('check_map')).not.toContain('craft');
    const redObs = scripts.get('agent-1')!.calls.flatMap((r) => r.messages.filter((m) => m.role === 'user').map((m) => m.content));
    const blueObs = scripts.get('agent-2')!.calls.flatMap((r) => r.messages.filter((m) => m.role === 'user').map((m) => m.content));
    expect(redObs.some((o) => o.includes('- (1 more)'))).toBe(true);
    expect(blueObs.some((o) => /- Red offers you 2 coins for 1 coin \(offer#\d+\)\.$/m.test(o))).toBe(true);

    const prompts = [...scripts.values()].flatMap((p) => p.calls.map((r) => r.system));
    expect(prompts.some((p) => p.includes("You are the island's police officer."))).toBe(true);
    const texts = [
      ...prompts, ...redObs, ...blueObs,
      ...actions.map((a) => a.message),
      ...events.flatMap((e) => (e.type === 'outcome' ? [e.text] : [])),
    ];
    for (const text of texts) for (const leak of LEAKS) expect(text, `${leak} in: ${text}`).not.toMatch(leak);
  });
});
