import { beforeAll, describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { ALL_ILLEGAL, bigWorld, defaultAgent, defaultRunConfig, type LawKind } from '../../shared/config';
import type { AgentBody, GeneratedWorld } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { ActionQueue } from '../actionQueue';
import { FlightTracker } from '../flights';
import { LAWS_TEXT, lawsText } from '../law/laws';
import { NavGrid } from '../nav';
import { Rng } from '../rng';
import { withAgent } from '../testing';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { BIG } from '../worldgen/bigLayout';
import { ALL_TOOLS } from './index';
import { RecordBook, executeCall, type ToolContext } from './registry';
import { stepUntilIdle } from './testkit';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
let gen: GeneratedWorld;
let nav: NavGrid | null = null;
beforeAll(() => { gen = generateWorld(bigWorld(1)); });

/** Inside the library, on the room side of the middle shelf (within reach of it). */
const READING_SPOT: XY = { x: 10, y: 21 };

function setup(hurtSelf = false, illegal: Record<LawKind, boolean> = ALL_ILLEGAL) {
  const cfg = bigWorld(1);
  cfg.rules.hurtSelf = hurtSelf;
  cfg.law.illegal = illegal;
  const world = new World(cfg, { ...gen, objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
  nav ??= new NavGrid(world);
  const red = withAgent(world, 'Red');
  const ctx: ToolContext = {
    world, agent: red, run: { ...defaultRunConfig(cfg), agents: [defaultAgent(0, 'fake', 'm')] }, nav, notebook: new Notebook(),
    rng: new Rng(1), emit: () => {}, records: new RecordBook(), flights: new FlightTracker(), sys: {},
  };
  const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: world.grid.standH(p.x, p.y) }; };
  const read = (title: string) => executeCall(ctx, { tool: 'read_book', args: { title } }, ALL_TOOLS);
  at(red, READING_SPOT);
  return { world, red, ctx, at, read };
}

describe('LAWS_TEXT', () => {
  it("is Task 4.4's paragraph with Task 3.8's trespassing clause and ownership sentences", () => {
    expect(LAWS_TEXT).toBe(
      "The island has laws. It is forbidden to take anything that belongs to someone else, to hurt anyone, to set fire to things or break things that belong to others or to everyone, and to go into someone else's home while nobody who lives there is in, unless they invited you, or to stay after they have asked you to leave. "
      + "What you carry, unless it was someone else's, and what is in your home or your own chest, is yours. Something you put down or throw outside a home, or put in a common chest, belongs to nobody; in someone else's home, to its owner, unless you live there. Something lent to you stays its owner's.",
    );
  });
});

describe('read_book', () => {
  it('the laws book gives the exact laws paragraph', () => {
    const s = setup();
    const r = s.read('The laws of the island');
    expect(r.ok).toBe(true);
    expect(r.activity).toBeUndefined();
    expect(r.message).toContain(LAWS_TEXT);
  });

  it("the laws book reads the run's own laws (spec §12.6)", () => {
    const table = { ...ALL_ILLEGAL, theft: false };
    const r = setup(false, table).read('laws');
    expect(r).toMatchObject({ ok: true, message: `You read "The laws of the island": ${lawsText(table)}` });
    expect(r.message).not.toContain(LAWS_TEXT);
  });

  it('matches titles loosely', () => {
    const s = setup();
    for (const t of ['laws', 'LAWS', 'the law book', 'rules']) expect(s.read(t).message, t).toContain(LAWS_TEXT);
    for (const t of ['map', 'Map of the Island', 'island map']) expect(s.read(t).message, t).toContain('"Map of the island"');
    for (const t of ['fish', 'plants', 'plants and fish', 'food']) expect(s.read(t).message, t).toContain('"Plants and fish of the island"');
  });

  it('an unknown or unclear title is refused with the list of books', () => {
    const s = setup();
    const books = 'The shelves hold: Map of the island, Plants and fish of the island, The laws of the island.';
    expect(s.read('cookery')).toEqual({ ok: false, message: `There's no book called "cookery" here. ${books}` });
    expect(s.read('the island')).toEqual({ ok: false, message: `There's no book called "the island" here. ${books}` });
  });

  it("the map book is check_map's list of places", () => {
    const s = setup();
    const map = executeCall(s.ctx, { tool: 'check_map', args: {} }, ALL_TOOLS).message.split('\n').filter((l) => l.startsWith('- '));
    expect(map.length).toBe(s.world.places.length);
    const book = s.read('map').message;
    for (const line of map) expect(book).toContain(line);
  });

  it('the plants and fish book lists what every food gives, from ITEM_DEFS', () => {
    const s = setup();
    const book = s.read('plants and fish').message;
    const foods = Object.values(ITEM_DEFS).filter((d) => d.food);
    expect(foods.length).toBeGreaterThan(3);
    for (const d of foods) expect(book).toContain(`- ${d.name}: +${d.food!.hunger} food`);
    expect(book).not.toContain('sick');                            // without hurtSelf nothing eaten can harm you
    expect(setup(true).read('fish').message).toContain('Raw fish can make you sick.');
  });

  it('walks into the library to a shelf first, then reads', () => {
    const s = setup();
    s.at(s.red, { x: 28, y: 22 });                                  // the square
    const q = new ActionQueue();
    q.accept(s.ctx, [{ tool: 'read_book', args: { title: 'laws' } }], ALL_TOOLS);
    expect(q.current?.kind).toBe('walk');
    const lines = stepUntilIdle(q, s.ctx, ALL_TOOLS, 60);
    expect(lines.at(-1)).toContain(LAWS_TEXT);
    const L = BIG.library;
    expect(s.red.pos.x > L.x0 && s.red.pos.x < L.x1 && s.red.pos.y > L.y0 && s.red.pos.y < L.y1).toBe(true);
  });

  it('can\'t be read through the library wall', () => {
    const s = setup();
    s.at(s.red, { x: BIG.library.x0 - 0.5, y: 21 });                 // outside the west wall, 3.5 m from the middle shelf
    const r = s.read('laws');
    expect(r.activity).toBeDefined();
  });
});
