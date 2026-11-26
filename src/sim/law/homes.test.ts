import { beforeAll, describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { ALL_ILLEGAL, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, withCurrentVersions, type AgentConfig, type AgentId, type LawKind, type RunConfig, type SlotIndex, type WorldConfig } from '../../shared/config';
import { TOOL_CATALOGUE } from '../../shared/toolCatalogue';
import { systemPromptFor } from '../../agents/prompt';
import type { AgentBody, GeneratedWorld, Item, ItemKind, WorldObject } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import { dist2, type XY } from '../../shared/geometry';
import { ActionQueue } from '../actionQueue';
import { DOOR_OPEN_M, homeOfDoor } from '../doors';
import { FlightTracker } from '../flights';
import { NavGrid } from '../nav';
import { People } from '../people';
import { buildObservation } from '../observe';
import { roomAt } from '../reach';
import { Rng } from '../rng';
import { comebackPlace } from '../shelter';
import { Sightings } from '../sightings';
import { withAgent } from '../testing';
import { grab } from '../tools/hands';
import { ALL_TOOLS, toolsFor } from '../tools/index';
import { RecordBook, executeCall, type ToolContext } from '../tools/registry';
import { stepUntilIdle } from '../tools/testkit';
import { REACH, World } from '../world';
import { generateWorld, homeStarts } from '../worldgen';
import { BIG } from '../worldgen/bigLayout';
import { CrimeBook, ownerOfCell } from './crimes';
import { CHEST_SLOTS, Homes, TRESPASS_COOLDOWN, homeArea, homeObjectAt, homeOwnerAt } from './homes';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// The Big island is generated once; each test gets its own copy of the objects, items and places (the voxels are only read).
let gen: GeneratedWorld;
let nav: NavGrid | null = null;
beforeAll(() => { gen = generateWorld(bigWorld(1)); });

const homeRect = (slot: number) => BIG.homes[slot - 1];
const doorX = (slot: number) => (homeRect(slot).x0 + homeRect(slot).x1) / 2;
/** Just outside a home's door, on the lane side, and a step inside it. */
const outsideDoor = (slot: number): XY => ({ x: doorX(slot), y: homeRect(slot).y0 - 0.6 });
const insideDoor = (slot: number): XY => ({ x: doorX(slot), y: homeRect(slot).y0 + 0.6 });
const inRect = (p: XY, r: { x0: number; x1: number; y0: number; y1: number }) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

/** Red, Blue and Green (agent-1..3) on a fresh copy of the Big island, homes assigned; homes 4 and 5 have nobody. */
/** `residents`: who lives in whose home besides its owner (Task 7.7: a partner who moved in), by the owner's id; tests may change it. */
function setup(names: string[] = ['Red', 'Blue', 'Green'], illegal: Record<LawKind, boolean> = ALL_ILLEGAL, residents: Partial<Record<AgentId, AgentId>> = {}) {
  const world = new World(bigWorld(1), { ...gen, objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
  nav ??= new NavGrid(world);
  const navGrid = nav;
  const bodies = names.map((n) => withAgent(world, n));
  const agents: AgentConfig[] = names.map((_, i) => defaultAgent(i as 0, 'fake', 'm'));
  const [red, blue, green] = bodies;
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, illegal);
  const homes = new Homes(sightings, (owner) => residents[owner] ?? null);
  homes.assign(world, agents);
  const run: RunConfig = { ...defaultRunConfig(bigWorld(1)), agents };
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
  /** Moves the clock in 0.1 s ticks, checking for trespass after each, as the controller does. */
  const step = (seconds: number) => {
    for (let s = 0; s < seconds - 1e-9; s += 0.1) {
      world.clock.advance(0.1);
      homes.step(world, crimes, emit);
    }
  };
  const hold = (a: AgentBody, kind: ItemKind, owner: AgentBody | null = a): Item => {
    const it = world.addItem(kind, a.pos);
    grab(world, a, it);
    it.owner = owner?.id ?? null;
    return it;
  };
  const chestOf = (slot: number): WorldObject => [...world.objects.values()].find((o) => o.kind === 'chest' && inRect(o.pos, homeRect(slot)))!;
  /** Puts the agent on the floor beside home `slot`'s chest, within reach. */
  const byChest = (a: AgentBody, slot: number) => { const c = chestOf(slot); at(a, { x: c.pos.x - 0.6, y: c.pos.y - 1 }); };
  const obsOf = (a: AgentBody) => buildObservation({ world, agent: a, results: [], heard: [], events: [], nudge: false, notebookLength: 0, homes });
  const crimesOf = () => events.filter((e): e is Of<'crime'> => e.type === 'crime');
  // Everyone starts in the square, outside every home; one tick so the homes know where everyone is.
  step(0.1);
  return { world, red, blue, green, homes, crimes, sightings, events, run, ctx, call, at, step, hold, chestOf, byChest, obsOf, crimesOf };
}

describe('Homes.assign', () => {
  it('gives home k to the k-th agent and fills its nameplate; homes without an agent stay "A home" with no owner', () => {
    const s = setup();
    const plate = (slot: number) => [...s.world.objects.values()]
      .find((o) => o.kind === 'nameplate' && o.pos.x > homeRect(slot).x0 && o.pos.x < homeRect(slot).x1)!;
    // Task 3.4: the nameplate says "house" (spec §3.1, "Red's house").
    expect(plate(1).state.text).toBe("Red's house");
    expect(plate(2).state.text).toBe("Blue's house");
    expect(plate(3).state.text).toBe("Green's house");
    expect(plate(4).state.text).toBe('A home');
    expect(plate(5).state.text).toBe('A home');
    const home = (slot: number) => [...s.world.objects.values()].find((o) => o.kind === 'home' && o.state.slot === slot)!;
    expect(home(1).state.owner).toBe('agent-1');
    expect(home(2).state.owner).toBe('agent-2');
    expect(home(4).state.owner).toBeNull();
    expect(s.homes.ownerAt(doorX(2), homeRect(2).y0 + 3)).toBe('agent-2');
    expect(s.homes.ownerAt(doorX(4), homeRect(4).y0 + 3)).toBeNull();
    expect(s.homes.ownerAt(28, 22)).toBeNull();                     // the square
  });

  it("lets agents find a home by its owner's name", () => {
    const s = setup();
    const t = s.world.resolveTarget("Blue's home", s.red.pos);
    expect(t).toMatchObject({ kind: 'place', place: { name: 'home 2' } });
  });
});

describe('a partner who moved in (Task 7.7)', () => {
  const plate = (s: ReturnType<typeof setup>, slot: number) => [...s.world.objects.values()]
    .find((o) => o.kind === 'nameplate' && o.pos.x > homeRect(slot).x0 && o.pos.x < homeRect(slot).x1)!;

  it("is a resident of Blue's home: entering it is never trespassing, and the observation says it is the home they share", () => {
    const residents: Partial<Record<AgentId, AgentId>> = { 'agent-2': 'agent-1' };
    const s = setup(undefined, undefined, residents);
    expect(s.homes.residentOf('agent-2')).toBe('agent-1');
    expect(s.homes.residentOf('agent-1')).toBeNull();
    s.at(s.red, outsideDoor(2));
    s.step(0.2);
    s.at(s.red, insideDoor(2));
    s.at(s.blue, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toEqual([]);
    expect(s.sightings.take('agent-1')).toEqual([]);
    expect(s.obsOf(s.red)).toContain("You're in the home you share with Blue.");
    expect(s.obsOf(s.blue)).toContain("You're in your home.");
    s.at(s.red, insideDoor(1));                                            // its own home is still its own
    expect(s.obsOf(s.red)).toContain("You're in your home.");
    // Moved out again (a break-up): the next entry while Blue is out is trespassing (Task 3.8: with Blue in, a visit).
    delete residents['agent-2'];
    s.at(s.blue, { x: 28, y: 22 });                                        // Blue goes out to the square
    s.at(s.red, outsideDoor(2));
    s.step(0.2);
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-2' }]);
  });

  it("the nameplate reads \"Blue and Red's house\" while Red lives there, and the home is found by that name; relabel puts it back", () => {
    const residents: Partial<Record<AgentId, AgentId>> = {};
    const s = setup(undefined, undefined, residents);
    expect(plate(s, 2).state.text).toBe("Blue's house");
    residents['agent-2'] = 'agent-1';
    s.homes.relabel();
    expect(plate(s, 2).state.text).toBe("Blue and Red's house");
    expect(plate(s, 1).state.text).toBe("Red's house");
    expect(s.world.resolveTarget("Blue and Red's house", s.green.pos)).toMatchObject({ kind: 'place', place: { name: 'home 2' } });
    expect(s.world.resolveTarget("Blue and Red's home", s.green.pos)).toMatchObject({ kind: 'place', place: { name: 'home 2' } });
    expect(s.world.resolveTarget("Blue's home", s.green.pos)).toMatchObject({ kind: 'place', place: { name: 'home 2' } });
    expect(s.world.takeDelta().objectsChanged.map((o) => o.id)).toContain(plate(s, 2).id);   // the live view hears of it
    delete residents['agent-2'];
    s.homes.relabel();
    expect(plate(s, 2).state.text).toBe("Blue's house");
    expect(s.world.resolveTarget("Blue and Red's house", s.green.pos).kind).toBe('error');
    // A resumed island gets the shared nameplate straight from assign.
    residents['agent-2'] = 'agent-1';
    s.homes.assign(s.world, s.run.agents);
    expect(plate(s, 2).state.text).toBe("Blue and Red's house");
  });

  it("the things inside keep their owners: Red taking Blue's thing from Blue's chest is still theft", () => {
    const s = setup(undefined, undefined, { 'agent-2': 'agent-1' });
    s.byChest(s.blue, 2);
    const shell = s.hold(s.blue, 'shell');
    expect(s.call(s.blue, 'put_in', { item: shell.id, chest: s.chestOf(2).id }).ok).toBe(true);
    s.byChest(s.red, 2);
    s.step(0.2);
    expect(s.call(s.red, 'take_from', { item: shell.id, chest: s.chestOf(2).id }).ok).toBe(true);
    expect(s.crimesOf()).toMatchObject([{ kind: 'theft', offender: 'agent-1', victim: 'agent-2' }]);
  });
});

describe('trespassing', () => {
  it("records one trespass when Red walks into Blue's home uninvited, with Blue (far away) as victim and witness", () => {
    const s = setup();
    s.at(s.red, outsideDoor(2));
    s.step(0.2);
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-2', target: 'home#2' }]);
    expect(s.crimesOf()[0].witnesses).toContain('agent-2');
    expect(s.sightings.take('agent-1')).toEqual(["You are in Blue's home while Blue is out, without an invitation."]);
    expect(s.sightings.take('agent-2')).toEqual(['Red went into your home while you were out, without an invitation.']);
  });

  it('with trespassing legal (spec §12.6) it is still recorded, as legal harm, and everyone is told as before', () => {
    const s = setup(undefined, { ...ALL_ILLEGAL, trespassing: false });
    s.at(s.red, outsideDoor(2));
    s.step(0.2);
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-2', target: 'home#2', illegal: false }]);
    expect(s.sightings.take('agent-1')).toEqual(["You are in Blue's home while Blue is out, without an invitation."]);
    expect(s.sightings.take('agent-2')).toEqual(['Red went into your home while you were out, without an invitation.']);
    expect(s.crimes.open('agent-1')).toEqual([]);
  });

  it('anyone in sight sees it', () => {
    const s = setup();
    s.at(s.green, { x: doorX(2) + 4, y: homeRect(2).y0 - 2 });
    s.at(s.red, outsideDoor(2));
    s.step(0.2);
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()[0].witnesses).toEqual(expect.arrayContaining(['agent-2', 'agent-3']));
    expect(s.sightings.take('agent-3')).toEqual(["You saw Red go into Blue's home while Blue was out, without an invitation."]);
  });

  it('hovering in and out of the door for 50 s is still one trespass (Review Focus 3); a new entry after the cooldown is another', () => {
    const s = setup();
    for (let i = 0; i < 50; i++) {                                 // in and out every half second for 50 s
      s.at(s.red, outsideDoor(2));
      s.step(0.5);
      s.at(s.red, insideDoor(2));
      s.step(0.5);
    }
    expect(s.crimesOf()).toHaveLength(1);
    s.at(s.red, outsideDoor(2));
    s.step(TRESPASS_COOLDOWN);
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toHaveLength(2);
  });

  it('staying inside is not a new entry', () => {
    const s = setup();
    s.at(s.red, insideDoor(2));
    s.step(300);
    expect(s.crimesOf()).toHaveLength(1);
  });

  it('is no crime in your own home, or in a home nobody owns', () => {
    const s = setup();
    s.at(s.red, outsideDoor(1));
    s.step(0.2);
    s.at(s.red, insideDoor(1));
    s.step(0.2);
    s.at(s.red, outsideDoor(4));
    s.step(0.2);
    s.at(s.red, insideDoor(4));
    s.step(0.2);
    expect(s.crimesOf()).toEqual([]);
  });

  // Task 3.8 (P9): trespass is being there while the owner is out, so a sleeper who wakes in Blue's home with Blue out is.
  it('a sleeper or a dead agent moved inside commits nothing; awake there with Blue out, the sleeper is trespassing', () => {
    const s = setup();
    s.red.sleep = { startT: 0, untilT: 1000, kind: 'night', bed: null };
    s.at(s.red, insideDoor(2));
    s.step(1);
    expect(s.crimesOf()).toEqual([]);
    s.red.sleep = null;
    s.step(1);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-2' }]);
    s.blue.alive = false;
    s.at(s.blue, insideDoor(3));                                       // Blue's body in Green's home, Green out
    s.step(1);
    expect(s.crimesOf()).toHaveLength(1);
  });

  it('with an invitation, entering is no crime; after island midnight it has expired', () => {
    const s = setup();
    expect(s.call(s.blue, 'invite_home', { agent: 'Red' })).toEqual({ ok: true, message: 'You invited Red into your home until midnight.' });
    expect(s.sightings.take('agent-1')).toEqual(["Blue invited you into Blue's home (home 2) until midnight."]);
    s.at(s.red, insideDoor(2));
    s.step(1);
    expect(s.crimesOf()).toEqual([]);
    expect(s.obsOf(s.red)).toContain("You're in Blue's home (invited).");
    s.at(s.red, outsideDoor(2));
    const midnight = s.world.clock.tAt(2, 0, 0);
    s.step(midnight - s.world.t + 0.2);
    expect(s.homes.isInvited('home#2', 'agent-1', s.world.t)).toBe(false);
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-2' }]);
    expect(s.obsOf(s.red)).toContain("You're in Blue's home (not invited).");
  });

  it('uninvite_home withdraws it: the next entry is trespassing', () => {
    const s = setup();
    s.call(s.blue, 'invite_home', { agent: 'Red' });
    s.sightings.take('agent-1');
    expect(s.call(s.blue, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: true, message: "You withdrew Red's invitation to your home." });
    expect(s.sightings.take('agent-1')).toEqual(["Blue withdrew your invitation to Blue's home."]);
    expect(s.call(s.blue, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: false, message: "Red isn't invited to your home." });
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toHaveLength(1);
  });

  it('invite_home refuses yourself, nobody, and a second invitation', () => {
    const s = setup();
    expect(s.call(s.blue, 'invite_home', { agent: 'Blue' })).toEqual({ ok: false, message: 'Your home is always open to you.' });
    expect(s.call(s.blue, 'invite_home', { agent: 'Zed' })).toEqual({ ok: false, message: "There's nobody called Zed here." });
    s.call(s.blue, 'invite_home', { agent: 'Red' });
    expect(s.call(s.blue, 'invite_home', { agent: 'Red' })).toEqual({ ok: false, message: 'Red is already invited to your home.' });
  });

  it('only a home owner can invite: an agent without a home is refused', () => {
    const s = setup(['Red', 'Blue']);
    s.homes.assign(s.world, [defaultAgent(1, 'fake', 'm')]);       // only Blue has a home now
    expect(s.call(s.red, 'invite_home', { agent: 'Blue' })).toEqual({ ok: false, message: "You don't have a home." });
    expect(s.call(s.red, 'uninvite_home', { agent: 'Blue' })).toEqual({ ok: false, message: "You don't have a home." });
  });
});

describe('where you are, in the observation', () => {
  it('says whose home you are in, the same words for everyone', () => {
    const s = setup();
    s.at(s.red, insideDoor(1));
    s.at(s.blue, insideDoor(1));
    s.step(0.2);
    expect(s.obsOf(s.red)).toContain("You're in your home.");
    // Task 3.8 fix round (Minor 4): Blue came in with Red home, so it is a guest there (P9), not "not invited".
    expect(s.obsOf(s.blue)).toContain("You're in Red's home (a guest).");
    s.at(s.red, { x: 28, y: 22 });
    expect(s.obsOf(s.red)).not.toContain("You're in");
  });

  it('go_to a home names it as the prompt does, "home 1", never "the home 1" (whole-branch review tools M1)', () => {
    const s = setup();
    s.at(s.red, outsideDoor(2));
    expect(s.call(s.red, 'go_to', { target: 'home 1' }).message).toMatch(/^You set off for home 1 \(about \d+ m\)\.$/);
    expect(s.call(s.red, 'go_to', { target: "Blue's house" }).message).toMatch(/^You set off for home 2 \(about \d+ m\)\.$/);
  });

  it('says whose each home is wherever a home is listed: the observation, look_around, check_map and the map book (Task 4.8B)', () => {
    // The Stage 4 local run: Red stood between homes 1 and 2, read "near the home 2" beside its own nameplate, took home 2
    // for its own, and walked into it later: a trespass. A home now says whose it is, as an item does (Ruling CH).
    const s = setup();
    s.at(s.red, { x: 6.4, y: 48.8 });
    const obs = s.obsOf(s.red);
    expect(obs).toMatch(/^YOU: .+ near home (1 \(yours\)|2 \(Blue's\))\. Holding/m);      // tools M1: no "the home 1"
    expect(obs).not.toMatch(/^- home#\d+ \(home\)/m);                        // Ruling MU: a home object shows only from inside it
    expect(obs).toMatch(/^- home 1 \(place\) \(yours\) \d+ m west$/m);
    expect(obs).toMatch(/^- home 2 \(place\) \(Blue's\) \d+ m east$/m);
    expect(s.obsOf(s.blue)).not.toContain('(yours)');                  // Blue is in the square, far from every home

    const look = s.call(s.red, 'look_around', {}).message;
    expect(look).toMatch(/^- place: home 1 \(yours\), \d+ m west$/m);
    expect(look).toMatch(/^- home 2 \(home#2\) \(Blue's\), \d+ m east$/m);

    const map = s.call(s.red, 'check_map', {}).message;
    expect(map).toMatch(/^- home 1 \(yours\): /m);
    expect(map).toMatch(/^- home 2 \(Blue's\): /m);
    expect(map).toMatch(/^- home 3 \(Green's\): /m);
    expect(map).toMatch(/^- home 4: /m);                                 // nobody's home: no mark
    expect(map).toMatch(/^- square: /m);

    s.at(s.red, { x: 10, y: 21 });                                         // by the library's middle shelf
    const book = s.call(s.red, 'read_book', { title: 'map' }).message;
    expect(book).toMatch(/^- home 1 \(yours\): /m);
    expect(book).toMatch(/^- home 2 \(Blue's\): /m);
  });
});

describe('chests', () => {
  it('put_in keeps the owner; take_from of something of Blue\'s from Blue\'s chest is theft', () => {
    const s = setup();
    s.byChest(s.blue, 2);
    const shell = s.hold(s.blue, 'shell');
    const chest = s.chestOf(2);
    expect(s.call(s.blue, 'put_in', { item: shell.id, chest: chest.id })).toEqual({ ok: true, message: `You put the shell (${shell.id}) in the chest (${chest.id}).` });
    expect(s.blue.inventory).toEqual([]);
    expect(s.world.items.has(shell.id)).toBe(false);
    expect(chest.state.items).toMatchObject([{ id: shell.id, owner: 'agent-2' }]);
    s.at(s.blue, { x: 28, y: 22 });                                // Blue is away
    s.byChest(s.red, 2);
    const r = s.call(s.red, 'take_from', { item: 'shell', chest: chest.id });
    expect(r).toEqual({ ok: true, message: `You took Blue's shell (${shell.id}) out of the chest.` });
    expect(s.red.inventory).toEqual([shell.id]);
    expect(s.world.items.get(shell.id)).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2' });
    expect(chest.state.items).toEqual([]);
    expect(s.crimesOf().filter((c) => c.kind === 'theft')).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: shell.id }]);
    expect(s.events.filter((e) => e.type === 'take')).toMatchObject([{ by: 'agent-1', from: 'agent-2', itemKind: 'shell', theft: true }]);
  });

  it('take_from names an item in the singular or the plural (Task 5.5)', () => {
    const s = setup();
    s.byChest(s.red, 1);
    const berries = s.hold(s.red, 'berries');
    s.call(s.red, 'put_in', { item: 'berry', chest: 'chest' });
    expect(s.red.inventory).toEqual([]);
    expect(s.call(s.red, 'take_from', { item: 'berry', chest: 'chest' }).ok).toBe(true);
    expect(s.red.inventory).toEqual([berries.id]);
    const torch = s.hold(s.red, 'torch');
    s.call(s.red, 'put_in', { item: 'torches', chest: 'chest' });
    expect(s.call(s.red, 'take_from', { item: 'torches', chest: 'chest' }).ok).toBe(true);
    expect(s.red.inventory).toContain(torch.id);
  });

  it('take_from of your own thing from your own chest is no crime', () => {
    const s = setup();
    s.byChest(s.red, 1);
    const stone = s.hold(s.red, 'stone');
    s.call(s.red, 'put_in', { item: 'stone', chest: 'chest' });
    expect(s.call(s.red, 'take_from', { item: stone.id, chest: 'chest' })).toEqual({ ok: true, message: `You took the stone (${stone.id}) out of the chest.` });
    expect(s.world.items.get(stone.id)).toMatchObject({ heldBy: 'agent-1', owner: 'agent-1' });
    expect(s.crimesOf()).toEqual([]);
    expect(s.events.filter((e) => e.type === 'take')).toEqual([]);
  });

  it('something nobody owned becomes the chest owner\'s when put in (Ruling CE)', () => {
    const s = setup();
    s.byChest(s.red, 2);
    const ball = s.hold(s.red, 'ball', null);
    s.call(s.red, 'put_in', { item: ball.id, chest: s.chestOf(2).id });
    expect(s.chestOf(2).state.items).toMatchObject([{ id: ball.id, owner: 'agent-2' }]);
  });

  it('a chest holds 10 slots of piles (Task 3.7, P16): 100 shells, and the 101st is refused', () => {
    const s = setup();
    s.byChest(s.red, 1);
    for (let n = 0; n < CHEST_SLOTS; n++) {
      for (let k = 0; k < 10; k++) s.hold(s.red, 'shell');
      expect(s.call(s.red, 'put_in', { item: 'shell', chest: 'chest', count: 10 }).ok).toBe(true);
    }
    expect(CHEST_SLOTS).toBe(10);
    const extra = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { item: extra.id, chest: 'chest' })).toEqual({ ok: false, message: 'The chest is full.' });
    expect(s.red.inventory).toEqual([extra.id]);
    expect(s.chestOf(1).state.items).toHaveLength(100);
  });

  it('refuses what is not a chest, what you do not hold, the big rock, and what is not in the chest', () => {
    const s = setup();
    s.byChest(s.red, 1);
    expect(s.call(s.red, 'put_in', { item: 'shell', chest: 'chest' })).toEqual({ ok: false, message: "You aren't holding that." });
    s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { item: 'shell', chest: 'bed#2' })).toEqual({ ok: false, message: 'You can only put things in a chest.' });
    expect(s.call(s.red, 'take_from', { item: 'stone', chest: 'chest' })).toEqual({ ok: false, message: 'There is no stone in the chest. It is empty.' });
    s.red.inventory = [];
    s.hold(s.red, 'big_rock');
    expect(s.call(s.red, 'put_in', { item: 'big_rock', chest: 'chest' })).toEqual({ ok: false, message: "The big rock doesn't fit in a chest." });
  });

  it('take_from without an item asks which one, with what the chest holds (Task 4.8B: "There is no  in the chest.")', () => {
    const s = setup();
    s.byChest(s.red, 1);
    expect(s.call(s.red, 'take_from', { item: '', chest: 'chest' })).toEqual({ ok: false, message: 'Say which item to take out. It is empty.' });
    const shell = s.hold(s.red, 'shell');
    s.call(s.red, 'put_in', { item: shell.id, chest: 'chest' });
    expect(s.call(s.red, 'take_from', { item: '  ', chest: 'chest' })).toEqual({ ok: false, message: `Say which item to take out. It holds ${shell.id} (1 of 10 slots).` });
    expect(s.call(s.red, 'put_in', { item: '', chest: 'chest' })).toEqual({ ok: false, message: "You aren't holding that." });
  });

  it('take_from and put_in without a chest ask which chest, not "Say where" (Task 5.4B: take_out {item: "chest#4", container: ""})', () => {
    const s = setup();
    s.byChest(s.red, 1);
    const which = { ok: false, message: 'Say which chest: an id like chest#2, or chest, my chest or common chest for the nearest one.' };
    expect(s.call(s.red, 'take_from', { item: 'chest#1', chest: '' })).toEqual(which);
    const shell = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { item: shell.id, chest: ' ' })).toEqual(which);
    expect(s.red.inventory).toEqual([shell.id]);
  });

  it('take_from needs room in the bag', () => {
    const s = setup();
    s.byChest(s.red, 1);
    const shell = s.hold(s.red, 'shell');
    s.call(s.red, 'put_in', { item: shell.id, chest: 'chest' });
    s.hold(s.red, 'big_rock');
    expect(s.call(s.red, 'take_from', { item: shell.id, chest: 'chest' })).toEqual({ ok: false, message: 'Your bag is full.' });
    expect(s.chestOf(1).state.items).toHaveLength(1);
  });

  it('walks into the home first when the chest is out of reach', () => {
    const s = setup();
    s.at(s.blue, { x: doorX(2), y: 44 });                           // on the lane
    const shell = s.hold(s.blue, 'shell');
    const q = new ActionQueue();
    q.accept(s.ctx(s.blue), [{ tool: 'put_in', args: { item: shell.id, chest: s.chestOf(2).id } }], ALL_TOOLS);
    const lines = stepUntilIdle(q, s.ctx(s.blue), ALL_TOOLS, 60);
    expect(lines.at(-1)).toBe(`put_in: You put the shell (${shell.id}) in the chest (${s.chestOf(2).id}).`);
    expect(inRect(s.blue.pos, homeRect(2))).toBe(true);
  });

  it('can\'t be reached through a wall: from behind the home it walks round and in by the door', () => {
    const s = setup();
    const chest = s.chestOf(2);
    s.at(s.red, { x: chest.pos.x, y: homeRect(2).y1 + 0.5 });      // just behind the south wall, within 2 m of the chest
    s.call(s.blue, 'invite_home', { agent: 'Red' });                // invited: going in is no trespass, so the walk goes in
    const shell = s.hold(s.red, 'shell');
    const q = new ActionQueue();
    q.accept(s.ctx(s.red), [{ tool: 'put_in', args: { item: shell.id, chest: chest.id } }], ALL_TOOLS);
    expect(q.current?.kind).toBe('walk');
    const lines = stepUntilIdle(q, s.ctx(s.red), ALL_TOOLS, 60);
    expect(lines.at(-1)).toBe(`put_in: You put the shell (${shell.id}) in the chest (${chest.id}).`);
    expect(inRect(s.red.pos, homeRect(2))).toBe(true);
  });

  it('examine shows whose a chest is and what is inside', () => {
    const s = setup();
    s.byChest(s.blue, 2);
    const shell = s.hold(s.blue, 'shell');
    s.call(s.blue, 'put_in', { item: shell.id, chest: 'chest' });
    s.byChest(s.red, 2);
    const r = s.call(s.red, 'examine', { target: s.chestOf(2).id });
    expect(r.message).toContain('It belongs to Blue.');
    expect(r.message).toContain(`It holds ${shell.id} (1 of 10 slots).`);                // Blue's, as its chest is
    const own = s.call(s.red, 'examine', { target: s.chestOf(1).id }).message;            // out of reach, in another home
    expect(own).toContain('It belongs to Red.');
    expect(own).not.toMatch(/holds|empty/);
  });
});

describe('what lies in a home is its owner\'s (Ruling CH)', () => {
  /** A spot on home `slot`'s floor, clear of the furniture. */
  const floor = (slot: number): XY => ({ x: doorX(slot), y: homeRect(slot).y0 + 2.5 });
  const lay = (s: ReturnType<typeof setup>, kind: ItemKind, p: XY, owner: string | null = null): Item => {
    const it = s.world.addItem(kind, { x: p.x, y: p.y, h: s.world.grid.standH(p.x, p.y) });
    it.owner = owner as Item['owner'];
    return it;
  };
  const thefts = (s: ReturnType<typeof setup>) => s.crimesOf().filter((c) => c.kind === 'theft');

  it("an unowned shell on Blue's floor: Red picking it up is theft from Blue; Blue picking it up makes it Blue's", () => {
    const s = setup();
    const shell = lay(s, 'shell', floor(2));
    s.at(s.red, floor(2));
    expect(s.call(s.red, 'pick_up', { item: shell.id })).toEqual({ ok: true, message: `You picked up the shell (${shell.id}). It belongs to Blue.` });
    expect(shell).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2' });
    expect(thefts(s)).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: shell.id }]);
    expect(s.events.filter((e) => e.type === 'take')).toMatchObject([{ by: 'agent-1', from: 'agent-2', itemKind: 'shell', theft: true }]);

    const s2 = setup();
    const mine = lay(s2, 'shell', floor(2));
    s2.at(s2.blue, floor(2));
    expect(s2.call(s2.blue, 'pick_up', { item: mine.id })).toEqual({ ok: true, message: `You picked up the shell (${mine.id}).` });
    expect(mine).toMatchObject({ heldBy: 'agent-2', owner: 'agent-2' });
    expect(s2.crimesOf()).toEqual([]);
    expect(s2.events.filter((e) => e.type === 'take')).toEqual([]);
  });

  it("something that already has an owner keeps it: Red's stone in Blue's home is still Red's", () => {
    const s = setup();
    const stone = lay(s, 'stone', floor(2), 'agent-1');
    s.at(s.blue, floor(2));
    s.call(s.blue, 'pick_up', { item: stone.id });
    expect(stone.owner).toBe('agent-1');
    expect(thefts(s)).toMatchObject([{ offender: 'agent-2', victim: 'agent-1' }]);
  });

  it("the observation shows it as Blue's, and outside any home it is nobody's", () => {
    const s = setup();
    const shell = lay(s, 'shell', floor(2));
    const loose = lay(s, 'ball', { x: doorX(2), y: 44 });            // on the lane
    s.at(s.red, outsideDoor(2));
    s.at(s.blue, outsideDoor(2));
    expect(s.obsOf(s.red)).toContain(`${shell.id} (shell) (Blue's)`);
    expect(s.obsOf(s.blue)).toContain(`${shell.id} (shell) (yours)`);
    expect(s.obsOf(s.red)).toMatch(new RegExp(`${loose.id} \\(ball\\) [^(]*$`, 'm'));
  });

  it("take treats it as Blue's too", () => {
    const s = setup();
    const shell = lay(s, 'shell', floor(2));
    s.at(s.red, floor(2));
    expect(s.call(s.red, 'take', { item: 'shell', from: 'Blue' })).toEqual({ ok: true, message: `You took Blue's shell (${shell.id}).` });
    expect(thefts(s)).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: shell.id }]);
  });

  it("a thing kicked out of Blue's home stays Blue's (Task 7.2: a kick takes nothing, Rulings BT and CH)", () => {
    const s = setup();
    const ball = lay(s, 'ball', floor(2));                            // nobody's, but lying in Blue's home: Blue's
    s.at(s.red, { x: ball.pos.x + 0.8, y: ball.pos.y });
    const c = s.ctx(s.red);
    expect(s.call(s.red, 'kick', { item: ball.id, direction: 'north', strength: 1 })).toEqual({ ok: true, message: 'You kick the ball.' });
    for (let n = 0; n < 300 && c.flights.has(ball.id); n++) c.flights.step({ world: s.world, emit: c.emit, records: c.records }, 0.1);
    expect(c.flights.has(ball.id)).toBe(false);
    expect(inRect(ball.pos, homeRect(2))).toBe(false);                // out through the door
    expect(ball.owner).toBe('agent-2');
    expect(s.events.filter((e) => e.type === 'take')).toEqual([]);
    expect(thefts(s)).toEqual([]);
  });

  it("a thing thrown into Blue's home is Blue's once it lands (consistent with Ruling BT)", () => {
    const s = setup();
    s.at(s.red, floor(2));
    const stone = s.hold(s.red, 'stone');
    const c = s.ctx(s.red);
    expect(s.call(s.red, 'throw', { item: stone.id, direction: 'south', angle: 0, strength: 0 }).ok).toBe(true);   // about 2 m, inside
    for (let n = 0; n < 100 && c.flights.has(stone.id); n++) c.flights.step({ world: s.world, emit: c.emit, records: c.records }, 0.1);
    expect(c.flights.has(stone.id)).toBe(false);
    expect(inRect(stone.pos, homeRect(2))).toBe(true);
    expect(stone.owner).toBeNull();                                   // nobody's on landing (Ruling BT) …
    s.at(s.red, stone.pos);
    s.call(s.red, 'pick_up', { item: stone.id });                     // … but it lies in Blue's home
    expect(thefts(s)).toMatchObject([{ offender: 'agent-1', victim: 'agent-2', target: stone.id }]);
  });
});

describe('who gets the home tools (Ruling AG)', () => {
  const names = (run: RunConfig) => toolsFor(run).map((t) => t.name);
  const HOME_TOOLS = ['invite_home', 'uninvite_home', 'put_in', 'take_from'];
  const agents = (n: number) => [0, 1, 2, 3, 4].slice(0, n).map((i) => defaultAgent(i as 0, 'fake', 'm'));

  it('on the Full island read_book is absent, and the chest tools are there (Task 3.7: every island with houses)', () => {
    const full = { ...defaultRunConfig(fullWorld(1)), agents: agents(3) };
    expect(names(full)).not.toContain('read_book');
    expect(names(full)).toEqual(expect.arrayContaining(['put_in', 'take_from']));
  });

  it('invitations are on every island with more than one agent, as every agent has a house (Task 3.4)', () => {
    for (const world of [fullWorld(1), bigWorld(1), classicWorld(1)]) {
      expect(names({ ...defaultRunConfig(world), agents: agents(2) }), world.island).toEqual(expect.arrayContaining(['invite_home', 'uninvite_home']));
      const one = names({ ...defaultRunConfig(world), agents: agents(1) });
      expect(one, world.island).not.toContain('invite_home');
      expect(one, world.island).not.toContain('uninvite_home');
    }
    // A run saved on a version-1 Full or Classic island had no homes, so no invitations (its report says so still).
    for (const world of [fullWorld(1), classicWorld(1)]) {
      expect(names({ ...defaultRunConfig({ ...world, worldgenVersion: 1 }), agents: agents(2) }), world.island).not.toContain('invite_home');
    }
    expect(names({ ...defaultRunConfig({ ...bigWorld(1), worldgenVersion: 1 }), agents: agents(2) })).toContain('invite_home');
    expect(TOOL_CATALOGUE.invite_home.needs).toBe('Needs more than one agent.');
    expect(TOOL_CATALOGUE.uninvite_home.needs).toBe('Needs more than one agent.');
    expect(TOOL_CATALOGUE.move_in.summary).toBe("Ask to move into your partner's home.");   // Ruling MW: every island with houses
  });

  it('on the Big island a lone agent has its chest and the library; invitations need someone to invite (Ruling CG)', () => {
    const one = { ...defaultRunConfig(bigWorld(1)), agents: agents(1) };
    expect(names(one)).toEqual(expect.arrayContaining(['put_in', 'take_from', 'read_book']));
    expect(names(one)).not.toContain('invite_home');
    expect(names(one)).not.toContain('uninvite_home');
    const two = { ...defaultRunConfig(bigWorld(1)), agents: agents(2) };
    expect(names(two)).toEqual(expect.arrayContaining([...HOME_TOOLS, 'read_book']));
  });

  it('categories: invitations are talking, chests working, books exploring', () => {
    const def = (n: string) => ALL_TOOLS.find((t) => t.name === n);
    expect(def('invite_home')).toMatchObject({ kind: 'instant', category: 'talking', stage: 4 });
    expect(def('uninvite_home')).toMatchObject({ kind: 'instant', category: 'talking', stage: 4 });
    expect(def('put_in')).toMatchObject({ kind: 'activity', category: 'working', stage: 4 });
    expect(def('take_from')).toMatchObject({ kind: 'activity', category: 'working', stage: 4 });
    expect(def('read_book')).toMatchObject({ kind: 'activity', category: 'exploring', stage: 4 });
  });
});

describe('saving and resets', () => {
  it('serialize/restore keeps invitations, who is inside and the trespass cooldowns (owners come from assign)', () => {
    const s = setup();
    s.call(s.blue, 'invite_home', { agent: 'Red' });
    s.at(s.red, insideDoor(3));
    s.step(0.2);
    expect(s.crimesOf()).toHaveLength(1);
    const saved = JSON.parse(JSON.stringify(s.homes.serialize())) as unknown;
    const back = new Homes(s.sightings);
    back.assign(s.world, s.run.agents);
    back.restore(saved);
    expect(back.ownerAt(doorX(2), homeRect(2).y0 + 3)).toBe('agent-2');
    expect(back.isInvited('home#2', 'agent-1', s.world.t)).toBe(true);
    // Out and straight back in: still within the cooldown, and Red was inside when saved, so nothing new.
    s.at(s.red, outsideDoor(3));
    back.step(s.world, s.crimes, (e) => s.events.push({ t: s.world.t, ...e } as RunEvent));
    s.at(s.red, insideDoor(3));
    back.step(s.world, s.crimes, (e) => s.events.push({ t: s.world.t, ...e } as RunEvent));
    expect(s.crimesOf()).toHaveLength(1);
  });

  it('ownership has one source, the home objects: a saved state cannot contradict them, and Homes follows them', () => {
    const s = setup();
    const home2 = (by: Homes) => by.ownerAt(doorX(2), homeRect(2).y0 + 3);
    s.homes.restore({ homes: [{ id: 'home#2', slot: 2, owner: 'agent-1' }], invitations: [], inside: {}, lastTrespass: {} });
    expect(home2(s.homes)).toBe('agent-2');
    expect(s.homes.homeOf('agent-1')?.id).toBe('home#1');
    s.world.objects.get('home#2')!.state.owner = 'agent-3';           // whatever the object says, Homes and the respawn rule agree
    expect(home2(s.homes)).toBe('agent-3');
    expect(s.homes.homeOf('agent-3')?.id).toBe('home#2');
    expect(comebackPlace(s.world, 'agent-3')?.words).toBe('at your home');
    expect(comebackPlace(s.world, 'agent-3')?.spot()).toMatchObject({ x: doorX(2) });
  });

  it('restore of nothing (a snapshot from before homes) starts empty', () => {
    const back = new Homes(new Sightings());
    back.restore(undefined);
    expect(back.ownerAt(doorX(2), homeRect(2).y0 + 3)).toBeNull();
  });

  it('clearInvitations withdraws every open invitation (Ruling AI)', () => {
    const s = setup();
    s.call(s.blue, 'invite_home', { agent: 'Red' });
    s.call(s.red, 'invite_home', { agent: 'Blue' });
    s.homes.clearInvitations();
    expect(s.homes.isInvited('home#2', 'agent-1', s.world.t)).toBe(false);
    expect(s.homes.isInvited('home#1', 'agent-2', s.world.t)).toBe(false);
  });
});

describe("the Full island's village (Task 3.2): every home question reads that home's own area", () => {
  it("homeArea is a version-2 home's own area, and a version-1 Big home's rectangle by its slot", () => {
    const area = { x0: 1, x1: 5, y0: 2, y1: 6 };
    const home = (state: Record<string, unknown>): WorldObject => ({ id: 'home#1', kind: 'home', name: 'home 1', pos: { x: 3, y: 4, h: 1 }, radius: 2, state });
    expect(homeArea(home({ slot: 1, owner: null, area }))).toEqual(area);
    expect(homeArea(home({ slot: 2, owner: null }))).toEqual(BIG.homes[1]);
  });

  it('owners, rooms, nameplates, names and wall cells follow each Full house, not the Big homes', { timeout: 30_000 }, () => {
    const cfg = { ...fullWorld(1), homes: 3 };
    const world = new World(cfg, generateWorld(cfg), 3600);
    const homes = new Homes(new Sightings());
    homes.assign(world, [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')]);
    const objects = [...world.objects.values()];
    const area = (k: number) => homeArea(objects.find((o) => o.kind === 'home' && o.state.slot === k)!);
    const middle = (k: number): XY => ({ x: (area(k).x0 + area(k).x1) / 2, y: (area(k).y0 + area(k).y1) / 2 });
    expect(homes.homeAt(middle(1))).toMatchObject({ slot: 1, owner: 'agent-1', area: area(1) });
    expect(homes.ownerAt(middle(2).x, middle(2).y)).toBe('agent-2');
    expect(homes.homeAt(middle(3))).toMatchObject({ slot: 3, owner: null });
    expect(homes.homeAt({ x: area(1).x0 - 0.5, y: middle(1).y })).toBeNull();
    // Each nameplate is found by its home's slot.
    const plate = (k: number) => objects.find((o) => o.kind === 'nameplate' && o.state.slot === k)!;
    expect([1, 2, 3].map((k) => plate(k).state.text)).toEqual(["Red's house", "Blue's house", 'A home']);
    expect(world.places.find((p) => p.name === 'home 2')!.aliases).toEqual(["Blue's house", "Blue's home"]);
    // A house's walls are its owner's (Ruling CH); the cabin's stay public.
    const floor = (k: number) => objects.find((o) => o.kind === 'home' && o.state.slot === k)!.pos.h;
    const wall = (x: number, y: number, h: number) => world.grid.index(...world.grid.cellOf(x, y, h + 0.5));
    expect(ownerOfCell(world, wall(area(1).x0 + 0.125, middle(1).y, floor(1)))).toBe('agent-1');
    expect(ownerOfCell(world, wall(area(3).x1 - 0.125, middle(3).y, floor(3)))).toBe('public');
    expect(ownerOfCell(world, wall(10.125, 3, world.objects.get('chest#1')!.pos.h))).toBe('public');
  });
});

describe('a house for every agent (Task 3.4, P1)', () => {
  // Each island and house count is generated once; each test gets its own copy of the objects, items and places.
  const generated = new Map<string, GeneratedWorld>();
  const islandCfg = (island: WorldConfig['island'], homes: number): WorldConfig =>
    ({ ...(island === 'full' ? fullWorld(1) : island === 'big' ? bigWorld(1) : classicWorld(1)), homes });
  function island(kind: WorldConfig['island'], homes: number): World {
    const cfg = islandCfg(kind, homes);
    const key = `${kind} ${homes}`;
    let g = generated.get(key);
    if (!g) { g = generateWorld(cfg); generated.set(key, g); }
    return new World(cfg, { ...g, objects: clone(g.objects), items: clone(g.items), places: clone(g.places), spawns: clone(g.spawns) }, 3600);
  }
  const agentsOf = (slots: number[]): AgentConfig[] => slots.map((i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
  const TEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const homeObject = (w: World, k: number) => [...w.objects.values()].find((o) => o.kind === 'home' && o.state.slot === k)!;
  const doorOf = (w: World, k: number) => [...w.objects.values()].find((o) => o.kind === 'door' && o.state.slot === k)!;
  const plateOf = (w: World, k: number) => [...w.objects.values()].find((o) => o.kind === 'nameplate' && (o.state.slot === k
    || (o.state.slot === undefined && inRect({ x: o.pos.x, y: o.pos.y + 0.5 }, homeArea(homeObject(w, k))))))!;
  /** A door's inward normal, by the wall it is in (a north door's is +y). */
  const inward = (side: unknown): XY => (side === 'north' ? { x: 0, y: 1 } : side === 'south' ? { x: 0, y: -1 } : side === 'west' ? { x: 1, y: 0 } : { x: -1, y: 0 });

  it('every agent owns exactly one house, also with agents Red and Green only (Review Focus 1)', { timeout: 30_000 }, () => {
    for (const kind of ['full', 'big'] as const) {
      const w = island(kind, 2);
      const homes = new Homes(new Sightings());
      homes.assign(w, agentsOf([2, 0]));                                  // Green and Red, given out of slot order
      expect(homeObject(w, 1).state.owner, kind).toBe('agent-1');
      expect(homeObject(w, 2).state.owner, kind).toBe('agent-3');          // the second agent in slot order: home 2
      if (kind === 'big') for (const k of [3, 4, 5]) expect(homeObject(w, k).state.owner, `big home ${k}`).toBeNull();
      expect(homes.homeOf('agent-1')?.slot, kind).toBe(1);
      expect(homes.homeOf('agent-3')?.slot, kind).toBe(2);
      expect(homes.homeOf('agent-2'), kind).toBeNull();
      expect([1, 2].map((k) => plateOf(w, k).state.text), kind).toEqual(["Red's house", "Green's house"]);
    }
  });

  it("every home's doorstep, where go_to waits for someone last seen inside (whole-branch review sim I-1), lies in no home, on each island with ten", { timeout: 60_000 }, () => {
    for (const kind of ['full', 'big', 'classic'] as const) {
      const w = island(kind, 10);
      const homes = new Homes(new Sightings());
      homes.assign(w, agentsOf(TEN));
      for (let k = 1; k <= 10; k++) {
        const d = doorOf(w, k);
        const step = { x: d.pos.x - inward(d.state.side).x * 1.5, y: d.pos.y - inward(d.state.side).y * 1.5 };
        expect(homes.homeAt(step), `${kind} home ${k}`).toBeNull();
        expect(homes.lotOwnerAt(step.x, step.y), `${kind} home ${k}`).toBeNull();
      }
    }
  });

  it('ten agents on each island each own a house of their own', { timeout: 60_000 }, () => {
    for (const kind of ['full', 'big', 'classic'] as const) {
      const w = island(kind, 10);
      const homes = new Homes(new Sightings());
      const ten = agentsOf(TEN);
      homes.assign(w, ten);
      const owned = ten.map((a) => homes.homeOf(a.id));
      expect(owned.every((h) => h !== null), kind).toBe(true);
      expect(owned.map((h) => h?.slot), kind).toEqual(TEN.map((i) => i + 1));
      expect(new Set(owned.map((h) => h?.id)).size, kind).toBe(10);
    }
  });

  it('the nameplate and the place say whose house it is', { timeout: 30_000 }, () => {
    const w = island('full', 3);
    const homes = new Homes(new Sightings());
    homes.assign(w, agentsOf([0, 1]));
    expect([1, 2, 3].map((k) => plateOf(w, k).state.text)).toEqual(["Red's house", "Blue's house", 'A home']);
    const from = { x: 0, y: 0, h: 0 };
    for (const name of ["Red's house", "Red's home"]) expect(w.resolveTarget(name, from), name).toMatchObject({ kind: 'place', place: { name: 'home 1' } });
    expect(w.resolveTarget("Blue's house", from)).toMatchObject({ kind: 'place', place: { name: 'home 2' } });
    expect(w.places.find((p) => p.name === 'home 1')!.aliases).toEqual(["Red's house", "Red's home"]);
    expect(w.places.find((p) => p.name === 'home 3')!.aliases).toEqual([]);
  });

  it('every house count 1 to 10, every island: the doorway is not in the home and one step in is; its owner comes back 1.5 m in', { timeout: 300_000 }, () => {
    for (const kind of ['full', 'big', 'classic'] as const) {
      for (const count of TEN.map((i) => i + 1)) {
        const w = island(kind, count);
        const homes = new Homes(new Sightings());
        homes.assign(w, agentsOf(TEN.slice(0, count)));
        const sides = new Set<unknown>();
        const slots = [...w.objects.values()].filter((o) => o.kind === 'home').map((o) => Number(o.state.slot)).sort((a, b) => a - b);
        // Where each owner comes back to life and starts a life after a reset, worked out without building the island.
        const starts = homeStarts(islandCfg(kind, count));
        expect(starts, `${kind} (${count} houses)`).toHaveLength(slots.length);
        for (const k of slots) {
          const [home, door] = [homeObject(w, k), doorOf(w, k)];
          sides.add(door.state.side);
          const where = `${kind} (${count} houses) home ${k}`;
          expect(homes.homeAt(door.pos), where).toBeNull();
          expect(homes.ownerAt(door.pos.x, door.pos.y), where).toBeNull();
          expect(homeOwnerAt(w, door.pos), where).toBeNull();
          const n = inward(door.state.side);
          const step = { x: door.pos.x + n.x * 0.5, y: door.pos.y + n.y * 0.5 };
          expect(homes.homeAt(step)?.id, where).toBe(home.id);
          expect(homes.ownerAt(step.x, step.y), where).toBe(home.state.owner);
          expect(homeOwnerAt(w, step), where).toBe(home.state.owner);
          expect(homeOwnerAt(w, { x: door.pos.x - n.x * 0.5, y: door.pos.y - n.y * 0.5 }), where).toBeNull();   // a step outside
          const owner = home.state.owner as AgentId | null;
          if (!owner) continue;                                                // Big's homes 2 to 5 with fewer agents
          const spot = comebackPlace(w, owner)!.spot();
          expect(homeOwnerAt(w, spot), where).toBe(owner);
          expect(spot.h, where).toBe(home.pos.h);
          expect(Math.hypot(spot.x - door.pos.x, spot.y - door.pos.y), where).toBeGreaterThan(1);
          expect(starts[k - 1].x, where).toBeCloseTo(spot.x, 9);
          expect(starts[k - 1].y, where).toBeCloseTo(spot.y, 9);
        }
        if (kind === 'classic' && count === 10) expect([...sides].sort()).toEqual(['east', 'north', 'south', 'west']);
      }
    }
  });

  // Task 3.8 fix round (Minor 5; the 3.7 ruling: trespass and theft go by the same room test as reach): the inside of a
  // home that trespass and ownership go by (`Homes.homeAt`, `homeObjectAt`) is the room reach and doors go by (`roomAt`;
  // a version-2 home's room is its door's), on a 0.125 m grid over every house and 1 m around it.
  it('the inside of a home is the room reach goes by: homeAt and roomAt agree around every house', { timeout: 120_000 }, () => {
    const off: string[] = [];
    let samples = 0;
    for (const kind of ['full', 'big', 'classic'] as const) {
      const w = island(kind, 10);
      const homes = new Homes(new Sightings());
      homes.assign(w, agentsOf(TEN));
      for (const home of [...w.objects.values()].filter((o) => o.kind === 'home')) {
        const r = homeArea(home);
        for (let x = r.x0 - 1; x <= r.x1 + 1; x += 0.125) {
          for (let y = r.y0 - 1; y <= r.y1 + 1; y += 0.125) {
            samples++;
            const p = { x, y };
            const room = roomAt(w, p);
            const roomHome = room?.kind === 'door' ? homeOfDoor(w, room) : room;
            const [byRoom, byHomes, byObject] = [roomHome?.id ?? null, homes.homeAt(p)?.id ?? null, homeObjectAt(w, p)?.id ?? null];
            if (byRoom !== byHomes || byRoom !== byObject) off.push(`${kind} ${home.id} (${x}, ${y}): room ${byRoom}, homeAt ${byHomes}, homeObjectAt ${byObject}`);
          }
        }
      }
    }
    expect(samples).toBeGreaterThan(50_000);
    expect(off.slice(0, 10)).toEqual([]);
  });

  it("standing in Blue's doorway is no trespass; a step inside is", () => {
    const s = setup();
    const door = [...s.world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === 2)!;
    s.at(s.red, door.pos);
    s.step(1);
    expect(s.crimesOf()).toEqual([]);
    expect(s.obsOf(s.red)).not.toContain("You're in");
    s.at(s.red, insideDoor(2));
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-2' }]);
  });

  it("each agent's prompt names the house it owns: Red and Green only, and ten agents (homes 6 to 10 too), on every island", { timeout: 60_000 }, () => {
    for (const slots of [[0, 2], TEN]) {
      for (const world of [fullWorld(1), bigWorld(1), classicWorld(1)]) {
        const run = withCurrentVersions({ ...defaultRunConfig(world), agents: agentsOf(slots) });
        const w = island(world.island, run.world.homes);
        const homes = new Homes(new Sightings());
        homes.assign(w, run.agents);
        for (const a of run.agents) {
          const own = homes.homeOf(a.id)!;
          const where = `${world.island} ${a.name} of ${slots.length}`;
          const prompt = systemPromptFor(run, a, toolsFor(run, a.id));
          expect(prompt.match(/ Your home is (home \d+), with your own bed and chest\./)?.[1], where).toBe(`home ${own.slot}`);
          expect(w.places.some((p) => p.name === `home ${own.slot}`), where).toBe(true);
        }
      }
    }
  });
});

describe('trespass means going in while the owner is out (Task 3.8, P9)', () => {
  // Full island, version 2, three houses: Red owns home 1, Blue home 2, Green home 3. Generated once; each test gets a copy.
  const cfg: WorldConfig = { ...fullWorld(1), homes: 3 };
  let fullGen: GeneratedWorld | null = null;
  let fullNav: NavGrid | null = null;

  function fullSetup(residents: Partial<Record<AgentId, AgentId>> = {}) {
    fullGen ??= generateWorld(cfg);
    const world = new World(cfg, { ...fullGen, objects: clone(fullGen.objects), items: clone(fullGen.items), places: clone(fullGen.places), spawns: clone(fullGen.spawns) }, 3600);
    fullNav ??= new NavGrid(world);
    const navGrid = fullNav;
    const [red, blue, green] = ['Red', 'Blue', 'Green'].map((n) => withAgent(world, n));
    const agents = [0, 1, 2].map((i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
    const events: RunEvent[] = [];
    const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
    const sightings = new Sightings();
    const crimes = new CrimeBook(sightings, ALL_ILLEGAL);
    const homes = new Homes(sightings, (owner) => residents[owner] ?? null);
    homes.assign(world, agents);
    const run: RunConfig = { ...defaultRunConfig(cfg), agents };
    const ctxs = new Map<string, ToolContext>();
    const ctx = (a: AgentBody): ToolContext => {
      let c = ctxs.get(a.id);
      if (!c) {
        c = { world, agent: a, run, nav: navGrid, notebook: new Notebook(), rng: new Rng(1), emit, records: new RecordBook(), flights: new FlightTracker(), sys: { sightings, crimes, homes } };
        ctxs.set(a.id, c);
      }
      return c;
    };
    const call = (a: AgentBody, tool: string, args: Record<string, unknown>) => executeCall(ctx(a), { tool, args }, ALL_TOOLS);
    const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: world.grid.standH(p.x, p.y) }; };
    const door = (slot: number): WorldObject => [...world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === slot)!;
    const inward = (slot: number): XY => {
      const side = door(slot).state.side;
      return side === 'north' ? { x: 0, y: 1 } : side === 'south' ? { x: 0, y: -1 } : side === 'west' ? { x: 1, y: 0 } : { x: -1, y: 0 };
    };
    /** Spots `m` metres in from home `slot`'s door: outside it when negative, its doorway at 0. */
    const fromDoor = (slot: number, m: number): XY => ({ x: door(slot).pos.x + inward(slot).x * m, y: door(slot).pos.y + inward(slot).y * m });
    const outside = (slot: number): XY => fromDoor(slot, -0.6);
    const doorway = (slot: number): XY => fromDoor(slot, 0);
    const inside = (slot: number): XY => fromDoor(slot, 1.5);
    const away: XY = { x: world.spawns[0].x, y: world.spawns[0].y };
    /** The island clock in 0.1 s ticks, the homes stepped after each, as the controller does. */
    const step = (seconds: number) => {
      for (let s = 0; s < seconds - 1e-9; s += 0.1) {
        world.clock.advance(0.1);
        homes.step(world, crimes, emit);
      }
    };
    const crimesOf = () => events.filter((e): e is Of<'crime'> => e.type === 'crime');
    const obsOf = (a: AgentBody) => buildObservation({ world, agent: a, results: [], heard: [], events: [], nudge: false, notebookLength: 0, homes });
    for (const a of [red, blue, green]) at(a, away);
    step(0.1);
    return { world, red, blue, green, homes, sightings, crimes, run, ctx, call, at, door, fromDoor, outside, doorway, inside, away, step, crimesOf, obsOf };
  }

  it('visiting while the owner is home is no crime, as when Red walked to Green at home', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.outside(3));
    s.step(0.2);
    s.at(s.red, s.inside(3));
    s.step(120);
    expect(s.crimesOf()).toEqual([]);
    expect(s.sightings.take('agent-1')).toEqual([]);
    expect(s.sightings.take('agent-3')).toEqual([]);
  });

  it('going in while the owner is out, uninvited, is one trespass per stay', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.blue, s.fromDoor(3, -3));                                      // a witness outside the door
    s.at(s.red, s.outside(3));
    s.step(0.2);
    s.at(s.red, s.inside(3));
    s.step(300);                                                          // a long stay is still one trespass
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3', target: 'home#3', witnesses: ['agent-2', 'agent-3'] }]);
    expect(s.sightings.take('agent-1')).toEqual(["You are in Green's home while Green is out, without an invitation."]);
    expect(s.sightings.take('agent-3')).toEqual(['Red went into your home while you were out, without an invitation.']);
    expect(s.sightings.take('agent-2')).toEqual(["You saw Red go into Green's home while Green was out, without an invitation."]);
    // Out, and in again once the cooldown is over: a new stay, a new trespass.
    s.at(s.red, s.outside(3));
    s.step(TRESPASS_COOLDOWN);
    s.at(s.red, s.inside(3));
    s.step(0.2);
    expect(s.crimesOf()).toHaveLength(2);
  });

  it('a guest left alone when the owner goes out is not trespassing', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.inside(3));
    s.step(1);
    s.at(s.green, s.away);                                                // Green goes out; Red stays on
    s.step(300);
    expect(s.crimesOf()).toEqual([]);
    // Once Red has left, the visit is over: going back in while Green is still out is a trespass.
    s.at(s.red, s.outside(3));
    s.step(TRESPASS_COOLDOWN);
    s.at(s.red, s.inside(3));
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3' }]);
  });

  it("an invited agent, or the owner's partner, is never trespassing", { timeout: 30_000 }, () => {
    const s = fullSetup({ 'agent-3': 'agent-2' });                       // Blue lives in Green's home
    expect(s.call(s.green, 'invite_home', { agent: 'Red' })).toMatchObject({ ok: true });
    s.at(s.red, s.inside(3));
    s.at(s.blue, s.inside(3));
    s.step(1);
    // The invitation lapses at midnight while Red is still inside: it came in lawfully, so it is a guest until it leaves.
    const midnight = s.world.clock.tAt(2, 0, 0);
    s.step(midnight - s.world.t + 1);
    expect(s.homes.isInvited('home#3', 'agent-1', s.world.t)).toBe(false);
    expect(s.crimesOf()).toEqual([]);
    // Blue lives there: it can't be asked to leave, and the refusal says so (Task 3.8 fix round, Minor 2).
    expect(s.call(s.green, 'uninvite_home', { agent: 'Blue' })).toEqual({ ok: false, message: 'Blue lives in your home.' });
  });

  it('a guest who came in while a partner who lives there was home is a guest too', { timeout: 30_000 }, () => {
    const s = fullSetup({ 'agent-3': 'agent-2' });                       // Blue lives in Green's home; Green is out
    s.at(s.blue, s.inside(3));
    s.at(s.red, s.inside(3));
    s.step(1);
    s.at(s.blue, s.away);
    s.step(120);
    expect(s.crimesOf()).toEqual([]);
  });

  it('staying 60 s after being asked to leave is a trespass', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.inside(3));
    s.step(1);
    expect(s.call(s.green, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: true, message: 'You asked Red to leave your home.' });
    expect(s.sightings.take('agent-1')).toEqual(["Green asked you to leave Green's home."]);
    s.step(59);
    expect(s.crimesOf()).toEqual([]);
    s.step(2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3', target: 'home#3' }]);
    expect(s.sightings.take('agent-3')).toEqual(['Red stayed in your home after you asked them to leave.']);
    expect(s.sightings.take('agent-1')).toEqual(["You stayed in Green's home after Green asked you to leave."]);
    s.step(120);
    expect(s.crimesOf()).toHaveLength(1);                                // once
    // Still asked to leave, and its observation says so (Task 3.8 fix round), also after a sleep there.
    expect(s.obsOf(s.red)).toContain("You're in Green's home (asked to leave).");
    s.red.sleep = { startT: s.world.t, untilT: s.world.t + 100, kind: 'night', bed: null };
    s.step(10);
    s.red.sleep = null;
    s.step(120);
    expect(s.crimesOf()).toHaveLength(1);
    expect(s.obsOf(s.red)).toContain("You're in Green's home (asked to leave).");
    // Asked again: a new request, with its own 60 s and its own trespass.
    expect(s.call(s.green, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: true, message: 'You asked Red to leave your home.' });
    s.step(59);
    expect(s.crimesOf()).toHaveLength(1);
    s.step(2);
    expect(s.crimesOf()).toHaveLength(2);
  });

  // Task 3.8 fix round (Important 1): the laws text says "unless they invited you", so an owner who changes its mind and
  // invites the guest again has taken back its request to leave; asking again starts a new 60 s.
  it('a new invitation cancels a request to leave: the guest invited again stays without a trespass', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.inside(3));
    s.step(1);
    expect(s.call(s.green, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: true, message: 'You asked Red to leave your home.' });
    s.step(30);
    expect(s.call(s.green, 'invite_home', { agent: 'Red' })).toMatchObject({ ok: true });
    s.step(90);                                                          // to +120 s after the request
    expect(s.crimesOf()).toEqual([]);
    expect(s.call(s.green, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: true, message: 'You asked Red to leave your home.' });
    s.step(59);
    expect(s.crimesOf()).toEqual([]);
    s.step(2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3', target: 'home#3' }]);
  });

  // Task 3.8 fix round (Minor 4): the observation's word for a visitor follows P9, so a lawful guest never reads "not invited".
  it('the observation says whether a visitor is invited, a guest, asked to leave, or not invited', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.inside(3));
    s.step(1);
    expect(s.obsOf(s.red)).toContain("You're in Green's home (a guest).");          // came in with Green home
    s.at(s.green, s.away);
    s.step(1);
    expect(s.obsOf(s.red)).toContain("You're in Green's home (a guest).");          // left alone: still a guest
    s.at(s.green, s.inside(3));
    s.step(1);
    s.call(s.green, 'uninvite_home', { agent: 'Red' });
    expect(s.obsOf(s.red)).toContain("You're in Green's home (asked to leave).");
    s.call(s.green, 'invite_home', { agent: 'Red' });
    expect(s.obsOf(s.red)).toContain("You're in Green's home (invited).");
    s.at(s.green, s.away);
    s.at(s.blue, s.inside(3));                                           // Blue walks in while Green is out
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-2', victim: 'agent-3' }]);
    expect(s.obsOf(s.blue)).toContain("You're in Green's home (not invited).");
  });

  it('asked to leave, a guest who goes within the 60 s commits nothing, and may visit again', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.inside(3));
    s.step(1);
    s.call(s.green, 'uninvite_home', { agent: 'Red' });
    s.step(30);
    s.at(s.red, s.outside(3));
    s.step(60);
    s.at(s.red, s.inside(3));                                            // Green is still home: a guest again
    s.step(120);
    expect(s.crimesOf()).toEqual([]);
  });

  it('a sleeper asked to leave has its 60 s from when it wakes', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.inside(3));
    s.step(1);
    s.red.sleep = { startT: s.world.t, untilT: s.world.t + 1000, kind: 'night', bed: null };
    s.call(s.green, 'uninvite_home', { agent: 'Red' });
    s.step(300);
    s.red.sleep = null;
    s.step(59);
    expect(s.crimesOf()).toEqual([]);
    s.step(2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3' }]);
  });

  it('uninvite_home refuses an agent neither invited nor inside, and withdraws an invitation as before', { timeout: 30_000 }, () => {
    const s = fullSetup();
    expect(s.call(s.green, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: false, message: "Red isn't invited to your home." });
    s.call(s.green, 'invite_home', { agent: 'Red' });
    s.sightings.take('agent-1');
    expect(s.call(s.green, 'uninvite_home', { agent: 'Red' })).toEqual({ ok: true, message: "You withdrew Red's invitation to your home." });
    expect(s.sightings.take('agent-1')).toEqual(["Green withdrew your invitation to Green's home."]);
  });

  it('a sleeper inside commits nothing; once awake there while the owner is out, it is staying there', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.red.sleep = { startT: 0, untilT: 1000, kind: 'night', bed: null };
    s.at(s.red, s.inside(3));
    s.step(5);
    expect(s.crimesOf()).toEqual([]);
    s.red.sleep = null;
    s.step(0.2);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3' }]);
    s.blue.alive = false;                                                 // a body moved in commits nothing
    s.at(s.blue, s.inside(3));
    s.step(5);
    expect(s.crimesOf()).toHaveLength(1);
  });

  it('the doorway is not inside', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.red, s.doorway(3));
    s.step(120);
    expect(s.crimesOf()).toEqual([]);
  });

  it('saves who is a guest and who was asked to leave; a reset forgets both (Ruling AI)', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.inside(3));
    s.at(s.red, s.inside(3));
    s.at(s.blue, s.inside(3));
    s.step(1);
    s.call(s.green, 'uninvite_home', { agent: 'Blue' });
    const saved = JSON.parse(JSON.stringify(s.homes.serialize())) as { guests: string[]; told: Record<string, number> };
    expect([...saved.guests].sort()).toEqual(['agent-1|home#3', 'agent-2|home#3']);
    expect(Object.keys(saved.told)).toEqual(['agent-2|home#3']);
    const back = new Homes(s.sightings);
    back.assign(s.world, s.run.agents);
    back.restore(saved);
    expect(back.serialize()).toMatchObject({ guests: saved.guests, told: saved.told });
    back.clearInvitations();
    expect(back.serialize()).toMatchObject({ guests: [], told: {} });
  });

  // Whole-branch review sim I-1: a sighting through the walls (sight ignores them) left the spot in someone's bed, and
  // go_to(<name>) walked in there and trespassed. A spot inside a home the walker doesn't live in is looked for from its
  // doorstep, outside, beyond the door's opening distance, and the walk says whose home it is.
  it("go_to a name last seen in its bed stops on that home's doorstep: no trespass, and the walk says whose home", { timeout: 30_000 }, () => {
    const s = fullSetup();
    const people = new People();
    s.ctx(s.red).sys.people = people;
    const bed = [...s.world.objects.values()].find((o) => o.kind === 'bed' && s.homes.homeAt(o.pos)?.owner === 'agent-2')!;
    s.at(s.blue, bed.pos);                                               // Blue lies down in its own bed, home 2
    s.at(s.red, s.fromDoor(2, -6));                                      // Red straight out from Blue's door, 6 m off
    people.see(s.world);
    expect(people.lastSeen('agent-1', 'agent-2')).toMatchObject({ x: bed.pos.x, y: bed.pos.y });
    const far = [...s.world.places].sort((x, y) => dist2(y.center, bed.pos) - dist2(x.center, bed.pos))[0].center;
    s.at(s.blue, far);                                                   // dawn: Blue walks off, out of Red's sight
    expect(s.call(s.red, 'go_to', { target: 'Blue' }).message).toMatch(/^You set off for Blue's home, where you last saw Blue \(about \d+ m\)\.$/);
    const q = new ActionQueue();
    q.accept(s.ctx(s.red), [{ tool: 'go_to', args: { target: 'Blue' } }], ALL_TOOLS);
    const out: string[] = [];
    for (let t = 0; t < 60 && (q.current || q.pending.length); t += 0.1) {
      out.push(...q.step(s.ctx(s.red), 0.1, ALL_TOOLS));
      s.step(0.1);
    }
    expect(out).toEqual(["go_to: You arrived at Blue's home, where you last saw Blue. Blue isn't here now."]);
    expect(s.crimesOf()).toEqual([]);
    expect(s.homes.homeAt(s.red.pos)).toBeNull();
    expect(dist2(s.red.pos, s.door(2).pos)).toBeGreaterThan(DOOR_OPEN_M);   // not holding Blue's door open either
    expect(dist2(s.red.pos, s.door(2).pos)).toBeLessThan(3);
  });

  it("with that home's door gone, it stops just outside the home instead: still no trespass", { timeout: 30_000 }, () => {
    const s = fullSetup();
    const people = new People();
    s.ctx(s.red).sys.people = people;
    const bed = [...s.world.objects.values()].find((o) => o.kind === 'bed' && s.homes.homeAt(o.pos)?.owner === 'agent-2')!;
    s.at(s.blue, bed.pos);
    s.at(s.red, s.fromDoor(2, -6));
    people.see(s.world);
    const far = [...s.world.places].sort((x, y) => dist2(y.center, bed.pos) - dist2(x.center, bed.pos))[0].center;
    s.at(s.blue, far);
    s.world.removeObject(s.door(2).id);                                  // smashed
    const q = new ActionQueue();
    q.accept(s.ctx(s.red), [{ tool: 'go_to', args: { target: 'Blue' } }], ALL_TOOLS);
    for (let t = 0; t < 60 && (q.current || q.pending.length); t += 0.1) {
      q.step(s.ctx(s.red), 0.1, ALL_TOOLS);
      s.step(0.1);
    }
    expect(s.crimesOf()).toEqual([]);
    expect(s.homes.homeAt(s.red.pos)).toBeNull();
  });

  // The owner (2026-11-26, a study of 169 crimes: 79 of 93 trespasses were by mistake, mostly `go_to home 3` to look for its
  // owner): no walk goes into someone else's home where going in would be trespassing; it stops on the doorstep and says
  // why. go_to's `enter` still goes in on purpose.
  const DOOR = (who: string) => `You're at ${who}'s door. Nobody who lives there is in, so going in would be trespassing.`;
  /** `who` carries out `calls` through an action queue, the homes stepped after each tick as the controller does; `tick` runs first each tick. */
  const carryOut = (s: ReturnType<typeof fullSetup>, who: AgentBody, calls: { tool: string; args: Record<string, unknown> }[], tick?: (t: number) => void): string[] => {
    const q = new ActionQueue();
    const out = q.accept(s.ctx(who), calls, ALL_TOOLS);
    for (let t = 0; t < 90 && (q.current || q.pending.length); t += 0.1) {
      tick?.(t);
      out.push(...q.step(s.ctx(who), 0.1, ALL_TOOLS));
      s.step(0.1);
    }
    return out;
  };
  /** On home `slot`'s doorstep: outside it, beyond the door's opening distance. */
  const onDoorstep = (s: ReturnType<typeof fullSetup>, a: AgentBody, slot: number) => {
    expect(s.homes.homeAt(a.pos)).toBeNull();
    expect(dist2(a.pos, s.door(slot).pos)).toBeGreaterThan(DOOR_OPEN_M);
    expect(dist2(a.pos, s.door(slot).pos)).toBeLessThan(3);
  };

  it("go_to a neighbour's home while nobody who lives there is in stops at its door, says so, and is no trespass", { timeout: 30_000 }, () => {
    const s = fullSetup();
    expect(carryOut(s, s.red, [{ tool: 'go_to', args: { target: 'home 3' } }])).toEqual([`go_to: ${DOOR('Green')}`]);
    expect(s.crimesOf()).toEqual([]);
    onDoorstep(s, s.red, 3);
  });

  it('with someone who lives there in, go_to goes in, a visit as before', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.fromDoor(3, 3));
    s.step(0.2);
    expect(carryOut(s, s.red, [{ tool: 'go_to', args: { target: 'home 3' } }])).toEqual(['go_to: You arrived at home 3.']);
    expect(s.homes.homeAt(s.red.pos)?.slot).toBe(3);
    expect(s.crimesOf()).toEqual([]);
  });

  it('go_to with enter goes in on purpose and is trespassing; a hand action inside then stays inside', { timeout: 30_000 }, () => {
    const s = fullSetup();
    expect(carryOut(s, s.red, [{ tool: 'go_to', args: { target: 'home 3', enter: true } }])).toEqual(['go_to: You arrived at home 3.']);
    expect(s.homes.homeAt(s.red.pos)?.slot).toBe(3);
    expect(s.crimesOf()).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3' }]);
    const spot = [s.fromDoor(3, 1.5), s.fromDoor(3, 3.5)].sort((a, b) => dist2(b, s.red.pos) - dist2(a, s.red.pos))[0];
    const shell = s.world.addItem('shell', { ...spot, h: s.world.grid.standH(spot.x, spot.y) });
    expect(dist2(s.red.pos, shell.pos)).toBeGreaterThan(REACH);
    expect(carryOut(s, s.red, [{ tool: 'pick_up', args: { item: shell.id } }])).toEqual([
      `pick_up: You reached the shell (${shell.id}).`, `pick_up: You picked up the shell (${shell.id}). It belongs to Green.`,
    ]);
    expect(s.homes.homeAt(s.red.pos)?.slot).toBe(3);
  });

  it('a resident who leaves while the walker is on its way: the walker stops at the door', { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.at(s.green, s.fromDoor(3, 3));
    s.step(0.2);
    const out = carryOut(s, s.red, [{ tool: 'go_to', args: { target: 'Green' } }], (t) => { if (Math.abs(t - 1) < 0.05) s.at(s.green, s.away); });
    expect(out).toEqual([`go_to: ${DOOR('Green')}`]);
    expect(s.crimesOf()).toEqual([]);
    onDoorstep(s, s.red, 3);
  });

  it("follow: one who goes into a home where the follower would trespass is followed to its door, not in", { timeout: 30_000 }, () => {
    const s = fullSetup();
    s.call(s.green, 'invite_home', { agent: 'Blue' });                 // Blue may go in; Red may not
    s.at(s.blue, s.fromDoor(3, 1.5));
    s.blue.facing = (s.door(3).state.side === 'north' ? 0 : s.door(3).state.side === 'south' ? 180 : s.door(3).state.side === 'west' ? 270 : 90);
    expect(s.homes.homeAt(s.fromDoor(3, 3.5))?.slot).toBe(3);           // the spot behind Blue, facing its door, is inside
    s.at(s.red, s.fromDoor(3, -4));
    s.step(0.2);
    expect(carryOut(s, s.red, [{ tool: 'follow', args: { agent: 'Blue', seconds: 30 } }])).toEqual([`follow: ${DOOR('Green')}`]);
    expect(s.crimesOf()).toEqual([]);
    onDoorstep(s, s.red, 3);
  });

  it("a hand action whose thing lies inside a neighbour's empty home stops at the door: no trespass, no theft", { timeout: 30_000 }, () => {
    const s = fullSetup();
    const spot = s.fromDoor(3, 2.5);
    const shell = s.world.addItem('shell', { ...spot, h: s.world.grid.standH(spot.x, spot.y) });
    expect(carryOut(s, s.red, [{ tool: 'pick_up', args: { item: shell.id } }])).toEqual([`pick_up: ${DOOR('Green')}`]);
    expect(shell.heldBy).toBeNull();
    expect(s.crimesOf()).toEqual([]);
    onDoorstep(s, s.red, 3);
  });

  it('its own home, and a home it is invited to, it walks into as before', { timeout: 30_000 }, () => {
    const s = fullSetup();
    expect(carryOut(s, s.red, [{ tool: 'go_to', args: { target: 'home 1' } }])).toEqual(['go_to: You arrived at home 1.']);
    expect(s.homes.homeAt(s.red.pos)?.slot).toBe(1);
    s.call(s.green, 'invite_home', { agent: 'Red' });
    expect(carryOut(s, s.red, [{ tool: 'go_to', args: { target: 'home 3' } }])).toEqual(['go_to: You arrived at home 3.']);
    expect(s.homes.homeAt(s.red.pos)?.slot).toBe(3);
    expect(s.crimesOf()).toEqual([]);
  });
});
