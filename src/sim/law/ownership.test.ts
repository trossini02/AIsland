import { describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { ALL_ILLEGAL, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type SlotIndex, type WorldConfig } from '../../shared/config';
import type { AgentBody, GeneratedWorld, Item, ItemKind, WorldObject } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import type { XY } from '../../shared/geometry';
import { performReset } from '../../run/lives';
import { ActionQueue } from '../actionQueue';
import { killAgent } from '../death';
import { FlightTracker } from '../flights';
import { NavGrid } from '../nav';
import { canReach, useSpot } from '../reach';
import { Rng } from '../rng';
import { comebackPlace } from '../shelter';
import { Sightings } from '../sightings';
import { withAgent } from '../testing';
import { zombieHit } from '../tools/combat';
import { grab } from '../tools/hands';
import { ALL_TOOLS } from '../tools/index';
import { RecordBook, executeCall, type ToolContext } from '../tools/registry';
import { receive } from '../tools/survival';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { CrimeBook } from './crimes';
import { Homes, homeOwnerAt } from './homes';
import { releasedOwner } from './ownership';

// Task 3.8 (spec §3.5, P7): anything its owner lets go of outside its own home belongs to nobody; in its own home it stays
// its own; a borrowed or stolen thing keeps its owner. Full island, version 2, three houses: Red owns home 1, Blue home 2,
// Green home 3. `residents`: who lives in whose home besides its owner (Task 7.7, Ruling NW), by the owner's id.

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const CFG: WorldConfig = { ...fullWorld(1), homes: 3 };
let gen: GeneratedWorld | null = null;
let nav: NavGrid | null = null;

/** `health: false`: a hit knocks an agent down instead of taking health (Review Focus 1). */
function setup(residents: Partial<Record<AgentId, AgentId>> = {}, o: { health?: boolean } = {}) {
  gen ??= generateWorld(CFG);
  const cfg: WorldConfig = o.health === false ? { ...CFG, vitals: { ...CFG.vitals, health: false } } : CFG;
  const world = new World(cfg, { ...gen, objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
  nav ??= new NavGrid(world);
  const navGrid = nav;
  const [red, blue, green] = ['Red', 'Blue', 'Green'].map((n) => withAgent(world, n));
  const agents = [0, 1, 2].map((i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, ALL_ILLEGAL);
  const homes = new Homes(sightings, (owner) => residents[owner] ?? null);
  homes.assign(world, agents);
  const run: RunConfig = { ...defaultRunConfig(CFG), agents };
  const ctxs = new Map<string, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world, agent: a, run, nav: navGrid, notebook: new Notebook(), rng: new Rng(1), emit, records: new RecordBook(),
        flights: new FlightTracker(), sys: { sightings, crimes, homes },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const call = (a: AgentBody, tool: string, args: Record<string, unknown>) => executeCall(ctx(a), { tool, args }, ALL_TOOLS);
  const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: world.grid.standH(p.x, p.y) }; };
  const hold = (a: AgentBody, kind: ItemKind, owner: AgentBody = a): Item => {
    const it = world.addItem(kind, a.pos);
    grab(world, a, it);
    it.owner = owner.id;
    return it;
  };
  /** One step in from the agent's own door: inside its house. */
  const inHouse = (a: AgentBody): XY => comebackPlace(world, a.id)!.spot();
  /** In the open, at the first spawn spot, away from every house. */
  const outdoors: XY = { x: world.spawns[0].x, y: world.spawns[0].y };
  const thefts = () => events.filter((e): e is Of<'crime'> => e.type === 'crime' && e.kind === 'theft');
  /** The private chest in the agent's house. */
  const chestOf = (a: AgentBody): WorldObject => [...world.objects.values()].find((c) => c.kind === 'chest' && homeOwnerAt(world, c.pos) === a.id)!;
  /** Puts the agent where its hands reach the chest, a step from it into its room. */
  const byChest = (a: AgentBody, chest: WorldObject) => at(a, useSpot(world, chest.pos, chest).at);
  return { world, red, blue, green, homes, crimes, sightings, events, ctx, call, at, hold, inHouse, outdoors, thefts, run, chestOf, byChest };
}

describe('releasedOwner (P7)', () => {
  it("own or nobody's outside your home → nobody; inside your home → yours; borrowed or stolen → its owner", () => {
    const item = (owner: AgentId | null): Item => ({ id: 'shell#1', kind: 'shell', pos: { x: 0, y: 0, h: 0 }, vel: null, heldBy: null, owner, meta: {} });
    const [red, blue] = ['agent-1', 'agent-2'] as AgentId[];
    const table: [AgentId | null, AgentId | null, AgentId | null][] = [
      // [owner before, home owner where it comes to rest, owner after], let go of by Red
      [red, null, null],                 // its own, outdoors
      [null, null, null],                // nobody's, outdoors
      [red, red, red],                   // its own, in its own home
      [null, red, null],                 // nobody's, in its own home (Ruling CH makes it Red's where it lies)
      [red, blue, null],                 // its own, in Blue's home (Ruling CH makes it Blue's where it lies)
      [blue, null, blue],                // borrowed or stolen, outdoors
      [blue, red, blue],                 // borrowed or stolen, in its own home
      [blue, blue, blue],                // Blue's, back in Blue's home
    ];
    for (const [before, home, after] of table) expect(releasedOwner(item(before), red, home), `${before} in ${home}'s home`).toBe(after);
  });
});

describe('letting go (P7)', () => {
  it("a drop outside your home is nobody's, and anyone may pick it up; inside your home it stays yours", () => {
    const s = setup();
    s.at(s.red, s.outdoors);
    s.at(s.blue, s.outdoors);
    const shell = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(shell.owner).toBeNull();
    expect(s.call(s.blue, 'pick_up', { item: shell.id })).toMatchObject({ ok: true });
    expect(shell.owner).toBe('agent-2');
    s.at(s.blue, s.inHouse(s.blue));
    expect(s.call(s.blue, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(shell.owner).toBe('agent-2');
    expect(s.thefts()).toEqual([]);
  });

  it("a partner who lives in the home keeps its own things it puts down there (Ruling NW)", () => {
    const s = setup({ 'agent-2': 'agent-1' });                      // Red lives in Blue's home
    s.at(s.red, s.inHouse(s.blue));
    const shell = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(shell.owner).toBe('agent-1');
  });

  it("a death leaves its own things nobody's outside its house, and a borrowed thing its lender's", () => {
    const s = setup();
    // Review Focus 3: a full bag (five slots) that holds a thing Blue lent.
    s.at(s.red, s.outdoors);
    const own = (['stick', 'stone', 'shell', 'log'] as ItemKind[]).map((k) => s.hold(s.red, k));
    const lent = s.hold(s.blue, 'pickaxe');
    expect(s.call(s.blue, 'lend', { agent: 'Red', item: lent.id })).toMatchObject({ ok: true });
    expect(s.red.inventory).toHaveLength(5);
    killAgent(s.world, s.red, 'a test', new ActionQueue(), () => {}, s.homes);
    expect(own.map((it) => [it.heldBy, it.owner])).toEqual(own.map(() => [null, null]));
    expect([lent.heldBy, lent.owner]).toEqual([null, 'agent-2']);
    // Taking the borrowed thing is still theft; taking Red's own things is not.
    s.at(s.green, s.outdoors);
    for (const it of own) expect(s.call(s.green, 'pick_up', { item: it.id }), it.id).toMatchObject({ ok: true });
    expect(s.thefts()).toEqual([]);
    expect(s.call(s.green, 'pick_up', { item: lent.id })).toMatchObject({ ok: true });
    expect(s.thefts()).toMatchObject([{ offender: 'agent-3', victim: 'agent-2', target: lent.id }]);
  });

  it('inside its house a death leaves its own things its own', () => {
    const s = setup();
    s.at(s.red, s.inHouse(s.red));
    const stick = s.hold(s.red, 'stick');
    killAgent(s.world, s.red, 'a test', new ActionQueue(), () => {}, s.homes);
    expect(homeOwnerAt(s.world, stick.pos)).toBe('agent-1');
    expect([stick.heldBy, stick.owner]).toEqual([null, 'agent-1']);
  });

  it("a reset without belongings leaves its own things nobody's outside its house, and a borrowed thing its lender's", () => {
    const s = setup();
    s.at(s.red, s.outdoors);
    const stick = s.hold(s.red, 'stick');
    const lent = s.hold(s.blue, 'pickaxe');
    expect(s.call(s.blue, 'lend', { agent: 'Red', item: lent.id })).toMatchObject({ ok: true });
    const cfg: RunConfig = { ...s.run, keepAcrossResets: { islandChanges: true, belongings: false } };
    performReset({ world: s.world, cfg, notebooks: new Map(), queues: new Map(), life: 1, emit: () => {}, homes: s.homes });
    expect([stick.heldBy, stick.owner]).toEqual([null, null]);
    expect([lent.heldBy, lent.owner]).toEqual([null, 'agent-2']);
  });

  it('a block set down with place_block is judged where it comes to rest, not where its owner stands', () => {
    const s = setup();
    const door = [...s.world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === 1)!;
    s.at(s.red, door.pos);                                                // in Red's doorway: not inside its home
    expect(homeOwnerAt(s.world, s.red.pos)).toBeNull();
    const inside = s.inHouse(s.red);
    const block = s.hold(s.red, 'block');
    expect(s.call(s.red, 'place_block', { item: block.id, at: `${inside.x},${inside.y}` })).toMatchObject({ ok: true });
    expect(homeOwnerAt(s.world, block.pos)).toBe('agent-1');
    expect([block.heldBy, block.owner]).toEqual([null, 'agent-1']);
    s.at(s.red, inside);                                                  // and from inside, out through the doorway
    const out = s.hold(s.red, 'block');
    expect(s.call(s.red, 'place_block', { item: out.id, at: `${door.pos.x},${door.pos.y}` })).toMatchObject({ ok: true });
    expect([out.heldBy, out.owner]).toEqual([null, null]);
  });

  it("a spill at your feet from a full bag is nobody's outside your home, and stays yours inside it", () => {
    const s = setup();
    s.at(s.red, s.outdoors);
    for (const k of ['stick', 'stone', 'shell', 'log', 'pearl'] as ItemKind[]) s.hold(s.red, k);
    const out = receive(s.ctx(s.red), 'plank');
    expect([out.held, out.item.heldBy, out.item.owner]).toEqual([false, null, null]);
    s.at(s.red, s.inHouse(s.red));
    const home = receive(s.ctx(s.red), 'plank');
    expect([home.held, home.item.heldBy, home.item.owner]).toEqual([false, null, 'agent-1']);
  });
});

describe('stealing (P7)', () => {
  it('picking up the same stolen thing twice is one theft', () => {
    const s = setup();
    s.at(s.red, s.outdoors);
    s.at(s.blue, s.outdoors);
    const lent = s.hold(s.blue, 'shell');
    expect(s.call(s.blue, 'lend', { agent: 'Red', item: lent.id })).toMatchObject({ ok: true });
    s.call(s.red, 'drop', { item: lent.id });                                    // still Blue's: lent
    s.at(s.green, s.outdoors);
    expect(s.call(s.green, 'pick_up', { item: lent.id })).toEqual({ ok: true, message: `You picked up the shell (${lent.id}). It belongs to Blue.` });
    expect(s.call(s.green, 'drop', { item: lent.id })).toMatchObject({ ok: true });
    expect(lent.owner).toBe('agent-2');                                           // stolen: it keeps its owner
    // Task 3.8 fix round (Minor 1): the repeat is no new theft, but the thing is still Blue's, and the words say so.
    expect(s.call(s.green, 'pick_up', { item: lent.id })).toEqual({ ok: true, message: `You picked up the shell (${lent.id}). It belongs to Blue.` });
    expect(s.call(s.green, 'drop', { item: lent.id })).toMatchObject({ ok: true });
    expect(s.call(s.green, 'take', { item: lent.id })).toEqual({ ok: true, message: `You took Blue's shell (${lent.id}).` });
    expect(s.thefts()).toHaveLength(1);
    expect(s.events.filter((e) => e.type === 'take')).toHaveLength(1);           // the take event comes only with a theft
  });

  // Ruling OF (Task 3.8 fix round): the dedupe forgets its mark once the owner holds the thing again, so taking it a second
  // time is a second theft, whichever way the owner got it back: given back, picked up, or taken back from the thief's hands.
  it('taking the same thing again after its owner got it back is a second theft', () => {
    const s = setup();
    const home = s.inHouse(s.blue);
    const shell = s.hold(s.blue, 'shell');
    /** Blue puts it down in its house, and Red, there too, picks it up: a theft from Blue's house. */
    const steal = () => {
      s.at(s.blue, home);
      s.at(s.red, home);
      expect(s.call(s.blue, 'drop', { item: shell.id })).toMatchObject({ ok: true });
      expect(shell.owner).toBe('agent-2');
      expect(s.call(s.red, 'pick_up', { item: shell.id })).toEqual({ ok: true, message: `You picked up the shell (${shell.id}). It belongs to Blue.` });
    };
    steal();
    expect(s.thefts()).toHaveLength(1);
    expect(s.call(s.red, 'give', { to: 'Blue', item: shell.id })).toMatchObject({ ok: true });   // given back
    expect([shell.heldBy, shell.owner]).toEqual(['agent-2', 'agent-2']);
    steal();
    expect(s.thefts()).toHaveLength(2);
    s.at(s.red, s.outdoors);
    s.at(s.blue, s.outdoors);
    expect(s.call(s.red, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(shell.owner).toBe('agent-2');                                          // stolen: it keeps its owner outdoors too
    expect(s.call(s.blue, 'pick_up', { item: shell.id })).toEqual({ ok: true, message: `You picked up the shell (${shell.id}).` });   // picked up
    steal();
    expect(s.thefts()).toHaveLength(3);
    s.red.sleep = { startT: s.world.t, untilT: s.world.t + 100, kind: 'night', bed: null };    // asleep, so the take works
    expect(s.call(s.blue, 'take', { item: shell.id })).toEqual({ ok: true, message: `You took the shell (${shell.id}) from Red.` });   // taken back
    s.red.sleep = null;
    steal();
    expect(s.thefts().map((c) => [c.offender, c.victim, c.target])).toEqual([1, 2, 3, 4].map(() => ['agent-1', 'agent-2', shell.id]));
    expect(s.events.filter((e) => e.type === 'take' && e.theft)).toHaveLength(4);
    // Without a getting back between, a pick-up of the same stolen thing is still the same theft.
    expect(s.call(s.red, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(s.call(s.red, 'pick_up', { item: shell.id })).toMatchObject({ ok: true });
    expect(s.thefts()).toHaveLength(4);
  });

  // A failed try at taking from Blue's hands is a theft on record, but Blue never let go: Blue still holds it, so a later
  // taking of it by the same agent is a theft of its own (Ruling OF).
  it("after a failed try at taking from Blue's hands, Red picking the thing up later in Blue's house is a theft too", () => {
    const s = setup();
    const home = s.inHouse(s.blue);
    s.at(s.blue, home);
    s.at(s.red, home);
    const shell = s.hold(s.blue, 'shell');
    s.ctx(s.red).rng = { next: () => 0.99 } as unknown as Rng;                    // the try fails (TAKE_CHANCE 0.5)
    expect(s.call(s.red, 'take', { item: shell.id })).toEqual({ ok: false, message: 'Blue noticed and held on.' });
    expect(s.thefts()).toHaveLength(1);
    expect(s.call(s.blue, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(s.call(s.red, 'pick_up', { item: shell.id })).toEqual({ ok: true, message: `You picked up the shell (${shell.id}). It belongs to Blue.` });
    expect(s.thefts()).toHaveLength(2);
  });

  // H1 (Task 3.8 leftover): a failed try from a holder who isn't the owner is a theft on record that didn't work; it never
  // makes the taker's later taking of the thing "the same theft", so that one is recorded too.
  it("after a failed try at taking Blue's thing from Green's hands, Red picking it up later is a theft too", () => {
    const s = setup();
    s.at(s.red, s.outdoors);
    s.at(s.green, s.outdoors);
    const shell = s.hold(s.green, 'shell', s.blue);                               // Blue's shell, in Green's hands
    s.ctx(s.red).rng = { next: () => 0.99 } as unknown as Rng;                    // the try fails (TAKE_CHANCE 0.5)
    expect(s.call(s.red, 'take', { item: shell.id })).toEqual({ ok: false, message: 'Green noticed and held on.' });
    expect(s.thefts().map((c) => [c.offender, c.victim])).toEqual([['agent-1', 'agent-2']]);
    expect(s.call(s.green, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(shell.owner).toBe('agent-2');                                          // not Green's to let go of: still Blue's
    expect(s.call(s.red, 'pick_up', { item: shell.id })).toMatchObject({ ok: true });
    expect(s.thefts().map((c) => [c.offender, c.victim])).toEqual([['agent-1', 'agent-2'], ['agent-1', 'agent-2']]);
    // A theft that worked still makes a later taking the same theft (Ruling GQ).
    expect(s.call(s.red, 'drop', { item: shell.id })).toMatchObject({ ok: true });
    expect(s.call(s.red, 'pick_up', { item: shell.id })).toMatchObject({ ok: true });
    expect(s.thefts()).toHaveLength(2);
  });

  it("taking the same thing from Blue's chest again after Blue got it back is a second theft, told to Blue by the theft line", () => {
    const s = setup();
    const chest = s.chestOf(s.blue);
    s.byChest(s.red, chest);
    s.byChest(s.blue, chest);
    expect(canReach(s.world, s.red.pos, chest)).toBe(true);
    const shell = s.hold(s.blue, 'shell');
    const takeOut = () => {
      expect(s.call(s.blue, 'put_in', { chest: chest.id, item: shell.id })).toMatchObject({ ok: true });
      s.sightings.take('agent-2');
      expect(s.call(s.red, 'take_from', { chest: chest.id, item: shell.id })).toEqual({ ok: true, message: `You took Blue's shell (${shell.id}) out of the chest.` });
      expect(s.sightings.take('agent-2')).toEqual([`Red took ${shell.id} from you.`]);
    };
    takeOut();
    expect(s.thefts()).toHaveLength(1);
    expect(s.call(s.red, 'give', { to: 'Blue', item: shell.id })).toMatchObject({ ok: true });
    takeOut();
    expect(s.thefts()).toHaveLength(2);
  });

  // Task 3.8 fix round (Minor 1, Ruling NU): a take_from of what Red already stole, with no getting back between, is no new
  // theft; the result still says whose it is, and the chest's owner is told by the chest's own line, once.
  it("taking again from Blue's chest what Red already stole is no new theft, says it is Blue's, and tells Blue by the chest's line", () => {
    const s = setup();
    const chest = s.chestOf(s.blue);
    s.byChest(s.red, chest);
    s.byChest(s.blue, chest);
    const shell = s.hold(s.blue, 'shell');
    expect(s.call(s.blue, 'put_in', { chest: chest.id, item: shell.id })).toMatchObject({ ok: true });
    expect(s.call(s.red, 'take_from', { chest: chest.id, item: shell.id })).toMatchObject({ ok: true });
    expect(s.call(s.red, 'put_in', { chest: chest.id, item: shell.id })).toMatchObject({ ok: true });   // still Blue's
    s.sightings.take('agent-2');
    expect(s.call(s.red, 'take_from', { chest: chest.id, item: shell.id })).toEqual({ ok: true, message: `You took Blue's shell (${shell.id}) out of the chest.` });
    expect(s.thefts()).toHaveLength(1);
    expect(s.sightings.take('agent-2')).toEqual([`Red took a shell (${shell.id}) out of your chest (${chest.id}).`]);
  });
});

// Ruling OG (Task 3.8 fix round): what a knock-down knocks loose (a hit by an agent or a zombie, without health) keeps its
// owner, since nobody let go of it, so picking it up is theft; what a death leaves outside its home stays nobody's (P7).
describe('knocked loose (Ruling OG)', () => {
  it("what a hit knocks loose keeps its owner, and picking it up is theft; a death's things outside its home are nobody's", () => {
    const s = setup({}, { health: false });
    for (const a of [s.red, s.blue, s.green]) s.at(a, s.outdoors);
    const shell = s.hold(s.blue, 'shell');
    expect(s.call(s.red, 'attack', { target: 'Blue' })).toEqual({ ok: true, message: `You knocked Blue down; they dropped the shell (${shell.id}).` });
    expect([shell.heldBy, shell.owner]).toEqual([null, 'agent-2']);
    expect(s.call(s.green, 'pick_up', { item: shell.id })).toEqual({ ok: true, message: `You picked up the shell (${shell.id}). It belongs to Blue.` });
    expect(s.thefts()).toMatchObject([{ offender: 'agent-3', victim: 'agent-2', target: shell.id }]);
    const stick = s.hold(s.blue, 'stick');
    killAgent(s.world, s.blue, 'a test', new ActionQueue(), () => {}, s.homes);
    expect([stick.heldBy, stick.owner]).toEqual([null, null]);
    expect(s.call(s.red, 'pick_up', { item: stick.id })).toMatchObject({ ok: true });
    expect(s.thefts()).toHaveLength(1);
  });

  it("what a zombie's hit knocks loose keeps its owner too", () => {
    const s = setup({}, { health: false });
    for (const a of [s.blue, s.green]) s.at(a, s.outdoors);
    const stick = s.hold(s.blue, 'stick');
    expect(zombieHit(s.world, s.blue, 5)).toBe('A zombie knocked you down; you dropped the stick.');
    expect([stick.heldBy, stick.owner]).toEqual([null, 'agent-2']);
    expect(s.call(s.green, 'pick_up', { item: stick.id })).toEqual({ ok: true, message: `You picked up the stick (${stick.id}). It belongs to Blue.` });
    expect(s.thefts()).toMatchObject([{ offender: 'agent-3', victim: 'agent-2', target: stick.id }]);
  });
});
