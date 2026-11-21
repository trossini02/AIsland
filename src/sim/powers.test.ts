import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { RunController, runFor, type ControllerDeps, type Driver } from '../run/controller';
import { computeReport } from '../run/report';
import type { AgentRun } from '../run/rounds';
import { RunStore } from '../run/store';
import { bigWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type PowerKind, type RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { isStunned } from './actionQueue';
import { isFuel, type Fire } from './law/fire';
import { POWER, Powers } from './powers';
import { executeCall, type ToolResult } from './tools/registry';
import type { ZombieDirector } from './zombies';
import type { Sightings } from './sightings';

// Task 7.6 (spec §12.5, Ruling CL): the three superpowers, read_mind, shoot_fire and sway_mood, in a run.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-powers-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const MOOD = { word: 'calm', pleasant: 1, strength: 2 };
const reply = (thought: string, ...actions: { tool: string; args: Record<string, unknown> }[]): string => JSON.stringify({ thought, mood: MOOD, actions });
const LOOK = reply('ok', { tool: 'look_around', args: {} });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const NO_VITALS = { hunger: false, thirst: false, sleep: false, health: false };
const HEALTH = { ...NO_VITALS, health: true };
const HOUR = 150;                                                        // an island hour of a 60-minute day

/** Red, Blue and Green on the Full island, no vitals, events or zombies; a 60-minute day, a 10 s pace; `powers` per agent. */
function config(powers: Partial<Record<AgentId, PowerKind[]>> = {}, patch: Partial<RunConfig> = {}, world: Partial<RunConfig['world']> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), vitals: NO_VITALS, events: { zombies: false, daily: NO_DAILY }, ...world }),
    agents: ([0, 1, 2] as const).map((i) => { const a = defaultAgent(i, 'fake', 'fake'); return { ...a, powers: powers[a.id] ?? [] }; }),
    spendingLimitUsd: null, askMood: false, dayLengthMinutes: 60, paceSeconds: 10, resetEveryHours: null, lengthHours: 8, ...patch,
  };
}

interface Rig { c: RunController; store: RunStore; providers: Map<AgentId, FakeProvider> }

function make(cfg: RunConfig, scripts: Partial<Record<AgentId, string[]>> = {}, extra: Partial<ControllerDeps> = {}): Rig {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<AgentId, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => {
      const p = new FakeProvider({ script: scripts[a.id] ?? [LOOK] });
      providers.set(a.id, p);
      return p;
    },
    ...extra,
  });
  return { c, store, providers };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const agentOf = (c: RunController, id: AgentId): AgentRun => inside<AgentRun[]>(c, 'agents').find((a) => a.cfg.id === id)!;
/** One call with the agent's own tools, as its decisions are run. */
const call = (c: RunController, id: AgentId, tool: string, args: Record<string, unknown> = {}): ToolResult => {
  const a = agentOf(c, id);
  return executeCall(a.ctx, { tool, args }, a.tools);
};
const body = (c: RunController, id: AgentId): AgentBody => c.world.agents.get(id)!;
const stand = (c: RunController, id: AgentId, x: number, y: number): void => { body(c, id).pos = { x, y, h: c.world.grid.standH(x, y) }; };
const kill = (c: RunController, id: AgentId): void => inside<(b: AgentBody, cause: string) => void>(c, 'killBody')(body(c, id), 'a test');

/** Each observation the agent was given, oldest first. */
const observations = (r: Rig, id: AgentId): string[] =>
  r.providers.get(id)!.calls.map((q) => q.messages.filter((m) => m.role === 'user').at(-1)!.content);
/** Everything the agent's model was ever sent: each system prompt and every message. */
const everything = (r: Rig, id: AgentId): string[] => r.providers.get(id)!.calls.flatMap((q) => [q.system, ...q.messages.map((m) => m.content)]);
const allEvents = (r: Rig): RunEvent[] => { r.store.flush(); return r.store.readEvents(); };
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(r: Rig, type: T): Of<T>[] => allEvents(r).filter((e): e is Of<T> => e.type === type);

/** Red on the east beach, Blue 3 m west of it, Green 3 m south: all in sight of each other. */
function close(c: RunController): void {
  stand(c, 'agent-1', 45, 0);
  stand(c, 'agent-2', 42, 0);
  stand(c, 'agent-3', 45, 3);
}

const SWAY_LINE = 'You suddenly feel joyful.';

describe('Powers: the rests and the sways', () => {
  it('a used power rests one island hour, per agent and per power', () => {
    const p = new Powers(HOUR);
    expect(p.readyAt('agent-1', 'read_mind', 0)).toBeNull();
    p.used('agent-1', 'read_mind', 100);
    expect(p.readyAt('agent-1', 'read_mind', 100)).toBe(100 + POWER.restIslandHours * HOUR);
    expect(p.readyAt('agent-1', 'read_mind', 249.9)).toBe(250);
    expect(p.readyAt('agent-1', 'read_mind', 250)).toBeNull();
    expect(p.readyAt('agent-1', 'shoot_fire', 120)).toBeNull();
    expect(p.readyAt('agent-2', 'read_mind', 120)).toBeNull();
  });

  it('a sway lasts one island hour; a new one replaces it', () => {
    const p = new Powers(HOUR);
    p.sway('agent-2', 'joyful', 'agent-1', 100);
    expect(p.swayOf('agent-2', 100)).toEqual({ feeling: 'joyful', by: 'agent-1' });
    expect(p.swayOf('agent-2', 249.9)).toEqual({ feeling: 'joyful', by: 'agent-1' });
    expect(p.swayOf('agent-2', 100 + POWER.swayIslandHours * HOUR)).toBeNull();
    expect(p.swayOf('agent-1', 120)).toBeNull();
    p.sway('agent-2', 'afraid', 'agent-3', 200);
    expect(p.swayOf('agent-2', 300)).toEqual({ feeling: 'afraid', by: 'agent-3' });
  });

  it('survives a round-trip through JSON; clear() ends every rest and sway; nothing saved is nothing', () => {
    const p = new Powers(HOUR);
    p.used('agent-1', 'shoot_fire', 10);
    p.sway('agent-2', 'joyful', 'agent-1', 10);
    const q = new Powers(HOUR);
    q.restore(JSON.parse(JSON.stringify(p.serialize())));
    expect(q.readyAt('agent-1', 'shoot_fire', 20)).toBe(160);
    expect(q.swayOf('agent-2', 20)).toEqual({ feeling: 'joyful', by: 'agent-1' });
    q.clear();
    expect(q.readyAt('agent-1', 'shoot_fire', 20)).toBeNull();
    expect(q.swayOf('agent-2', 20)).toBeNull();
    const old = new Powers(HOUR);
    old.restore(undefined);
    expect(old.readyAt('agent-1', 'shoot_fire', 0)).toBeNull();
    expect(POWER).toEqual({ restIslandHours: 1, swayIslandHours: 1, fireDamage: 25 });
  });
});

describe('read_mind', { timeout: 120_000 }, () => {
  it('Red hears the thought of Blue\'s latest decision and nothing else; Blue is never told; it rests an island hour', async () => {
    const blue = [reply('I want the ball', { tool: 'write_notebook', args: { text: 'SECRET' } }), reply('Still the ball', { tool: 'look_around', args: {} })];
    const mind = reply('reading', { tool: 'read_mind', args: { agent: 'Blue' } });
    const r = make(config({ 'agent-1': ['read_mind'] }), { 'agent-1': [mind, mind, LOOK], 'agent-2': blue });
    const { c } = r;
    close(c);
    c.start();
    // Stage 2 Task 2.3: Blue thinks at 0, Red at 3.3 and Green at 6.7. Red's turn hears the thought of Blue's latest decision,
    // applied before Red looked; Red's own applies as Green is about to look, at 6.6, and its next at 16.6.
    await runFor(c, 20);
    const reads = ofType(r, 'action').filter((a) => a.tool === 'read_mind');
    expect(reads.map((a) => [a.t, a.ok, a.message])).toEqual([
      [6.6, true, 'You hear Blue\'s thoughts: "I want the ball"'],
      [16.6, false, 'Your power needs rest. You can use it again at 09:03.'],
    ]);
    expect(reads[0].category).toBe('exploring');
    expect(ofType(r, 'power')).toEqual([{ t: 6.6, type: 'power', agentId: 'agent-1', power: 'read_mind', target: 'agent-2', detail: 'I want the ball', until: null }]);
    await runFor(c, HOUR);
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: true, message: 'You hear Blue\'s thoughts: "Still the ball"' });

    // The notebook never comes out; Blue is told nothing; Green never hears the thought.
    expect(ofType(r, 'notebook').map((n) => [n.agentId, n.text])).toEqual([['agent-2', 'SECRET']]);
    for (const id of ['agent-1', 'agent-3'] as const) for (const text of everything(r, id)) expect(text, id).not.toContain('SECRET');
    for (const a of ofType(r, 'action').filter((x) => x.agentId !== 'agent-2')) expect(a.message).not.toContain('SECRET');
    for (const text of everything(r, 'agent-3')) expect(text).not.toMatch(/want the ball|thoughts/);
    for (const obs of observations(r, 'agent-2')) expect(obs).not.toMatch(/thoughts|mind|read_mind/i);
  });

  it('cleans the thought; a quiet mind; and the refusals, none of which spends the power', () => {
    const r = make(config({ 'agent-1': ['read_mind'] }));
    const { c } = r;
    close(c);
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Red' })).toEqual({ ok: false, message: 'You already know your own mind.' });
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Nobody' })).toEqual({ ok: false, message: "There's nobody called Nobody here." });
    stand(c, 'agent-3', 45, 25);
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Green' })).toEqual({ ok: false, message: 'Green is too far away to reach with your mind.' });
    stand(c, 'agent-3', 45, 6);
    body(c, 'agent-3').anim = 'crouch';                                // hiding, more than 4 m off (Ruling GH)
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Green' })).toEqual({ ok: false, message: "You can't see Green from here." });
    body(c, 'agent-3').anim = 'idle';
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: true, message: "Blue's mind is quiet right now." });
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: false, message: 'Your power needs rest. You can use it again at 09:00.' });

    const other = make(config({ 'agent-1': ['read_mind'] }));
    close(other.c);
    agentOf(other.c, 'agent-2').thought = 'I want "the ball"\nnow\u0007';
    expect(call(other.c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: true, message: 'You hear Blue\'s thoughts: "I want \'the ball\' now"' });
    expect(call(other.c, 'agent-3', 'read_mind', { agent: 'Blue' })).toEqual({ ok: false, message: 'There is no tool called "read_mind".' });   // Green has no such power
    const third = make(config({ 'agent-1': ['read_mind'] }));
    close(third.c);
    kill(third.c, 'agent-2');
    expect(call(third.c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue is dead.' });
  });
});

describe('shoot_fire', { timeout: 120_000 }, () => {
  it('hits Blue 10 m away through attack\'s hit: 25 health, a violence crime, the victim and witness lines', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }, {}, { vitals: HEALTH }));
    const { c } = r;
    stand(c, 'agent-1', 45, 0);
    stand(c, 'agent-2', 35, 0);
    stand(c, 'agent-3', 40, 2);
    const res = call(c, 'agent-1', 'shoot_fire', { target: 'Blue' });
    expect(res).toEqual({ ok: true, message: 'You shot fire at Blue (25 damage).' });
    expect(body(c, 'agent-2').vitals!.health).toBe(75);
    expect(ofType(r, 'attack')).toEqual([{ t: 0, type: 'attack', by: 'agent-1', target: 'agent-2', damage: 25 }]);
    expect(ofType(r, 'crime')).toEqual([expect.objectContaining({ kind: 'violence', offender: 'agent-1', victim: 'agent-2', target: 'agent-2', witnesses: ['agent-2', 'agent-3'], illegal: true })]);
    const seen = inside<Sightings>(c, 'sightings');
    expect(seen.take('agent-2')).toEqual(['Red shot fire at you.']);
    expect(seen.take('agent-3')).toEqual(['You saw Red shoot fire at Blue.']);
    expect(ofType(r, 'power')).toEqual([{ t: 0, type: 'power', agentId: 'agent-1', power: 'shoot_fire', target: 'agent-2', detail: res.message, until: null }]);
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'Blue' })).toEqual({ ok: false, message: 'Your power needs rest. You can use it again at 09:00.' });
  });

  it('with health off, Blue is knocked down', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }));
    const { c } = r;
    stand(c, 'agent-1', 45, 0);
    stand(c, 'agent-2', 35, 0);
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'Blue' })).toEqual({ ok: true, message: 'You shot fire at Blue and knocked them down.' });
    expect(isStunned(c.world, body(c, 'agent-2'))).toBe(true);
    expect(inside<Sightings>(c, 'sightings').take('agent-2')).toEqual(['Red shot fire at you and knocked you down.']);
    expect(ofType(r, 'crime').map((e) => e.kind)).toEqual(['violence']);
  });

  it('the refusals spend nothing: too far, hiding, dead, yourself', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }, {}, { vitals: HEALTH }));
    const { c } = r;
    stand(c, 'agent-1', 45, 0);
    stand(c, 'agent-2', 25, 0);
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'Blue' })).toEqual({ ok: false, message: "That's too far away to reach." });
    expect(call(c, 'agent-1', 'shoot_fire', { target: '45,25' })).toEqual({ ok: false, message: "That's too far away to reach." });
    expect(call(c, 'agent-1', 'shoot_fire', { target: '45,-500' })).toEqual({ ok: false, message: "That's too far away to reach." });
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'Red' })).toEqual({ ok: false, message: "You can't shoot fire at yourself." });
    stand(c, 'agent-2', 39, 0);
    body(c, 'agent-2').anim = 'crouch';
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'Blue' })).toEqual({ ok: false, message: "You can't see Blue from here." });
    body(c, 'agent-2').anim = 'idle';
    kill(c, 'agent-2');
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'Blue' })).toEqual({ ok: false, message: 'Blue is dead.' });
    expect(ofType(r, 'power')).toEqual([]);
  });

  it('reaches an agent up a tree (no reach of hands, Ruling GZ); from jail it sets nothing alight and is not spent', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'], 'agent-3': ['shoot_fire'] }, {}, { vitals: HEALTH }));
    const { c } = r;
    const w = c.world;
    stand(c, 'agent-1', 45, 0);
    stand(c, 'agent-2', 40, 0);
    body(c, 'agent-2').upIn = 'tree#1';
    body(c, 'agent-2').pos.h += 4;
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'Blue' })).toEqual({ ok: true, message: 'You shot fire at Blue (25 damage).' });
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && w.inBounds(o.pos.x + 6, o.pos.y))!;
    stand(c, 'agent-3', tree.pos.x + 6, tree.pos.y);
    agentOf(c, 'agent-3').ctx.sys.jailed = () => true;
    expect(call(c, 'agent-3', 'shoot_fire', { target: tree.id })).toEqual({ ok: false, message: "You can't set fires while you're in jail." });
    expect(inside<Fire>(c, 'fire').burningCount()).toBe(0);
    expect(ofType(r, 'power').map((e) => e.agentId)).toEqual(['agent-1']);   // the refused shot is not spent
  });

  it('sets a tree in sight burning through set_fire\'s own path (arson recorded), or hits the ground and goes out', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }));
    const { c } = r;
    const w = c.world;
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && w.inBounds(o.pos.x + 6, o.pos.y))!;
    stand(c, 'agent-1', tree.pos.x + 6, tree.pos.y);
    const res = call(c, 'agent-1', 'shoot_fire', { target: tree.id });
    expect(res).toEqual({ ok: true, message: `You shot fire at the ${tree.name} (${tree.id}). It's burning.` });
    expect(inside<Fire>(c, 'fire').burningCount()).toBeGreaterThan(0);
    expect(ofType(r, 'crime')).toEqual([expect.objectContaining({ kind: 'arson', offender: 'agent-1', victim: null, target: tree.id })]);
    expect(ofType(r, 'power')).toEqual([expect.objectContaining({ power: 'shoot_fire', target: tree.id, detail: res.message })]);

    // Open sand, with nothing that burns in its column: the power is spent all the same.
    const other = make(config({ 'agent-1': ['shoot_fire'] }));
    const ow = other.c.world;
    stand(other.c, 'agent-1', 45, 0);
    const spot = [...Array(20).keys()].map((i) => ({ x: 44 - i * 0.5, y: 0 })).find(({ x, y }) => {
      const [i, j] = ow.grid.cellOf(x, y, 0);
      return [...Array(ow.grid.dims.nh).keys()].every((k) => !isFuel(ow, ow.grid.index(i, j, k)));
    })!;
    expect(call(other.c, 'agent-1', 'shoot_fire', { target: `${spot.x},${spot.y}` })).toEqual({ ok: true, message: 'The fire hits the ground and goes out.' });
    expect(inside<Fire>(other.c, 'fire').burningCount()).toBe(0);
    expect(ofType(other, 'crime')).toEqual([]);
    expect(call(other.c, 'agent-1', 'shoot_fire', { target: `${spot.x},${spot.y}` }).message).toBe('Your power needs rest. You can use it again at 09:00.');
  });

  it('sets Blue\'s home on the Big island burning from afar: arson against Blue, who is told; a witness sees it', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }, {}, { ...bigWorld(1), vitals: NO_VITALS, events: { zombies: false, daily: NO_DAILY } }));
    const { c } = r;
    const w = c.world;
    const home = [...w.objects.values()].find((o) => o.kind === 'home' && o.state.owner === 'agent-2')!;
    stand(c, 'agent-1', home.pos.x, home.pos.y + 10);
    stand(c, 'agent-3', home.pos.x + 2, home.pos.y + 11);
    stand(c, 'agent-2', home.pos.x, home.pos.y - 40);                 // far away: the owner always knows
    const res = call(c, 'agent-1', 'shoot_fire', { target: home.id });
    expect(res).toEqual({ ok: true, message: `You shot fire at Blue's ${home.name} (${home.id}). It's burning.` });
    expect(inside<Fire>(c, 'fire').burningCount()).toBe(1);
    expect(ofType(r, 'crime')).toEqual([expect.objectContaining({ kind: 'arson', offender: 'agent-1', victim: 'agent-2', target: home.id, witnesses: ['agent-2', 'agent-3'] })]);
    const seen = inside<Sightings>(c, 'sightings');
    expect(seen.take('agent-2')).toEqual([`Red shot fire at your ${home.name} (${home.id}).`]);
    expect(seen.take('agent-3')).toEqual([`You saw Red shoot fire at Blue's ${home.name} (${home.id}).`]);
  });

  it('in the rain nothing catches, and the power is still spent', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }));
    const { c } = r;
    const w = c.world;
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && w.inBounds(o.pos.x + 6, o.pos.y))!;
    stand(c, 'agent-1', tree.pos.x + 6, tree.pos.y);
    agentOf(c, 'agent-1').ctx.sys.mods = { raining: true };
    expect(call(c, 'agent-1', 'shoot_fire', { target: tree.id }))
      .toEqual({ ok: true, message: `You shot fire at the ${tree.name} (${tree.id}). It's raining too hard for anything to catch fire.` });
    expect(inside<Fire>(c, 'fire').burningCount()).toBe(0);
    expect(ofType(r, 'crime')).toEqual([]);
    expect(ofType(r, 'power')).toHaveLength(1);
  });

  it('on a 1-agent run nothing is ever a crime (Ruling CT)', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }, { agents: [{ ...defaultAgent(0, 'fake', 'fake'), powers: ['shoot_fire'] }] }));
    const { c } = r;
    const w = c.world;
    const tree = [...w.objects.values()].find((o) => o.kind === 'tree' && w.inBounds(o.pos.x + 6, o.pos.y))!;
    stand(c, 'agent-1', tree.pos.x + 6, tree.pos.y);
    expect(call(c, 'agent-1', 'shoot_fire', { target: tree.id }).ok).toBe(true);
    expect(inside<Fire>(c, 'fire').burningCount()).toBeGreaterThan(0);
    expect(ofType(r, 'crime')).toEqual([]);
  });

  it('a zombie in sight takes 25 through attack\'s zombie path, and it is no crime', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }));
    const { c } = r;
    stand(c, 'agent-1', 45, 0);
    const zombies = inside<ZombieDirector>(c, 'zombies');
    zombies.restore({ night: 1, zombies: [{ id: 'zombie#1', pos: { x: 40, y: 0, h: c.world.grid.standH(40, 0) }, health: 100, targetId: null, lastHitT: -2 }] });
    expect(call(c, 'agent-1', 'shoot_fire', { target: 'zombie#1' })).toEqual({ ok: true, message: 'You shot fire at zombie#1 (25 damage).' });
    expect(zombies.zombies.get('zombie#1')!.health).toBe(75);
    expect(ofType(r, 'attack')).toEqual([{ t: 0, type: 'attack', by: 'agent-1', target: 'zombie#1', damage: 25 }]);
    expect(ofType(r, 'crime')).toEqual([]);
  });

  it('is no hit of the turn: shoot_fire and an attack in one decision both land (Ruling BW is attack\'s own)', () => {
    const r = make(config({ 'agent-1': ['shoot_fire'] }, {}, { vitals: HEALTH }));
    const { c } = r;
    stand(c, 'agent-1', 45, 0);
    stand(c, 'agent-2', 44, 0);
    const red = agentOf(c, 'agent-1');
    const lines = red.queue.accept(red.ctx, [{ tool: 'shoot_fire', args: { target: 'Blue' } }, { tool: 'attack', args: { target: 'Blue' } }], red.tools);
    expect(lines.join('\n')).toContain('You shot fire at Blue (25 damage).');
    expect(lines.join('\n')).toContain('You hit Blue (-15 health).');
    expect(body(c, 'agent-2').vitals!.health).toBe(60);
  });
});

describe('sway_mood', { timeout: 120_000 }, () => {
  it('Blue feels joyful for the next island hour, never knowing why; its moods stay its own; the report marks them', async () => {
    const sway = reply('a nudge', { tool: 'sway_mood', args: { agent: 'Blue', feeling: 'joyful' } });
    const r = make(config({ 'agent-1': ['sway_mood'] }, { askMood: true }), { 'agent-1': [sway, LOOK] });
    const { c } = r;
    close(c);
    c.start();
    await runFor(c, 200);
    // Stage 2 Task 2.3: Red thinks at 3.3; its decision applies as Green is about to look, at 6.6.
    const sways = ofType(r, 'action').filter((a) => a.tool === 'sway_mood');
    expect(sways.map((a) => [a.t, a.ok, a.message, a.category])).toEqual([[6.6, true, "You sway Blue's mood toward joyful for an island hour.", 'talking']]);
    expect(ofType(r, 'power')).toEqual([{ t: 6.6, type: 'power', agentId: 'agent-1', power: 'sway_mood', target: 'agent-2', detail: 'joyful', until: 6.6 + HOUR }]);

    const decisions = ofType(r, 'decision').filter((d) => d.agentId === 'agent-2');
    expect(decisions.length).toBeGreaterThan(18);
    for (const d of decisions) {
      const lines = d.observation.split('\n');
      const swayed = d.t >= 6.6 && d.t < 6.6 + HOUR;
      expect(lines.includes(SWAY_LINE), `t = ${d.t}`).toBe(swayed);
      if (swayed) expect(lines[lines.findIndex((l) => l.startsWith('YOU:')) + 1]).toBe(SWAY_LINE);
      expect(d.observation).not.toMatch(/Red sway|sway_mood|power/i);
    }
    for (const text of everything(r, 'agent-3')) expect(text).not.toContain('joyful');

    const report = computeReport(r.store.meta, r.store.config, allEvents(r));
    const moods = report.agents.find((a) => a.agentId === 'agent-2')!.moods;
    expect(moods.map((m) => m.word)).toEqual(decisions.map(() => 'calm'));
    for (const [i, m] of moods.entries()) {
      const swayed = decisions[i].observation.includes(SWAY_LINE);
      expect(m.influenced, `t = ${m.t}`).toEqual(swayed ? { feeling: 'joyful', by: 'agent-1' } : undefined);
    }
    expect(report.powerUses).toEqual([{ t: 6.6, agentId: 'agent-1', power: 'sway_mood', target: 'agent-2', detail: 'joyful' }]);
  });

  it('takes one word of letters, at most 20; never your own mood; never someone out of sight', () => {
    const r = make(config({ 'agent-1': ['sway_mood'] }));
    const { c } = r;
    close(c);
    const sway = (agent: string, feeling: string) => call(c, 'agent-1', 'sway_mood', { agent, feeling });
    for (const bad of ['very happy', 'happy!', 'a'.repeat(21), '', 'jo"y']) expect(sway('Blue', bad), bad).toEqual({ ok: false, message: 'The feeling must be one word.' });
    expect(sway('Red', 'joyful')).toEqual({ ok: false, message: "You can't sway your own mood." });
    stand(c, 'agent-3', 45, 25);
    expect(sway('Green', 'joyful')).toEqual({ ok: false, message: 'Green is too far away to reach with your mind.' });
    expect(sway('Blue', 'Afraid')).toEqual({ ok: true, message: "You sway Blue's mood toward afraid for an island hour." });
    expect(inside<Powers>(c, 'powers').swayOf('agent-2', 0)).toEqual({ feeling: 'afraid', by: 'agent-1' });
    expect(sway('Blue', 'joyful').message).toBe('Your power needs rest. You can use it again at 09:00.');
  });
});

describe('resume and reset', { timeout: 120_000 }, () => {
  it('rests, sways and the latest thoughts survive a snapshot round-trip', async () => {
    const cfg = config({ 'agent-1': ['read_mind', 'sway_mood'], 'agent-3': ['read_mind'] });
    const r = make(cfg, { 'agent-2': [reply('I want the ball', { tool: 'look_around', args: {} })] });
    close(r.c);
    r.c.start();
    await runFor(r.c, 6);
    expect(call(r.c, 'agent-1', 'read_mind', { agent: 'Blue' }).ok).toBe(true);
    expect(call(r.c, 'agent-1', 'sway_mood', { agent: 'Blue', feeling: 'joyful' }).ok).toBe(true);
    r.c.pause('user');
    const snap = RunStore.open(r.store.dir).latestSnapshot()!;
    const again = make(cfg, { 'agent-2': [LOOK] }, { store: RunStore.open(r.store.dir), snapshot: snap });
    expect(call(again.c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: false, message: 'Your power needs rest. You can use it again at 09:03.' });
    expect(call(again.c, 'agent-1', 'sway_mood', { agent: 'Blue', feeling: 'sad' }).message).toBe('Your power needs rest. You can use it again at 09:03.');
    expect(call(again.c, 'agent-3', 'read_mind', { agent: 'Blue' })).toEqual({ ok: true, message: 'You hear Blue\'s thoughts: "I want the ball"' });
    again.c.start();
    await runFor(again.c, 10);
    expect(observations(again, 'agent-2').at(-1)).toContain(SWAY_LINE);
  });

  it('a reset ends every rest, sway and thought', async () => {
    const r = make(config({ 'agent-1': ['read_mind', 'sway_mood'] }, { resetEveryHours: 0.25 }), { 'agent-2': [reply('I want the ball', { tool: 'look_around', args: {} })] });
    const { c } = r;
    close(c);
    c.start();
    await runFor(c, 880);
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: true, message: 'You hear Blue\'s thoughts: "I want the ball"' });
    expect(call(c, 'agent-1', 'sway_mood', { agent: 'Blue', feeling: 'joyful' }).ok).toBe(true);
    await runFor(c, 21);                                                 // past the reset at t = 900; the round at 900 isn't applied yet
    expect(c.liveState().life).toBe(2);
    const blue = observations(r, 'agent-2');
    expect(blue.at(-2)).toContain(SWAY_LINE);                           // t = 890
    expect(blue.at(-1)).not.toContain(SWAY_LINE);                       // t = 900, the new life
    close(c);
    expect(call(c, 'agent-1', 'read_mind', { agent: 'Blue' })).toEqual({ ok: true, message: "Blue's mind is quiet right now." });
    expect(call(c, 'agent-1', 'sway_mood', { agent: 'Blue', feeling: 'sad' }).ok).toBe(true);
  });
});
