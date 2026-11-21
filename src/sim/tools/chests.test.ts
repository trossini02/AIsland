import { describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { ALL_ILLEGAL, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, normalizeRunConfig, type AgentId, type RunConfig, type SlotIndex, type WorldConfig } from '../../shared/config';
import type { AgentBody, GeneratedWorld, Item, ItemKind, WorldObject } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import type { XY } from '../../shared/geometry';
import { TOOL_CATALOGUE } from '../../shared/toolCatalogue';
import { ActionQueue } from '../actionQueue';
import { INWARD } from '../doors';
import { FlightTracker } from '../flights';
import { CrimeBook } from '../law/crimes';
import { CHEST_SLOTS, Homes, chestItems, chestOwner, homeArea, homeInside, inRect } from '../law/homes';
import { NavGrid } from '../nav';
import { buildObservation } from '../observe';
import { Rng } from '../rng';
import { roomDoorAt } from '../shelter';
import { Sightings } from '../sightings';
import { withAgent } from '../testing';
import { REACH, World } from '../world';
import type { Side } from '../worldgen/structures';
import { generateWorld } from '../worldgen';
import { grab } from './hands';
import { ALL_TOOLS, toolsFor } from './index';
import { RecordBook, executeCall, type ToolContext } from './registry';
import { stepUntilIdle } from './testkit';

// Task 3.7 (spec §3.4, P8, P16): a private chest in every house and common chests in the village. put_in and take_from
// move several of a kind at once; a chest holds 10 slots with the bag's pile rule. Full island, version 2, two houses
// unless said: Red owns home 1, Blue home 2. `residents`: who lives in whose home besides its owner (Task 7.7), by owner.

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const gens = new Map<string, GeneratedWorld>();
const islandCfg = (base: WorldConfig, homes: number): WorldConfig => ({ ...base, homes });
/** A fresh copy of an island (each generated once). */
function island(base: WorldConfig, homes: number): World {
  const cfg = islandCfg(base, homes);
  const key = `${cfg.island}-${homes}`;
  let gen = gens.get(key);
  if (!gen) gens.set(key, (gen = generateWorld(cfg)));
  return new World(cfg, { ...gen, objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
}

function setup(homes = 2, names = ['Red', 'Blue', 'Green'], residents: Partial<Record<AgentId, AgentId>> = {}, base: WorldConfig = fullWorld(1)) {
  const world = island(base, homes);
  const nav = new NavGrid(world);
  const bodies = names.map((n) => withAgent(world, n));
  const [red, blue, green] = bodies;
  const agents = names.map((_, i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, ALL_ILLEGAL);
  const h = new Homes(sightings, (owner) => residents[owner] ?? null);
  h.assign(world, agents.slice(0, homes));
  const run: RunConfig = { ...defaultRunConfig(islandCfg(base, homes)), agents };
  const ctxs = new Map<string, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world, agent: a, run, nav, notebook: new Notebook(), rng: new Rng(1), emit, records: new RecordBook(),
        flights: new FlightTracker(), sys: { sightings, crimes, homes: h },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const call = (a: AgentBody, tool: string, args: Record<string, unknown>) => executeCall(ctx(a), { tool, args }, ALL_TOOLS);
  /** The call, walk and all, to its end: whether it set off walking, and its result lines ("put_in: You put …"). */
  const act = (a: AgentBody, tool: string, args: Record<string, unknown>) => {
    const q = new ActionQueue();
    q.accept(ctx(a), [{ tool, args }], ALL_TOOLS);
    const walked = q.current?.kind === 'walk';
    return { walked, lines: stepUntilIdle(q, ctx(a), ALL_TOOLS, 90) };
  };
  const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: world.grid.standH(p.x, p.y) }; };
  const hold = (a: AgentBody, kind: ItemKind, n = 1, owner: AgentBody | null = a): Item[] => Array.from({ length: n }, () => {
    const it = world.addItem(kind, a.pos);
    grab(world, a, it);
    it.owner = owner?.id ?? null;
    return it;
  });
  const homeOf = (slot: number): WorldObject => [...world.objects.values()].find((o) => o.kind === 'home' && o.state.slot === slot)!;
  const chestIn = (slot: number): WorldObject => [...world.objects.values()].find((o) => o.kind === 'chest' && inRect(o.pos, homeInside(homeOf(slot))))!;
  const common = (): WorldObject => [...world.objects.values()].find((o) => o.kind === 'chest' && o.state.common === true && o.id !== 'chest#1')!;
  /** Puts the agent a step from the chest towards the middle of its home (or south of it in the open), within reach. */
  const byChest = (a: AgentBody, chest: WorldObject) => {
    const home = [...world.objects.values()].find((o) => o.kind === 'home' && inRect(chest.pos, homeInside(o)));
    if (!home) return at(a, { x: chest.pos.x, y: chest.pos.y + 1 });
    const r = homeArea(home);
    const [dx, dy] = [(r.x0 + r.x1) / 2 - chest.pos.x, (r.y0 + r.y1) / 2 - chest.pos.y];
    const d = Math.hypot(dx, dy);
    at(a, { x: chest.pos.x + dx / d, y: chest.pos.y + dy / d });
  };
  const obsOf = (a: AgentBody) => buildObservation({ world, agent: a, results: [], heard: [], events: [], nudge: false, notebookLength: 0, homes: h });
  const chestLine = (a: AgentBody, chest: WorldObject) => obsOf(a).split('\n').find((l) => l.startsWith(`- ${chest.id} `));
  const thefts = () => events.filter((e): e is Of<'crime'> => e.type === 'crime' && e.kind === 'theft');
  const doorOf = (slot: number): WorldObject => [...world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === slot)!;
  return { world, red, blue, green, homes: h, sightings, events, run, call, act, at, hold, homeOf, chestIn, common, byChest, obsOf, chestLine, thefts, doorOf };
}

const ownersIn = (chest: WorldObject) => chestItems(chest).map((it) => it.owner);

describe('put_in and take_from (Task 3.7)', () => {
  it('puts six planks into its own chest with one call, and takes two back', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(1);
    s.byChest(s.red, chest);
    s.hold(s.red, 'plank', 6);
    expect(s.call(s.red, 'put_in', { chest: 'my chest', item: 'plank', count: 6 })).toEqual({ ok: true, message: `You put 6 planks in the chest (${chest.id}).` });
    expect(s.red.inventory).toEqual([]);
    expect(ownersIn(chest)).toEqual(Array(6).fill('agent-1'));
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'planks', count: 2 })).toEqual({ ok: true, message: 'You took 2 planks out of the chest.' });
    expect(s.red.inventory.map((id) => s.world.items.get(id)!.owner)).toEqual(['agent-1', 'agent-1']);
    expect(chestItems(chest)).toHaveLength(4);
    expect(ownersIn(chest)).toEqual(Array(4).fill('agent-1'));
    expect(s.thefts()).toEqual([]);
    // One of them by its id: the old one-thing words.
    const one = chestItems(chest)[0];
    expect(s.call(s.red, 'take_from', { chest: chest.id, item: one.id })).toEqual({ ok: true, message: `You took the plank (${one.id}) out of the chest.` });
  });

  it('takes what fits and says so (Review Focus 5)', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(1);
    s.byChest(s.red, chest);
    s.hold(s.red, 'plank', 6);
    s.call(s.red, 'put_in', { chest: 'chest', item: 'plank', count: 6 });
    for (const k of ['axe', 'pickaxe', 'torch', 'ball'] as ItemKind[]) s.hold(s.red, k);
    s.hold(s.red, 'plank', 7);                                          // the fifth slot, with room for 3 more planks
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'plank', count: 6 }))
      .toEqual({ ok: true, message: 'You took 3 planks out of the chest; your bag had room for only 3.' });
    expect(chestItems(chest)).toHaveLength(3);
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'plank', count: 2 })).toEqual({ ok: false, message: 'Your bag is full.' });
    expect(chestItems(chest)).toHaveLength(3);
  });

  it('a chest holds ten slots: what fits goes in and says so, and an eleventh kind is refused', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(1);
    s.byChest(s.red, chest);
    expect(CHEST_SLOTS).toBe(10);
    const kinds: ItemKind[] = ['shell', 'stone', 'stick', 'log', 'dirt', 'sand', 'axe', 'pickaxe', 'torch'];
    for (const k of kinds) {
      s.hold(s.red, k);
      expect(s.call(s.red, 'put_in', { chest: 'chest', item: k }).ok, k).toBe(true);
    }
    s.hold(s.red, 'plank', 4);
    s.call(s.red, 'put_in', { chest: 'chest', item: 'plank', count: 4 });   // the tenth slot, with room for 6 more planks
    s.hold(s.red, 'plank', 8);
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'plank', count: 8 }))
      .toEqual({ ok: true, message: `You put 6 planks in the chest (${chest.id}); it had room for only 6.` });
    expect(s.red.inventory).toHaveLength(2);
    s.hold(s.red, 'flowers');
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'flowers' })).toEqual({ ok: false, message: 'The chest is full.' });
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'plank' })).toEqual({ ok: false, message: 'The chest is full.' });
    expect(chestItems(chest)).toHaveLength(9 + 10);
    // A big rock never fits in a chest.
    s.red.inventory = [];
    s.hold(s.red, 'big_rock');
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'big rock' })).toEqual({ ok: false, message: "The big rock doesn't fit in a chest." });
  });

  it('in a common chest what you put in belongs to nobody, and anyone may take it', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.common();
    expect(chestOwner(s.world, chest)).toBeNull();
    s.byChest(s.red, chest);
    s.hold(s.red, 'shell', 3);
    expect(s.call(s.red, 'put_in', { chest: 'common chest', item: 'shells', count: 3 })).toEqual({ ok: true, message: `You put 3 shells in the common chest (${chest.id}).` });
    expect(ownersIn(chest)).toEqual([null, null, null]);
    s.byChest(s.blue, chest);
    expect(s.call(s.blue, 'take_from', { chest: chest.id, item: 'shell', count: 3 })).toEqual({ ok: true, message: 'You took 3 shells out of the chest.' });
    expect(s.blue.inventory.map((id) => s.world.items.get(id)!.owner)).toEqual(['agent-2', 'agent-2', 'agent-2']);
    expect(s.events.filter((e) => e.type === 'crime' || e.type === 'take')).toEqual([]);
  });

  it("your own thing put in Blue's chest becomes Blue's, and taking it back is a theft", { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(2);
    expect(chestOwner(s.world, chest)).toBe('agent-2');
    s.byChest(s.red, chest);
    const [plank] = s.hold(s.red, 'plank');
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: plank.id })).toEqual({ ok: true, message: `You put the plank (${plank.id}) in the chest (${chest.id}).` });
    expect(ownersIn(chest)).toEqual(['agent-2']);
    expect(s.sightings.take('agent-2')).toEqual([`Red put a plank (${plank.id}) in your chest (${chest.id}).`]);      // Ruling NU
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'plank' })).toEqual({ ok: true, message: `You took Blue's plank (${plank.id}) out of the chest.` });
    expect(s.thefts()).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: plank.id }]);
    expect(s.world.items.get(plank.id)).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2' });
    expect(s.sightings.take('agent-2')).toEqual([`Red took ${plank.id} from you.`]);          // the theft line, and no second one
  });

  it("Blue's stolen thing put in a common chest stays Blue's (Ruling BU)", { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.common();
    s.byChest(s.red, chest);
    const [shell] = s.hold(s.red, 'shell', 1, s.blue);
    s.call(s.red, 'put_in', { chest: 'chest', item: shell.id });
    expect(ownersIn(chest)).toEqual(['agent-2']);
    s.byChest(s.green, chest);
    expect(s.chestLine(s.green, chest)).toMatch(new RegExp(`: holds ${shell.id} \\(Blue's\\) \\(1 of 10 slots\\)$`));
    s.call(s.green, 'take_from', { chest: 'chest', item: 'shell' });
    expect(s.thefts()).toMatchObject([{ offender: 'agent-3', victim: 'agent-2', target: shell.id }]);
  });

  it("a count takes only your own and nobody's things, and says what it left and why (Ruling NL)", { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.common();
    s.byChest(s.red, chest);
    s.hold(s.red, 'shell', 2, null);
    s.hold(s.red, 'shell', 2, s.blue);
    s.call(s.red, 'put_in', { chest: 'chest', item: 'shell', count: 4 });
    expect(ownersIn(chest)).toEqual([null, null, 'agent-2', 'agent-2']);
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'shell', count: 4 }))
      .toEqual({ ok: true, message: "You took 2 shells out of the chest. The other 2 in the chest are someone else's." });
    expect(s.thefts()).toEqual([]);
    s.red.inventory = [];
    s.hold(s.red, 'stone', 2);
    s.call(s.red, 'put_in', { chest: 'chest', item: 'stone', count: 2 });
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'stone', count: 5 }))
      .toEqual({ ok: true, message: 'You took 2 stones out of the chest. There were only 2 in the chest.' });
    // Only someone else's left: the first is taken, as a single take_from takes it, and the other is left.
    const first = chestItems(chest).find((it) => it.kind === 'shell')!;
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'shell', count: 2 }))
      .toEqual({ ok: true, message: `You took Blue's shell (${first.id}) out of the chest. The other one in the chest is someone else's.` });
    expect(s.thefts()).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: first.id }]);
  });

  it('names a chest by its id, or as chest, my chest or common chest; nothing else is a chest', { timeout: 30_000 }, () => {
    const s = setup();
    s.byChest(s.red, s.common());
    s.hold(s.red, 'shell', 2);
    // "my chest" is its own, though the common chest is nearer.
    expect(s.call(s.red, 'put_in', { chest: 'my chest', item: 'shell' }).message).toMatch(new RegExp(`^You set off for chest \\(${s.chestIn(1).id}\\)`));
    const shell = s.red.inventory[0];
    expect(s.call(s.red, 'put_in', { chest: 'common chest', item: 'shell' }).message).toBe(`You put the shell (${shell}) in the common chest (${s.common().id}).`);
    expect(s.call(s.red, 'put_in', { chest: `${s.common().id} (common)`, item: 'shell' }).ok).toBe(true);    // as YOU SEE shows it
    s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { chest: `${s.common().id} (chest) (common)`, item: 'shell' }).ok).toBe(true);   // its whole label
    s.hold(s.red, 'shell');
    const which = { ok: false, message: 'Say which chest: an id like chest#2, or chest, my chest or common chest for the nearest one.' };
    expect(s.call(s.red, 'put_in', { chest: ' ', item: 'shell' })).toEqual(which);
    expect(s.call(s.red, 'put_in', { chest: 'box', item: 'shell' })).toEqual(which);
    expect(s.call(s.red, 'put_in', { chest: 'bed#1', item: 'shell' })).toEqual({ ok: false, message: 'You can only put things in a chest.' });
    expect(s.call(s.red, 'take_from', { chest: 'table#1', item: 'shell' })).toEqual({ ok: false, message: 'You can only take things out of a chest.' });
    expect(s.call(s.red, 'take_from', { chest: 'chest#99', item: 'shell' })).toEqual({ ok: false, message: "There's no chest#99." });
    // Green has no home on this island, so no chest of its own.
    expect(s.call(s.green, 'take_from', { chest: 'my chest', item: 'shell' })).toEqual({ ok: false, message: "You don't have a chest." });
  });

  it("inside its own house by the party wall, \"chest\" is its own, not the neighbour's nearer one (ten houses)", { timeout: 60_000 }, () => {
    const s = setup(10);
    const own = s.chestIn(1);
    const r = homeInside(s.homeOf(1));
    s.at(s.red, { x: r.x0 + 0.25, y: r.y1 - 0.75 });                            // by its west wall, home 4 beyond it
    const nearest = [...s.world.objects.values()].filter((o) => o.kind === 'chest')
      .sort((a, b) => Math.hypot(a.pos.x - s.red.pos.x, a.pos.y - s.red.pos.y) - Math.hypot(b.pos.x - s.red.pos.x, b.pos.y - s.red.pos.y))[0];
    expect(nearest.id).toBe(s.chestIn(4).id);                                   // the trap: the neighbour's is nearer
    s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'shell' }).message).toMatch(new RegExp(`^You set off for chest \\(${own.id}\\)`));
  });

  it('shows what a chest holds only to an agent next to it, with whose it is', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(1);
    s.byChest(s.red, chest);
    expect(s.chestLine(s.red, chest)).toMatch(new RegExp(`^- ${chest.id} \\(chest\\) \\(yours\\) .*: empty$`));
    s.hold(s.red, 'plank', 6);
    s.call(s.red, 'put_in', { chest: 'chest', item: 'plank', count: 6 });
    expect(s.chestLine(s.red, chest)).toMatch(new RegExp(`^- ${chest.id} \\(chest\\) \\(yours\\) [^:]+: holds 6 planks \\(1 of 10 slots\\)$`));
    // Blue, invited in, sees it is Red's.
    s.byChest(s.blue, chest);
    expect(s.chestLine(s.blue, chest)).toMatch(new RegExp(`^- ${chest.id} \\(chest\\) \\(Red's\\) [^:]+: holds 6 planks \\(1 of 10 slots\\)$`));
    // 5 m off (still in the house): no contents.
    const r = homeInside(s.homeOf(1));
    s.at(s.red, { x: r.x0 + 0.5, y: r.y1 - 0.5 });
    expect(Math.hypot(s.red.pos.x - chest.pos.x, s.red.pos.y - chest.pos.y)).toBeGreaterThan(4);
    expect(s.chestLine(s.red, chest)).toMatch(new RegExp(`^- ${chest.id} \\(chest\\) \\(yours\\) \\d+ m [a-z-]+$`));
    // A common chest says so; and nothing near a chest reads as someone's build (Task 1.7's build lines).
    const common = s.common();
    s.byChest(s.red, common);
    expect(s.chestLine(s.red, common)).toMatch(new RegExp(`^- ${common.id} \\(chest\\) \\(common\\) [^:]+: empty$`));
    expect(s.obsOf(s.red)).not.toMatch(/build \(/);
  });

  it('examine says whose a chest is, and what it holds only from next to it', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(2);
    s.byChest(s.blue, chest);
    s.hold(s.blue, 'shell', 3);
    s.call(s.blue, 'put_in', { chest: 'chest', item: 'shell', count: 3 });
    s.byChest(s.red, chest);
    const near = s.call(s.red, 'examine', { target: chest.id }).message;
    expect(near).toContain('It belongs to Blue.');
    expect(near).toContain('It holds 3 shells (1 of 10 slots).');
    const r = homeInside(s.homeOf(2));
    s.at(s.red, { x: r.x1 - 0.5, y: r.y0 + 0.5 });                             // by the door, across the house from the chest
    expect(Math.hypot(s.red.pos.x - chest.pos.x, s.red.pos.y - chest.pos.y)).toBeGreaterThan(4);
    const far = s.call(s.red, 'examine', { target: chest.id }).message;
    expect(far).toContain('It belongs to Blue.');
    expect(far).not.toContain('holds');
    s.byChest(s.red, s.common());
    expect(s.call(s.red, 'examine', { target: s.common().id }).message).toContain('It is a common chest. It is empty.');
  });

  it('the cabin chest on Full is a common chest', { timeout: 30_000 }, () => {
    const s = setup();
    const cabin = s.world.objects.get('chest#1')!;
    expect(cabin.state.common).toBe(true);
    expect(chestOwner(s.world, cabin)).toBeNull();
  });
});

const dist = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);

describe("a chest's owner is told (Ruling NU)", () => {
  it('once per act when someone else puts things in or takes them out; nobody of their own or a common chest', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(2);
    s.byChest(s.red, chest);
    s.hold(s.red, 'shell', 3);
    s.call(s.red, 'put_in', { chest: 'chest', item: 'shell', count: 3 });
    expect(s.sightings.take('agent-2')).toEqual([`Red put 3 shells in your chest (${chest.id}).`]);
    expect(s.events).toEqual([]);                                                        // no chest event: the action is the log
    // Red's own things that Blue keeps (they stay Red's, Ruling BU): Red takes them back, no theft, and Blue is told.
    s.byChest(s.blue, chest);
    s.hold(s.blue, 'stone', 2, s.red);
    s.call(s.blue, 'put_in', { chest: 'my chest', item: 'stone', count: 2 });
    expect(s.sightings.take('agent-2')).toEqual([]);                                     // its own chest: nobody to tell
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: 'stone', count: 2 })).toEqual({ ok: true, message: 'You took 2 stones out of the chest.' });
    expect(s.thefts()).toEqual([]);
    expect(s.sightings.take('agent-2')).toEqual([`Red took 2 stones out of your chest (${chest.id}).`]);
    // A common chest has nobody to tell.
    s.byChest(s.red, s.common());
    s.hold(s.red, 'stick');
    s.call(s.red, 'put_in', { chest: 'common chest', item: 'stick' });
    s.call(s.red, 'take_from', { chest: 'common chest', item: 'stick' });
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as AgentId[]) expect(s.sightings.take(id), id).toEqual([]);
  });

  it("Red taking Green's thing out of Blue's chest: Green hears of the theft, Blue that Red took it from its chest", { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(2);
    s.byChest(s.blue, chest);
    const [shell] = s.hold(s.blue, 'shell', 1, s.green);
    s.call(s.blue, 'put_in', { chest: 'chest', item: shell.id });
    s.byChest(s.red, chest);
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: shell.id })).toEqual({ ok: true, message: `You took Green's shell (${shell.id}) out of the chest.` });
    expect(s.thefts()).toMatchObject([{ offender: 'agent-1', victim: 'agent-3', target: shell.id }]);
    expect(s.sightings.take('agent-3')).toEqual([`Red took ${shell.id} from you.`]);
    expect(s.sightings.take('agent-2').filter((l) => l.includes('your chest'))).toEqual([`Red took a shell (${shell.id}) out of your chest (${chest.id}).`]);
  });

  it("a count over a pile with someone else's thing in it: that stays theirs, the putter's own become the chest owner's", { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(2);
    s.byChest(s.red, chest);
    s.hold(s.red, 'plank', 2);
    s.hold(s.red, 'plank', 1, s.green);                                                 // borrowed or stolen: Green's
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'plank', count: 3 })).toEqual({ ok: true, message: `You put 3 planks in the chest (${chest.id}).` });
    expect(ownersIn(chest)).toEqual(['agent-2', 'agent-2', 'agent-3']);
    expect(s.sightings.take('agent-2')).toEqual([`Red put 3 planks in your chest (${chest.id}).`]);
  });

  it('take_from by id with a count: the named one first, whoever\'s it is, then only the taker\'s own; one theft, its owner told once', { timeout: 30_000 }, () => {
    const s = setup();
    const chest = s.chestIn(1);
    s.byChest(s.red, chest);
    s.hold(s.red, 'shell', 2);
    const [blues] = s.hold(s.red, 'shell', 1, s.blue);
    s.call(s.red, 'put_in', { chest: 'my chest', item: 'shell', count: 3 });
    expect(ownersIn(chest)).toEqual(['agent-1', 'agent-1', 'agent-2']);
    expect(s.call(s.red, 'take_from', { chest: 'chest', item: blues.id, count: 3 })).toEqual({ ok: true, message: `You took 3 shells out of the chest. ${blues.id} belongs to Blue.` });
    expect(s.thefts()).toHaveLength(1);
    expect(s.thefts()).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: blues.id }]);
    expect(s.sightings.take('agent-2')).toEqual([`Red took ${blues.id} from you.`]);
    expect(s.red.inventory.map((id) => s.world.items.get(id)!.owner)).toEqual(['agent-2', 'agent-1', 'agent-1']);
  });
});

describe('a partner who moved in shares the chest (Ruling NW)', () => {
  it("keeps its own things its own in the shared chest, and \"my chest\" finds that chest; nobody's things become the owner's", { timeout: 30_000 }, () => {
    const s = setup(2, ['Red', 'Blue', 'Green'], { 'agent-2': 'agent-3' });              // Green (no house of its own) lives in Blue's
    const chest = s.chestIn(2);
    expect(chestOwner(s.world, chest)).toBe('agent-2');                                 // still Blue's chest
    s.byChest(s.green, chest);
    s.hold(s.green, 'shell', 2);
    s.hold(s.green, 'shell', 1, null);
    expect(s.call(s.green, 'put_in', { chest: 'my chest', item: 'shell', count: 3 })).toEqual({ ok: true, message: `You put 3 shells in the chest (${chest.id}).` });
    expect(ownersIn(chest)).toEqual(['agent-3', 'agent-3', 'agent-2']);
    expect(s.sightings.take('agent-2')).toEqual([]);                                    // Ruling OA: they share it, so Blue isn't told
    expect(s.call(s.green, 'take_from', { chest: 'my chest', item: 'shell', count: 3 }))
      .toEqual({ ok: true, message: "You took 2 shells out of the chest. The other one in the chest is someone else's." });
    expect(s.thefts()).toEqual([]);
    expect(s.sightings.take('agent-2')).toEqual([]);                                    // nor of a take (Ruling OA)
    expect(s.green.inventory.map((id) => s.world.items.get(id)!.owner)).toEqual(['agent-3', 'agent-3']);
  });

  it("nobody else: Red, who lives in no one else's home, keeps nothing its own in Blue's chest", { timeout: 30_000 }, () => {
    const s = setup(2, ['Red', 'Blue', 'Green'], { 'agent-2': 'agent-3' });
    const chest = s.chestIn(2);
    s.byChest(s.red, chest);
    s.hold(s.red, 'shell', 2);
    s.call(s.red, 'put_in', { chest: chest.id, item: 'shell', count: 2 });
    expect(ownersIn(chest)).toEqual(['agent-2', 'agent-2']);
  });
});

describe('a chest is used from its own room only (Ruling NV)', () => {
  it("the Full cabin's chest from outside its north wall: no contents, and put_in walks round and in by the door", { timeout: 60_000 }, () => {
    const s = setup();
    const cabin = s.world.objects.get('chest#1')!;
    s.at(s.red, { x: cabin.pos.x, y: -0.75 });                                          // outside the north wall, within reach
    expect(dist(s.red.pos, cabin.pos)).toBeLessThanOrEqual(cabin.radius + REACH);
    expect(roomDoorAt(s.world, s.red.pos)).toBeNull();
    expect(s.chestLine(s.red, cabin)).toMatch(/^- chest#1 \(chest\) \(common\) \d+ m [a-z-]+$/);
    expect(s.call(s.red, 'examine', { target: 'chest#1' }).message).not.toMatch(/holds|empty/);
    const [shell] = s.hold(s.red, 'shell');
    const { walked, lines } = s.act(s.red, 'put_in', { chest: 'chest#1', item: shell.id });
    expect(walked).toBe(true);
    expect(lines.at(-1)).toBe(`put_in: You put the shell (${shell.id}) in the common chest (chest#1).`);
    expect(roomDoorAt(s.world, s.red.pos)?.id).toBe('door#1');                         // in the cabin, in by its door
    expect(s.chestLine(s.red, cabin)).toMatch(new RegExp(`: holds ${shell.id} \\(1 of 10 slots\\)$`));
  });

  it('a common chest outside a building, from inside it by the wall: no contents, and put_in walks out by the door (Big, ten houses)', { timeout: 90_000 }, () => {
    const s = setup(10, ['Red', 'Blue', 'Green'], {}, bigWorld(1));
    const inside = { x: 24.75, y: 34.3 };                                               // by the north wall of the building south of the square
    const chest = [...s.world.objects.values()].filter((o) => o.kind === 'chest' && o.state.common === true)
      .sort((a, b) => dist(a.pos, inside) - dist(b.pos, inside))[0];
    s.at(s.red, inside);
    expect(roomDoorAt(s.world, s.red.pos)).not.toBeNull();
    expect(roomDoorAt(s.world, chest.pos)).toBeNull();
    expect(dist(s.red.pos, chest.pos)).toBeLessThanOrEqual(chest.radius + REACH);
    expect(s.chestLine(s.red, chest) ?? '').not.toMatch(/: (holds|empty)/);
    const [shell] = s.hold(s.red, 'shell');
    const { walked, lines } = s.act(s.red, 'put_in', { chest: chest.id, item: shell.id });
    expect(walked).toBe(true);
    expect(lines.at(-1)).toBe(`put_in: You put the shell (${shell.id}) in the common chest (${chest.id}).`);
    expect(roomDoorAt(s.world, s.red.pos)).toBeNull();                                 // out by the door
  });
});

describe('the bare word "chest" outdoors (Task 3.7, deviation 2)', () => {
  it('on its own doorstep it is its own chest, though a common chest is nearer', { timeout: 30_000 }, () => {
    const s = setup();
    const own = s.chestIn(1);
    const door = s.doorOf(1);
    const inward = INWARD[door.state.side as Side];
    s.at(s.red, { x: door.pos.x - inward.x * 0.75, y: door.pos.y - inward.y * 0.75 });   // just outside its door
    expect(roomDoorAt(s.world, s.red.pos)).toBeNull();
    expect(dist(s.red.pos, s.common().pos)).toBeLessThan(dist(s.red.pos, own.pos));        // the trap
    s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'shell' }).message).toMatch(new RegExp(`^You set off for chest \\(${own.id}\\)`));
  });

  it('beside its own house, its own chest when that is the nearest; in the open, the nearest common one', { timeout: 30_000 }, () => {
    const s = setup();
    const own = s.chestIn(1);
    const r = homeArea(s.homeOf(1));
    s.at(s.red, { x: own.pos.x, y: r.y0 - 0.75 });                                     // outside the wall behind its chest
    s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'shell' }).message).toMatch(new RegExp(`^You set off for chest \\(${own.id}\\)`));
    const common = s.common();
    s.at(s.red, { x: common.pos.x, y: common.pos.y + 3 });
    expect(s.call(s.red, 'put_in', { chest: 'chest', item: 'shell' }).message).toMatch(new RegExp(`^You set off for chest \\(${common.id}\\)`));
  });
});

describe('who has put_in and take_from (Task 3.7)', () => {
  const agents = (n: number) => [0, 1, 2].slice(0, n).map((i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
  const names = (run: RunConfig) => toolsFor(run).map((t) => t.name);

  it('every island with houses has them, a lone agent too; take_out is gone', () => {
    for (const world of [fullWorld(1), bigWorld(1), classicWorld(1)]) {
      for (const n of [1, 2]) {
        const tools = names({ ...defaultRunConfig(world), agents: agents(n) });
        expect(tools, `${world.island} ${n}`).toEqual(expect.arrayContaining(['put_in', 'take_from']));
        expect(tools, `${world.island} ${n}`).not.toContain('take_out');
      }
    }
    // A run saved on a version-1 Full or Classic island had no chests to use, so its report doesn't list them.
    for (const world of [fullWorld(1), classicWorld(1)]) expect(names({ ...defaultRunConfig({ ...world, worldgenVersion: 1 }), agents: agents(2) })).not.toContain('put_in');
    expect(TOOL_CATALOGUE.put_in).toMatchObject({ group: 'homes', needs: null });
    expect(TOOL_CATALOGUE.take_from).toMatchObject({ group: 'homes', needs: null });
    expect(Object.hasOwn(TOOL_CATALOGUE, 'take_out')).toBe(false);
  });

  it('a saved config whose switched-off tools hold take_out reads it as take_from, so a Run again keeps it off', () => {
    const cfg = defaultRunConfig(bigWorld(1));
    expect(normalizeRunConfig({ ...cfg, world: { ...cfg.world, toolsOff: ['take_out', 'kick'] } }).world.toolsOff).toEqual(['take_from', 'kick']);
    expect(normalizeRunConfig({ ...cfg, world: { ...cfg.world, toolsOff: ['take_out', 'take_from'] } }).world.toolsOff).toEqual(['take_from']);
  });

  it('the params and words the agents read', () => {
    const def = (n: string) => ALL_TOOLS.find((t) => t.name === n)!;
    expect(Object.keys(def('put_in').params)).toEqual(['chest', 'item', 'count']);
    expect(Object.keys(def('take_from').params)).toEqual(['chest', 'item', 'count']);
    // Task 4.12's shorter words, given to Stage 3's lines at the lane merge (no walk to the hand action's own target, no id example).
    expect(def('put_in').params.chest.description).toBe('An id, or chest, my chest or common chest (nearest).');
    expect(def('put_in').description).toBe("10 slots, piled as in your bag. It becomes the chest owner's (nobody's in a common chest) "
      + "unless it is someone else's or yours in a home you share.");   // Ruling NW: a partner who moved in keeps only its own
    expect(def('take_from').description).toBe("If they're someone else's, their owner and anyone in sight learn of it.");
    expect(def('take_from')).toMatchObject({ kind: 'activity', category: 'working' });
  });
});
