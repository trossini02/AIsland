import { describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import type { ItemKind, WorldObject } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { computeBehaviour } from '../../run/trackers';
import { TOOL_CATALOGUE } from '../../shared/toolCatalogue';
import { ownerOfCell } from '../law/crimes';
import { Homes, homeOwnerAt } from '../law/homes';
import { MUSIC } from '../music';
import { Sightings } from '../sightings';
import { makeWorld } from '../testing';
import { CELL } from '../voxels';
import type { World } from '../world';
import { ARRANGE, PATTERN, PATTERN_KEY, SHAPES, parseRows } from './art';
import { ALL_TOOLS } from './index';
import { makeParty, type Party, type PartyName } from './party';

// Task 7.4, batch C (spec §12.3): arrange, build_sandcastle, make_instrument and play_music.

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);
const objectsOf = (w: World, kind: string): WorldObject[] => [...w.objects.values()].filter((o) => o.kind === kind);

/** A held item of `kind`, the holder's own. */
function hold(p: Party, name: PartyName, kind: ItemKind): string {
  const a = p.body(name);
  const it = p.world.addItem(kind, { ...a.pos });
  it.heldBy = a.id;
  it.owner = a.id;
  a.inventory.push(it.id);
  return it.id;
}

/** An item of `kind` lying at (x, y), nobody's unless `owner` says. */
function lay(p: Party, kind: ItemKind, x: number, y: number, owner: string | null = null): string {
  const it = p.world.addItem(kind, { x, y, h: p.world.grid.standH(x, y) });
  it.owner = owner as typeof it.owner;
  return it.id;
}

/**
 * A chest at (x, y) holding things of `kinds`, each owned by `owner`; whose the chest is comes from the homes (`homesOf`),
 * or it is a common chest (Task 3.7) with `common`.
 */
function chestAt(p: Party, x: number, y: number, kinds: ItemKind[], owner: string | null = null, common = false): WorldObject {
  const h = p.world.grid.standH(x, y);
  const items = kinds.map((kind) => {
    const it = p.world.addItem(kind, { x, y, h });
    it.owner = owner as typeof it.owner;
    p.world.removeItem(it.id);                                        // a chest keeps its things out of the world
    return it;
  });
  return p.world.addObject('chest', 'chest', { x, y, h }, 0.5, { items, ...(common ? { common: true } : {}) });
}

/** Puts a thing of `kind` owned by `owner` into the chest (as kept there, out of the world); returns its id. */
function keepIn(p: Party, chest: WorldObject, kind: ItemKind, owner: string | null): string {
  const it = p.world.addItem(kind, { ...chest.pos });
  it.owner = owner as typeof it.owner;
  p.world.removeItem(it.id);
  chest.state.items = [...(chest.state.items as unknown[]), it];
  return it.id;
}

/**
 * Stand-in homes (as the Big island's): each rectangle is one agent's home, its inside. Each is also a home object on the
 * island whose footprint is the rectangle and one voxel round it (Stage 3's `homeOwnerAt` and `chestOwner` read those,
 * the lane merge). `residents`: who lives in whose home besides its owner (Ruling NW), by owner.
 */
function homesOf(p: Party, rects: { owner: string; x0: number; x1: number; y0: number; y1: number }[], residents: Record<string, string> = {}): void {
  const at = (x: number, y: number) => rects.findIndex((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
  rects.forEach((r, i) => p.world.addObject('home', 'home', { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, h: 0 }, 1, {
    owner: r.owner, slot: i + 1, area: { x0: r.x0 - CELL, x1: r.x1 + CELL, y0: r.y0 - CELL, y1: r.y1 + CELL },
  }));
  const homes = {
    ownerAt: (x: number, y: number) => rects[at(x, y)]?.owner ?? null,
    homeAt: (q: { x: number; y: number }) => { const i = at(q.x, q.y); return i < 0 ? null : { id: `home#${i + 1}`, slot: i + 1, owner: rects[i].owner }; },
    residentOf: (owner: string) => residents[owner] ?? null,
  } as unknown as Homes;
  for (const n of ['Red', 'Blue', 'Green', 'Yellow', 'Purple'] as PartyName[]) if (p.run.agents.some((a) => a.name === n)) p.ctx(n).sys.homes = homes;
}

/** Where each cell of a pattern lies (row 1 north, x east, PATTERN.cell apart), filled ones only unless `all`. */
function cellSpots(rows: string[], mid: { x: number; y: number }, all = false): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  rows.forEach((row, r) => [...row].forEach((ch, c) => {
    if (all || ch !== '.') out.push({ x: mid.x + (c - (row.length - 1) / 2) * PATTERN.cell, y: mid.y + (r - (rows.length - 1) / 2) * PATTERN.cell });
  }));
  return out;
}

/** Turns the top layer of the flat island into sand from (x0, y0) to (x1, y1): a beach. */
function sandPatch(w: World, x0: number, y0: number, x1: number, y1: number): void {
  const k = w.grid.cellOf(0, 0, w.grid.standH(0, 0) - 0.1)[2];
  const [i0, j0] = w.grid.cellOf(x0, y0, 0);
  const [i1, j1] = w.grid.cellOf(x1, y1, 0);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) w.grid.set(i, j, k, B.Sand);
}

describe('arrange', () => {
  it('lays 3 held and 5 nearby shells out in a heart 2 m ahead; others see it; it goes once fewer than 3 stay in place', () => {
    const p = makeParty(2);
    const red = p.place('Red', 0, 0);
    p.place('Blue', 4, 0);
    red.facing = 0;                                                   // north
    for (let n = 0; n < 3; n++) hold(p, 'Red', 'shell');
    const ground = [lay(p, 'shell', 1, 1), lay(p, 'shell', -1, 1), lay(p, 'shell', 2, 0), lay(p, 'shell', 0, 2.5), lay(p, 'shell', -2, -1, 'agent-2')];
    const far = lay(p, 'shell', 6, 0);                                // too far to use
    expect(p.decide('Red', [call('arrange', { shape: 'heart' })])).toEqual([]);
    expect(p.q('Red').busy(p.ctx('Red'))?.what).toBe('arranging a heart');
    const lines = p.tick(ARRANGE.seconds + 0.5).Red;
    expect(lines).toEqual(['arrange: You arranged 8 shells into a heart.']);
    const [heart] = objectsOf(p.world, 'arrangement');
    expect(heart.state).toMatchObject({ shape: 'heart', maker: 'agent-1' });
    const placed = heart.state.items as { id: string; x: number; y: number }[];
    expect(placed).toHaveLength(8);
    expect(red.inventory).toEqual([]);
    for (const { id, x, y } of placed) {
      const it = p.world.items.get(id)!;
      expect(it.heldBy, id).toBeNull();
      expect(dist2(it.pos, { x, y }), id).toBeLessThanOrEqual(0.3);
      expect(Math.abs(it.pos.h - p.world.grid.standH(x, y)), id).toBeLessThan(0.01);
    }
    // Laid out 2 m in front: its middle lies about 2 m north of Red.
    expect(dist2(heart.pos, { x: 0, y: -2 })).toBeLessThan(0.6);
    expect(placed.map((s) => s.id).sort()).toEqual(expect.arrayContaining(ground));
    // Moving a thing isn't taking it: Blue's shell is still Blue's, and nothing was stolen.
    expect(p.world.items.get(ground[4])!.owner).toBe('agent-2');
    expect(ofType(p, 'take')).toEqual([]);
    expect(ofType(p, 'crime')).toEqual([]);
    const blueSees = p.obs('Blue');
    expect(blueSees).toMatch(new RegExp(`- ${heart.id} \\(arrangement\\) [^\\n]*: a heart of 8 shells, made by Red\\n`));
    // Ruling NX: its line stands for the shells lying in place, which aren't listed one by one; a shell in no art is.
    for (const { id } of placed) expect(blueSees).not.toMatch(new RegExp(`- ${id} `));
    expect(blueSees).toContain(`- ${far} (shell) `);
    expect(p.obs('Red')).toContain(': a heart of 8 shells, made by you');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(1);

    // Picking up 6 of them leaves 2 in place: the arrangement is gone.
    const blue = p.body('Blue');
    for (const { id } of placed.slice(0, 6)) {
      const it = p.world.items.get(id)!;
      it.heldBy = blue.id;
      blue.inventory.push(id);
    }
    p.tick(0.2);
    expect(objectsOf(p.world, 'arrangement')).toEqual([]);
  });

  it('a mix of kinds is "things"; a letter uses its dots; at most 24 are used', () => {
    const p = makeParty(1);
    const red = p.place('Red', 0, 0);
    red.facing = 90;                                                  // east
    hold(p, 'Red', 'stone');
    hold(p, 'Red', 'stick');
    for (let n = 0; n < 4; n++) lay(p, 'block', 0.5 * n - 1, 1.5);
    p.decide('Red', [call('arrange', { shape: 'circle' })]);
    expect(p.tick(ARRANGE.seconds + 0.5).Red).toEqual(['arrange: You arranged 6 things into a circle.']);
    const [circle] = objectsOf(p.world, 'arrangement');
    expect(dist2(circle.pos, { x: 2, y: 0 })).toBeLessThan(0.6);       // 2 m east, the way Red faces
    // Its line in YOU SEE names each kind (Ruling NX: it stands for its things, which aren't listed one by one).
    expect(p.obs('Red')).toContain(': a circle of 1 stone, 1 stick and 4 blocks, made by you');

    const q = makeParty(1);
    q.place('Red', 0, 0).facing = 0;
    for (let n = 0; n < 30; n++) lay(q, 'stone', -1.5 + 0.1 * n, 1);
    q.decide('Red', [call('arrange', { shape: 'l' })]);
    expect(q.tick(ARRANGE.seconds + 0.5).Red).toEqual(['arrange: You arranged 11 stones into the letter L.']);
    q.decide('Red', [call('arrange', { shape: 'spiral' })]);
    expect(q.tick(ARRANGE.seconds + 0.5).Red).toEqual([`arrange: You arranged ${ARRANGE.max} stones into a spiral.`]);
  });

  it('a thing nobody owned that lay in Blue\'s home stays Blue\'s once it is moved (Ruling CH, as kick)', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0).facing = 0;
    p.place('Blue', 10, 10);
    // Blue's home covers x 1..3, y -1..1 (a stand-in for the Big island's homes).
    p.ctx('Red').sys.homes = { ownerAt: (x: number, y: number) => (x > 1 && x < 3 && y > -1 && y < 1 ? 'agent-2' : null) } as unknown as Homes;
    const inHome = lay(p, 'shell', 2, 0);
    for (let n = 0; n < 4; n++) hold(p, 'Red', 'shell');
    p.decide('Red', [call('arrange', { shape: 'line' })]);
    expect(p.tick(ARRANGE.seconds + 0.5).Red).toEqual(['arrange: You arranged 5 shells into a line.']);
    const it = p.world.items.get(inHome)!;
    expect(it.pos.y).toBeLessThan(-1);                                // moved out of the home
    expect(it.owner).toBe('agent-2');
    expect(ofType(p, 'crime')).toEqual([]);
  });

  // Ruling OU: its manual line says what laying a thing down does to whose it is (Task 3.8, P7: letGo); H1: in a home, its
  // owner's (Ruling CH), so in someone else's home too; housekeeping part 2 (Ruling PA): but where it lives, its own, so for
  // a partner who moved in too (Ruling NW).
  it("says what the code does: its own things laid outside a home are nobody's, in a home its owner's, where it lives its own; another's stay theirs", () => {
    expect(ALL_TOOLS.find((t) => t.name === 'arrange')!.description).toBe('Lay out stones, shells, sticks, logs, planks, stone blocks '
      + 'or blocks on the ground 2 m ahead of you in that shape: 5 to 24 of them, held first, then ones lying within 3 m. '
      + "Yours become nobody's, in a home its owner's (yours where you live); others' stay theirs. 20 s.");
    const p = makeParty(2);
    p.place('Red', 0, 0).facing = 0;
    p.place('Blue', 10, 10);
    const own = [0, 1, 2, 3].map(() => hold(p, 'Red', 'shell'));
    const blues = lay(p, 'shell', 1, 0, 'agent-2');
    p.decide('Red', [call('arrange', { shape: 'line' })]);
    expect(p.tick(ARRANGE.seconds + 0.5).Red).toEqual(['arrange: You arranged 5 shells into a line.']);
    for (const id of own) expect(p.world.items.get(id)!.owner, id).toBeNull();
    expect(p.world.items.get(blues)!.owner).toBe('agent-2');
  });

  it('refuses a shape that is not one, and too few things', () => {
    expect(SHAPES).toEqual(['heart', 'circle', 'line', 'star', 'spiral']);
    expect(ARRANGE.min).toBe(5);                                      // Task 3.6: the bag holds piles, so a plain 5
    const p = makeParty(1);
    p.place('Red', 0, 0);
    for (let n = 0; n < 3; n++) hold(p, 'Red', 'shell');
    const bad = { ok: false, message: 'shape must be heart, circle, line, star, spiral or one letter from A to Z.' };
    expect(p.call('Red', 'arrange', { shape: 'triangle' })).toEqual(bad);
    expect(p.call('Red', 'arrange', { shape: 'AB' })).toEqual(bad);
    expect(p.call('Red', 'arrange', { shape: '7' })).toEqual(bad);
    const few = (is: string) => ({ ok: false, message: `You need at least 5 things to arrange, and only ${is} here. `
      + `Stones, shells, sticks, logs, planks, stone blocks and blocks count, in your bag or lying within 3 m.` });
    expect(p.call('Red', 'arrange', { shape: 'star' })).toEqual(few('3 shells are'));
    lay(p, 'berries', 1, 0);                                          // not something to arrange
    expect(p.call('Red', 'arrange', { shape: 'star' }).ok).toBe(false);
    lay(p, 'stick', 1, 0);
    expect(p.call('Red', 'arrange', { shape: 'star' }).ok).toBe(false);
    lay(p, 'stick', 1.2, 0);
    expect(p.call('Red', 'arrange', { shape: 'star' }).ok).toBe(true);
  });

  it('arranges five sticks carried in the bag', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0).facing = 90;
    for (let n = 0; n < 5; n++) hold(p, 'Red', 'stick');
    p.decide('Red', [call('arrange', { shape: 'circle' })]);
    expect(p.tick(ARRANGE.seconds + 0.5).Red).toEqual(['arrange: You arranged 5 sticks into a circle.']);
    expect(p.body('Red').inventory).toEqual([]);
  });

  it("Purple's 2 logs and 2 sticks make a circle with one more stick (Task 3.6: five at least)", () => {
    const p = makeParty(1);
    p.place('Red', 0, 0).facing = 0;
    hold(p, 'Red', 'log'); hold(p, 'Red', 'log'); hold(p, 'Red', 'stick'); hold(p, 'Red', 'stick');
    expect(p.call('Red', 'arrange', { shape: 'circle' }).ok).toBe(false);
    hold(p, 'Red', 'stick');
    p.decide('Red', [call('arrange', { shape: 'circle' })]);
    expect(p.tick(ARRANGE.seconds + 0.5).Red).toEqual(['arrange: You arranged 5 things into a circle.']);
    for (const kind of ['plank', 'stone_block'] as const) {
      const q = makeParty(1);
      q.place('Red', 0, 0);
      for (let n = 0; n < 5; n++) lay(q, kind, 0.5 * n - 1, 1);
      expect(q.call('Red', 'arrange', { shape: 'line' }).ok).toBe(true);
    }
  });

  it('says what counts when there are too few, and what held does not', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    hold(p, 'Red', 'stick'); hold(p, 'Red', 'berries'); hold(p, 'Red', 'berries');
    expect(p.call('Red', 'arrange', { shape: 'star' })).toEqual({ ok: false, message: 'You need at least 5 things to arrange, and only 1 stick is here. '
      + "Stones, shells, sticks, logs, planks, stone blocks and blocks count, in your bag or lying within 3 m. Berries don't count." });
    const r = makeParty(1);
    r.place('Red', 0, 0);
    hold(r, 'Red', 'berries'); hold(r, 'Red', 'torch');
    expect(r.call('Red', 'arrange', { shape: 'star' }).message).toMatch(/ Berries and torches don't count\.$/);
    hold(r, 'Red', 'fish'); hold(r, 'Red', 'juice');                                    // the bag's own plurals (pluralOf)
    expect(r.call('Red', 'arrange', { shape: 'star' }).message).toMatch(/ Berries, torches, fish and cups of juice don't count\.$/);
    const q = makeParty(1);
    q.place('Red', 0, 0);
    expect(q.call('Red', 'arrange', { shape: 'star' }).message).toMatch(/^You need at least 5 things to arrange, and none are here\. /);
  });
});

describe('build_sandcastle', () => {
  it('on the beach: 40 sand cells, each the builder\'s; smashing one is vandalism against Red', () => {
    const w = makeWorld('flat');
    sandPatch(w, -5, -6, 5, 3);
    const p = makeParty(2, w);
    const red = p.place('Red', 0, 0);
    red.facing = 0;
    p.place('Blue', 1.5, -1);
    w.takeDelta();
    expect(p.decide('Red', [call('build_sandcastle')])).toEqual([]);
    expect(p.tick(30.5).Red).toEqual(['build_sandcastle: You built a sandcastle.']);
    const sand = w.takeDelta().blocks.filter(([, b]) => b === B.Sand);
    expect(sand).toHaveLength(40);
    for (const [cell] of sand) expect(ownerOfCell(w, cell)).toBe('agent-1');
    const [castle] = objectsOf(w, 'sandcastle');
    expect(castle.state.maker).toBe('agent-1');
    expect(dist2(castle.pos, { x: 0, y: -2 })).toBeLessThan(0.3);
    // A tower at each corner: the castle is 4 cells high there and 2 in the middle.
    const top = (x: number, y: number) => { const [i, j] = w.grid.cellOf(x, y, 0); return w.grid.topSolid(i, j); };
    const ground = top(3, 3);
    expect(top(-0.4, -2.4) - ground).toBe(4);
    expect(top(0.1, -2.1) - ground).toBe(2);
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(1);

    // The castle cell nearest Blue, low enough to reach.
    const blue = p.place('Blue', 0.9, -2);
    const centre = (cell: number) => w.grid.centerOf(...w.grid.fromIndex(cell));
    const cell = sand.map(([n]) => n).filter((n) => centre(n).h < blue.pos.h + 1).sort((a, b) => dist2(centre(a), blue.pos) - dist2(centre(b), blue.pos))[0];
    const c = centre(cell);
    const smashed = p.call('Blue', 'smash', { target: `${c.x},${c.y},${c.h}` });
    expect(smashed.ok, smashed.message).toBe(true);
    expect(ofType(p, 'crime')).toEqual([expect.objectContaining({ kind: 'vandalism', offender: 'agent-2', victim: 'agent-1' })]);
  });

  it('needs sand underfoot and room; it is refused on grass, where someone stands and on the track', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0).facing = 0;
    expect(p.call('Red', 'build_sandcastle')).toEqual({ ok: false, message: 'You need to stand on sand.' });
    const w = makeWorld('flat');
    sandPatch(w, -5, -6, 5, 3);
    const q = makeParty(2, w);
    q.place('Red', 0, 0).facing = 0;
    q.place('Blue', 0.1, -2.1);
    expect(q.call('Red', 'build_sandcastle')).toEqual({ ok: false, message: 'Blue is standing there.' });
    q.place('Blue', 4, 0);
    const k = w.grid.cellOf(0, 0, w.grid.standH(0, 0) - 0.1)[2];
    const [ti, tj] = w.grid.cellOf(0.3, -2.3, 0);
    w.grid.set(ti, tj, k, B.Track);
    expect(q.call('Red', 'build_sandcastle')).toEqual({ ok: false, message: "The running track can't be changed." });
  });
});

// Task 4.9 (spec §6 item 4.6): build_pattern lays a small grid of things in one action.
describe('build_pattern', () => {
  const sameSpots = (a: { x: number; y: number }[], b: { x: number; y: number }[]) => {
    const key = (q: { x: number; y: number }) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`;
    expect(a.map(key).sort()).toEqual(b.map(key).sort());
  };

  it('is an art tool for every model, off in Classic, whose manual line names no other tool', () => {
    const def = ALL_TOOLS.find((t) => t.name === 'build_pattern')!;
    expect([def.kind, def.category, def.stage, def.sinceRules, def.describe]).toEqual(['activity', 'playing', 7, 4, undefined]);
    expect(TOOL_CATALOGUE.build_pattern).toEqual({ group: 'art', summary: 'Lay stones, shells and other things out flat in a grid pattern.', needs: null, extra: true, sinceRules: 4 });
    // Task 4.12's shorter copy: how rows are drawn is the `rows` param's own words, said once.
    expect(def.description).toBe('Lay things out flat in a pattern, like S.S/.S./S.S (up to 7 by 7). '
      + 'S stone, H shell, K stick, F flowers, B block, P plank, L log, Q stone block; . is empty. '
      + "Uses what you carry, what lies within 3 m, and what is yours or nobody's in your own or a common chest within reach.");   // Ruling NZ
    expect(def.params).toEqual({
      place: { type: 'string', required: true, description: 'Where its middle goes: a place, an id or x,y.' },
      rows: { type: 'string', required: true, description: 'The grid, north row first, rows split by /.' },
      title: { type: 'string', description: 'What it shows, at most 40 characters.' },
    });
    const others = ALL_TOOLS.map((t) => t.name).filter((n) => n !== 'build_pattern' && new RegExp(`\\b${n}\\b`, 'i').test(def.description));
    expect(others).toEqual([]);
  });

  it('parses rows and pads short ones', () => {
    expect(PATTERN).toEqual({ max: 7, cell: 0.5, secondsEach: 1.5, minSeconds: 10 });
    expect(PATTERN_KEY).toEqual({ S: 'stone', H: 'shell', K: 'stick', F: 'flowers', B: 'block', P: 'plank', L: 'log', Q: 'stone_block' });
    expect(parseRows('S.S/.S./S.S')).toEqual(['S.S', '.S.', 'S.S']);
    expect(parseRows(' s.s / .s/ S ')).toEqual(['S.S', '.S.', 'S..']);
    expect(parseRows('HHKK/F')).toEqual(['HHKK', 'F...']);
    expect(parseRows('SSSSSSS/SSSSSSS/SSSSSSS/SSSSSSS/SSSSSSS/SSSSSSS/SSSSSSS')).toHaveLength(7);
    expect(parseRows('bplq')).toEqual(['BPLQ']);
  });

  it('refuses 8 rows, an unknown letter and a single thing', () => {
    const grid = { ok: false, message: 'rows is a grid of up to 7 rows of up to 7 letters, split by /, like S.S/.S./S.S.' };
    const letters = { ok: false, message: 'Use only these letters in rows: S, H, K, F, B, P, L, Q, and . for an empty spot.' };
    const one = { ok: false, message: 'A pattern needs at least 2 things.' };
    expect(parseRows('S/S/S/S/S/S/S/S')).toEqual(grid);
    expect(parseRows('SSSSSSSS')).toEqual(grid);
    expect(parseRows('')).toEqual(grid);
    expect(parseRows('S//S')).toEqual(grid);
    expect(parseRows('SX')).toEqual(letters);
    expect(parseRows('S S')).toEqual(letters);
    expect(parseRows('S../...')).toEqual(one);
    const p = makeParty(1);
    p.place('Red', 0, 0);
    hold(p, 'Red', 'stone'); hold(p, 'Red', 'stone');
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'S/S/S/S/S/S/S/S' })).toEqual(grid);
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SZ' })).toEqual(letters);
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'S..' })).toEqual(one);
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SS', title: 'x'.repeat(41) }))
      .toEqual({ ok: false, message: 'That title is too long: at most 40 characters.' });
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SS', title: '🌞'.repeat(40) }).ok).toBe(true);   // 40 by code point
  });

  it('lays a 3×3 S.S/.S./S.S pattern with row 1 to the north', () => {
    const p = makeParty(2);
    const red = p.place('Red', 0, 0);
    p.place('Blue', 4, 0);
    for (let n = 0; n < 4; n++) hold(p, 'Red', 'stone');
    lay(p, 'stone', 1, 0.5);
    expect(p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'S.S/.S./S.S' })])).toEqual([]);
    expect(p.q('Red').busy(p.ctx('Red'))?.what).toBe('laying out a pattern');
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 5 stones.']);
    const [pattern] = objectsOf(p.world, 'arrangement');
    expect(pattern.state).toMatchObject({ shape: 'pattern', rows: ['S.S', '.S.', 'S.S'], title: null, maker: 'agent-1' });
    expect(dist2(pattern.pos, { x: 0, y: -1.5 })).toBeLessThan(1e-9);
    const placed = pattern.state.items as { id: string; x: number; y: number }[];
    // Row 1 is the north row (−y): two stones at y −2, one in the middle at −1.5, two at −1; columns 0.5 m apart, x east.
    const at = placed.map(({ id }) => p.world.items.get(id)!.pos);
    sameSpots(at, [{ x: -0.5, y: -2 }, { x: 0.5, y: -2 }, { x: 0, y: -1.5 }, { x: -0.5, y: -1 }, { x: 0.5, y: -1 }]);
    for (const q of at) expect(Math.abs(q.h - p.world.grid.standH(q.x, q.y))).toBeLessThan(0.01);
    expect(red.inventory).toEqual([]);
    expect(p.obs('Blue')).toMatch(new RegExp(`- ${pattern.id} \\(arrangement\\) [^\\n]*: a pattern of 5 stones, made by Red\\n`));
    expect(p.obs('Red')).toContain(': a pattern of 5 stones, made by you');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(1);
  });

  it('a pattern at the lake lands on the shore, not in the water', () => {
    const w = makeWorld('full');
    const p = makeParty(1, w);
    const lake = w.places.find((pl) => pl.aliases.includes('lake'))!;
    for (let n = 0; n < 4; n++) hold(p, 'Red', 'stone');
    const rows = ['S.S', '...', 'S.S'];
    const set = p.decide('Red', [call('build_pattern', { place: 'the lake', rows: rows.join('/') })]);
    expect(set).toEqual([]);
    expect(p.q('Red').busy(p.ctx('Red'))?.what).toMatch(/^walking to the spot/);
    const lines = p.tick(60).Red;
    expect(lines).toEqual(['build_pattern: You reached the spot.', 'build_pattern: You laid out a pattern of 4 stones.']);
    const [pattern] = objectsOf(w, 'arrangement');
    for (const q of cellSpots(rows, pattern.pos, true)) {
      expect(w.isWater(q.x, q.y), `${q.x},${q.y}`).toBe(false);
      expect(dist2(q, lake.center), `${q.x},${q.y}`).toBeLessThanOrEqual(lake.radius + 3 + 1e-6);
    }
    const placed = (pattern.state.items as { id: string }[]).map(({ id }) => w.items.get(id)!.pos);
    sameSpots(placed, cellSpots(rows, pattern.pos));
    expect(dist2(p.body('Red').pos, pattern.pos)).toBeLessThanOrEqual(2);
  });

  it("a place's spot is never in another agent's home; a typed x,y there is the agent's own choice", () => {
    const p = makeParty(2);
    p.world.places.push({ name: 'yard', aliases: [], center: { x: 0, y: -3 }, radius: 1, description: 'A yard.' });
    p.place('Red', 0, -1.5);
    p.place('Blue', 20, 20);
    homesOf(p, [{ owner: 'agent-2', x0: -10, x1: 10, y0: -2.5, y1: -0.5 }]);   // Blue's home: a strip Red stands in
    for (let n = 0; n < 4; n++) hold(p, 'Red', 'stone');
    p.decide('Red', [call('build_pattern', { place: 'the yard', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    const [found] = objectsOf(p.world, 'arrangement');
    for (const q of cellSpots(['SS'], found.pos)) expect(q.y < -2.5 || q.y > -0.5, `${q.x},${q.y}`).toBe(true);
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    expect(objectsOf(p.world, 'arrangement').map((o) => [o.pos.x, o.pos.y])).toContainEqual([0, -1.5]);
  });

  it('takes stones from the bag, then lying ones, then its own chest', () => {
    const p = makeParty(2);
    const red = p.place('Red', 0, 0);
    p.place('Blue', 20, 20);
    homesOf(p, [{ owner: 'agent-1', x0: -3, x1: 3, y0: -0.2, y1: 3 }, { owner: 'agent-2', x0: 18, x1: 22, y0: 18, y1: 22 }]);
    const held = [hold(p, 'Red', 'stone'), hold(p, 'Red', 'stone')];
    const berries = hold(p, 'Red', 'berries');
    const lying = [lay(p, 'stone', 1, 0.5), lay(p, 'stone', -1, 0.5)];
    const far = lay(p, 'stone', 4, 0);                                // beyond 3 m
    const chest = chestAt(p, 0, 1, ['stone', 'stone', 'stone'], 'agent-1');
    const fromChest = (chest.state.items as { id: string }[]).map((it) => it.id);
    p.decide('Red', [call('build_pattern', { place: '0,-1', rows: 'SSS/SSS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 6 stones.']);
    const [pattern] = objectsOf(p.world, 'arrangement');
    const used = (pattern.state.items as { id: string }[]).map((it) => it.id);
    expect(used).toEqual(expect.arrayContaining([...held, ...lying]));
    expect(used.filter((id) => fromChest.includes(id))).toHaveLength(2);
    expect(used).not.toContain(far);
    expect(chest.state.items as unknown[]).toHaveLength(1);
    expect(red.inventory).toEqual([berries]);
    for (const id of used) {
      expect(p.world.items.get(id)!.heldBy).toBeNull();
      // Laid down outside its home (the pattern lies north of it), Red's own things are nobody's now (Task 3.8, P7: letGo).
      expect(p.world.items.get(id)!.owner).toBeNull();
    }
    expect(ofType(p, 'take')).toEqual([]);
    expect(ofType(p, 'crime')).toEqual([]);
  });

  it("never uses Blue's private chest: says what is missing", () => {
    const p = makeParty(2);
    p.place('Red', 0, 0.5);
    p.place('Blue', 20, 20);
    homesOf(p, [{ owner: 'agent-2', x0: -3, x1: 3, y0: 0, y1: 3 }]);
    hold(p, 'Red', 'stone');
    lay(p, 'stone', 1, 0.5);
    const chest = chestAt(p, 0, 1.5, ['stone', 'stone', 'stone', 'shell', 'shell'], 'agent-2');
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SSS/SHH' }))
      .toEqual({ ok: false, message: 'You need 2 stones and 2 shells more for that.' });
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SSH' })).toEqual({ ok: false, message: 'You need 1 shell more for that.' });
    expect(chest.state.items as unknown[]).toHaveLength(5);
    expect(objectsOf(p.world, 'arrangement')).toEqual([]);
  });

  it('takes 1.5 s a thing, at least 10 s', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    hold(p, 'Red', 'shell'); hold(p, 'Red', 'shell');
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'HH' })]);
    expect(p.q('Red').busy(p.ctx('Red'))).toEqual({ what: 'laying out a pattern', left: 10, unit: 's' });
    expect(p.tick(9.8).Red).toEqual([]);
    expect(p.tick(0.4).Red).toEqual(['build_pattern: You laid out a pattern of 2 shells.']);

    const q = makeParty(1);
    q.place('Red', 0, 0);
    for (let n = 0; n < 4; n++) hold(q, 'Red', 'stick');
    for (let n = 0; n < 4; n++) lay(q, 'stick', -1.5 + n, 1);
    q.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'KKKK/KKKK' })]);
    expect(q.q('Red').busy(q.ctx('Red'))).toEqual({ what: 'laying out a pattern', left: 12, unit: 's' });
    expect(q.tick(11.8).Red).toEqual([]);
    expect(q.tick(0.4).Red).toEqual(['build_pattern: You laid out a pattern of 8 sticks.']);
  });

  it('a two-thing pattern stays until one of its things is moved; flowers are flowers', () => {
    const p = makeParty(1);
    const red = p.place('Red', 0, 0);
    hold(p, 'Red', 'flowers'); hold(p, 'Red', 'flowers');
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'F/F' })]);
    // Counted in the bag's pile words (Task 3.6's pluralOf, the lane merge): "2 bunches of flowers".
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 bunches of flowers.']);
    p.tick(1);
    const [pattern] = objectsOf(p.world, 'arrangement');
    expect(pattern).toBeDefined();
    const [first] = pattern.state.items as { id: string }[];
    const it = p.world.items.get(first.id)!;
    it.heldBy = red.id;
    red.inventory.push(it.id);
    p.tick(0.2);
    expect(objectsOf(p.world, 'arrangement')).toEqual([]);
  });

  // Review 1, Important 1: an agent's name is not a place, so it is no free walk to wherever that agent is.
  it("an agent's name is no place for a pattern: refused at once, and nobody walks", () => {
    const p = makeParty(2);
    const red = p.place('Red', 0, 0);
    p.place('Blue', 15, 10);
    const where = { ok: false, message: 'Say where its middle goes: a place name, an id or x,y.' };
    expect(p.call('Red', 'build_pattern', { place: 'Blue', rows: 'SS' })).toEqual(where);   // empty hands: no walk to Blue
    hold(p, 'Red', 'stone'); hold(p, 'Red', 'stone');
    expect(p.call('Red', 'build_pattern', { place: 'blue', rows: 'SS' })).toEqual(where);
    expect(p.call('Red', 'build_pattern', { place: ' ', rows: 'SS' })).toEqual(where);
    expect(p.decide('Red', [call('build_pattern', { place: 'Blue', rows: 'SS' })])).toEqual([`build_pattern: ${where.message}`]);
    expect(p.q('Red').busy(p.ctx('Red'))).toBeFalsy();
    p.tick(5);
    expect([red.pos.x, red.pos.y]).toEqual([0, 0]);
    expect(red.inventory).toHaveLength(2);
    expect(objectsOf(p.world, 'arrangement')).toEqual([]);
  });

  it('uses what it carries before what lies near, and the nearest lying thing first', () => {
    const p = makeParty(1);
    const red = p.place('Red', 0, 0);
    const held = hold(p, 'Red', 'stone');
    const near = lay(p, 'stone', 0.5, 0.5);
    const farther = lay(p, 'stone', 2, 1);
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    const used = (objectsOf(p.world, 'arrangement')[0].state.items as { id: string }[]).map((s) => s.id);
    expect(used.sort()).toEqual([held, near].sort());
    expect(p.world.items.get(farther)!.pos).toMatchObject({ x: 2, y: 1 });
    expect(red.inventory).toEqual([]);
  });

  it('uses a common chest within reach too', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 20, 20);
    homesOf(p, [{ owner: 'agent-2', x0: 18, x1: 22, y0: 18, y1: 22 }]);   // the chest stands in no home: nobody's
    const chest = chestAt(p, 0, 1, ['stone', 'shell', 'stone']);
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    expect((chest.state.items as { kind: string }[]).map((it) => it.kind)).toEqual(['shell']);
    const [pattern] = objectsOf(p.world, 'arrangement');
    for (const { id } of pattern.state.items as { id: string }[]) expect(p.world.items.get(id)!.heldBy).toBeNull();
    expect(ofType(p, 'take')).toEqual([]);
    expect(ofType(p, 'crime')).toEqual([]);
  });

  // Ruling NZ (the lane merge): from a chest, only the agent's own things, and nobody's in a common chest, as a counted
  // take_from takes (Ruling NL); its own chest, the home it shares (Ruling NW) and a common chest, in the chest's room (NV).
  it("takes nobody's and its own things from a common chest, never another's", () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 20, 20);
    const chest = chestAt(p, 0, 1, ['stone'], null, true);
    keepIn(p, chest, 'stone', 'agent-1');
    const blues = keepIn(p, chest, 'stone', 'agent-2');
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SSS' })).toEqual({ ok: false, message: 'You need 1 stone more for that.' });
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    expect((chest.state.items as { id: string }[]).map((it) => it.id)).toEqual([blues]);   // Blue's stays in the chest
    expect(ofType(p, 'crime')).toEqual([]);
  });

  it("takes only its own things from its own chest: never another's thing kept there", () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 20, 20);
    homesOf(p, [{ owner: 'agent-1', x0: -3, x1: 3, y0: -0.2, y1: 3 }]);
    const chest = chestAt(p, 0, 1, ['stone'], 'agent-1');
    keepIn(p, chest, 'stone', 'agent-2');                             // Blue's, kept in Red's chest
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SS' })).toEqual({ ok: false, message: 'You need 1 stone more for that.' });
    expect(chest.state.items as unknown[]).toHaveLength(2);
  });

  it("a partner who moved in uses its own things in the shared chest, not the home owner's (Rulings NW, NZ)", () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 20, 20);
    homesOf(p, [{ owner: 'agent-2', x0: -3, x1: 3, y0: -0.2, y1: 3 }], { 'agent-2': 'agent-1' });   // Red lives in Blue's home
    const chest = chestAt(p, 0, 1, ['stone', 'stone'], 'agent-1');
    const blues = keepIn(p, chest, 'stone', 'agent-2');
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SSS' })).toEqual({ ok: false, message: 'You need 1 stone more for that.' });
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    expect((chest.state.items as { id: string }[]).map((it) => it.id)).toEqual([blues]);
  });

  // M2 review, Minor 8: the home a partner moved into is its home too (Ruling NW), so a place's spot may lie there.
  it("a partner who moved in may lay a pattern in the home it shares: a place's spot there is no one else's home", () => {
    const p = makeParty(2);
    p.world.places.push({ name: 'yard', aliases: [], center: { x: 0, y: -3 }, radius: 1, description: 'A yard.' });
    p.place('Red', 0, -1.5);
    p.place('Blue', 20, 20);
    homesOf(p, [{ owner: 'agent-2', x0: -10, x1: 10, y0: -2.5, y1: -0.5 }], { 'agent-2': 'agent-1' });   // Red lives in Blue's home
    for (let n = 0; n < 2; n++) hold(p, 'Red', 'stone');
    p.decide('Red', [call('build_pattern', { place: 'the yard', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    const [found] = objectsOf(p.world, 'arrangement');
    for (const q of cellSpots(['SS'], found.pos)) expect(homeOwnerAt(p.world, q), `${q.x},${q.y}`).toBe('agent-2');   // where Red stands
  });

  // Ruling NV: a chest it may use (here a common one) is no use through a wall: the wall test of the chest's room rule.
  it('a common chest behind a wall is out of reach: its things are not used; without the wall they are', () => {
    const w = makeWorld('flat');
    const p = makeParty(1, w);
    p.place('Red', 0, 0);
    const chest = chestAt(p, 0, 1.2, ['stone', 'stone']);
    expect(dist2(p.body('Red').pos, chest.pos)).toBeLessThanOrEqual(chest.radius + 1.5);   // within reach but for the wall
    const floor = w.grid.standH(0, 0.6);
    const wall: [number, number, number][] = [];
    for (let x = -1.25; x <= 1.25; x += CELL) for (let h = floor + CELL / 2; h < floor + 2; h += CELL) wall.push(w.grid.cellOf(x, 0.6, h));
    for (const c of wall) w.setBlock(...c, B.StoneBrick);
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'SS' })).toEqual({ ok: false, message: 'You need 2 stones more for that.' });
    expect(chest.state.items as unknown[]).toHaveLength(2);
    for (const c of wall) w.setBlock(...c, B.Air);
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    expect(chest.state.items as unknown[]).toEqual([]);
  });

  it("on a version-2 island, a pattern at its own home's place lies where it can stand, in no one else's home, never on a roof", () => {
    const p = makeParty(2, makeWorld('full'));
    const homes = new Homes(new Sightings());
    homes.assign(p.world, p.run.agents);
    for (const n of ['Red', 'Blue'] as PartyName[]) p.ctx(n).sys.homes = homes;
    const home = [...p.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === 'agent-1')!;
    const place = p.world.places.filter((pl) => homeOwnerAt(p.world, pl.center) === 'agent-1')[0];
    expect(place, 'its home has a place').toBeDefined();
    const red = p.place('Red', home.pos.x + 8, home.pos.y + 8);
    hold(p, 'Red', 'stone'); hold(p, 'Red', 'stone');
    p.decide('Red', [call('build_pattern', { place: place.name, rows: 'SS' })]);
    for (let k = 0; k < 60 && !objectsOf(p.world, 'arrangement').length; k++) p.tick(1);
    const [pattern] = objectsOf(p.world, 'arrangement');
    expect(pattern, place.name).toBeDefined();
    for (const { id } of pattern.state.items as { id: string }[]) {
      const it = p.world.items.get(id)!;
      expect(Math.abs(it.pos.h - red.pos.h), `${id} at its feet's height`).toBeLessThanOrEqual(0.6);
      expect([null, 'agent-1']).toContain(homeOwnerAt(p.world, it.pos));
    }
  });

  it('a walk first keeps the title, cleaned once', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    hold(p, 'Red', 'stone'); hold(p, 'Red', 'stone');
    expect(p.decide('Red', [call('build_pattern', { place: '8,0', rows: 's/s', title: 'Two "eyes"\nup' })])).toEqual([]);
    expect(p.q('Red').busy(p.ctx('Red'))?.what).toMatch(/^walking to the spot/);
    expect(p.tick(30).Red).toEqual(['build_pattern: You reached the spot.', "build_pattern: You laid out 'Two 'eyes' up' (a pattern of 2 stones)."]);
    const [pattern] = objectsOf(p.world, 'arrangement');
    expect(pattern.state).toMatchObject({ shape: 'pattern', rows: ['S', 'S'], title: "Two 'eyes' up", maker: 'agent-1' });
    expect(dist2(pattern.pos, { x: 8, y: 0 })).toBeLessThan(1e-9);
  });

  it('lays blocks, planks, logs and stone blocks too, each at its cell; its line names each kind', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 4, 0);
    (['block', 'plank', 'log', 'stone_block'] as ItemKind[]).forEach((kind, n) => lay(p, kind, -1 + 0.6 * n, 1));
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'BP/LQ' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 4 things.']);
    const [pattern] = objectsOf(p.world, 'arrangement');
    const placed = pattern.state.items as { id: string; x: number; y: number }[];
    expect(placed.map((s) => p.world.items.get(s.id)!.kind)).toEqual(['block', 'plank', 'log', 'stone_block']);
    const spots = cellSpots(['BP', 'LQ'], { x: 0, y: -1.5 });
    placed.forEach((s, k) => {
      expect([s.x, s.y]).toEqual([spots[k].x, spots[k].y]);
      expect(dist2(p.world.items.get(s.id)!.pos, spots[k]), s.id).toBeLessThanOrEqual(0.2);   // a block rests in its voxel's middle
    });
    expect(p.obs('Blue')).toContain(': a pattern of 1 block, 1 plank, 1 log and 1 stone block, made by Red\n');
  });

  it('a pattern cut short makes nothing: no object, no notice, no art', () => {
    const p = makeParty(2);
    const red = p.place('Red', 0, 0);
    p.place('Blue', 4, 0);
    hold(p, 'Red', 'stone'); hold(p, 'Red', 'stone');
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    p.tick(4);
    expect(p.decide('Red', [call('stop')])).toEqual([
      'build_pattern: You stopped laying out a pattern before it was done, because your new actions replaced it.',
      'stop: You stand still.',
    ]);
    p.tick(10);
    expect(objectsOf(p.world, 'arrangement')).toEqual([]);
    expect(red.inventory).toHaveLength(2);
    expect(p.obs('Blue')).not.toContain('made a pattern');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(0);
  });

  // Review 1, Minor 4: a call sent again would re-lay the art's own things, count it again and tell everyone again.
  it('the same pattern again at the same spot is not new art: refused, and nobody is told again (arrange too)', () => {
    const again = { ok: false, message: "There's already that pattern there." };
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 4, 0);
    for (let n = 0; n < 4; n++) hold(p, 'Red', 'stone');
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    expect(p.obs('Blue')).toContain('- Red made a pattern of 2 stones');
    expect(p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })])).toEqual([`build_pattern: ${again.message}`]);
    expect(p.call('Red', 'build_pattern', { place: '0.2,-1.4', rows: 'ss', title: 'Eyes' })).toEqual(again);
    p.tick(11);
    expect(objectsOf(p.world, 'arrangement')).toHaveLength(1);
    expect(p.obs('Blue')).not.toContain('made a pattern');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(1);
    // Another pattern there is new art.
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'S.S' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    expect(objectsOf(p.world, 'arrangement')).toHaveLength(2);

    // By a place's name, from the place's other side: it is where the same pattern already lies, so no walk.
    const q = makeParty(1);
    q.world.places.push({ name: 'yard', aliases: [], center: { x: 0, y: -8 }, radius: 1, description: 'A yard.' });
    q.place('Red', 0, 0);
    for (let n = 0; n < 4; n++) hold(q, 'Red', 'stone');
    q.decide('Red', [call('build_pattern', { place: 'the yard', rows: 'SS' })]);
    expect(q.tick(30).Red).toEqual(['build_pattern: You reached the spot.', 'build_pattern: You laid out a pattern of 2 stones.']);
    const red = q.place('Red', 0, -12);
    expect(q.decide('Red', [call('build_pattern', { place: 'yard', rows: 'SS' })])).toEqual([`build_pattern: ${again.message}`]);
    expect(q.q('Red').busy(q.ctx('Red'))).toBeFalsy();
    expect(objectsOf(q.world, 'arrangement')).toHaveLength(1);
    expect(red.inventory).toHaveLength(2);

    // arrange: the same shape again, from where it stands.
    const r = makeParty(2);
    r.place('Red', 0, 0).facing = 0;
    r.place('Blue', 4, 0);
    for (let n = 0; n < 4; n++) hold(r, 'Red', 'shell');
    lay(r, 'shell', 1, 1);
    r.decide('Red', [call('arrange', { shape: 'circle' })]);
    expect(r.tick(ARRANGE.seconds + 0.5).Red).toEqual(['arrange: You arranged 5 shells into a circle.']);
    expect(r.obs('Blue')).toContain('- Red made a circle of 5 shells');
    expect(r.call('Red', 'arrange', { shape: 'Circle' })).toEqual({ ok: false, message: "There's already a circle there." });
    r.tick(ARRANGE.seconds + 0.5);
    expect(objectsOf(r.world, 'arrangement')).toHaveLength(1);
    expect(r.obs('Blue')).not.toContain('made a circle');
    expect(computeBehaviour(r.events, r.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(1);
  });

  it('one bunch of flowers missing is "1 bunch of flowers", not "1 flowers"', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    hold(p, 'Red', 'flowers');
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'FF' })).toEqual({ ok: false, message: 'You need 1 bunch of flowers more for that.' });
    expect(p.call('Red', 'build_pattern', { place: '0,-1.5', rows: 'FFF/S' })).toEqual({ ok: false, message: 'You need 1 stone and 2 bunches of flowers more for that.' });
  });
});

// Ruling NX (Task 4.9 review 1, Important 2): an artwork's things lying in place are its one line in YOU SEE.
describe('an artwork in YOU SEE', () => {
  it('a 7×7 pattern is one line, so food, a chest and a place 4+ m away still show; its stones can still be picked up by kind', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 4, -1.5);                                        // 4 m east of the pattern's middle
    p.world.places.push({ name: 'yard', aliases: [], center: { x: 4, y: -9 }, radius: 1, description: 'A yard.' });
    for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) lay(p, 'stone', -0.75 + 0.25 * c, 0.25 + 0.25 * r);
    const berries = lay(p, 'berries', 4, 3);                          // 4.5 m south of Blue
    const loose = lay(p, 'stone', 8.5, -1.5);                         // a stone in no artwork, 4.5 m east of Blue
    const chest = chestAt(p, 4, -6.5, []);                            // 5 m north of Blue
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: Array(7).fill('SSSSSSS').join('/') })]);
    expect(p.tick(74).Red).toEqual(['build_pattern: You laid out a pattern of 49 stones.']);
    const [pattern] = objectsOf(p.world, 'arrangement');
    const stones = (pattern.state.items as { id: string }[]).map((s) => s.id);
    expect(stones).toHaveLength(49);
    const blue = p.obs('Blue');
    expect(blue).toMatch(new RegExp(`- ${pattern.id} \\(arrangement\\) 4 m west: a pattern of 49 stones, made by Red\\n`));
    for (const id of stones) expect(blue).not.toMatch(new RegExp(`- ${id} `));
    for (const line of [`- ${berries} (berries) `, `- ${loose} (stone) `, `- ${chest.id} (chest) `, '- yard (place) ']) expect(blue).toContain(line);

    // Its stones can still be picked up by kind (the one at Red's feet), and one moved off its spot is listed again.
    const picked = p.call('Red', 'pick_up', { item: 'stone' });
    expect(picked.ok, picked.message).toBe(true);
    expect(stones).toContain(p.body('Red').inventory[0]);
    const moved = p.world.items.get(stones.find((id) => !p.body('Red').inventory.includes(id))!)!;
    moved.pos = { ...moved.pos, y: moved.pos.y - 1 };
    const after = p.obs('Blue');
    expect(after).toContain(': a pattern of 47 stones, made by Red\n');
    expect(after).toContain(`- ${moved.id} (stone) `);
  });
});

// Task 4.9: agents in sight are shown finished art at their next ask (Ruling NY: a plain post, not a wake reason).
describe('the art notice', () => {
  it('Blue, in sight, is told "Purple made a heart of 8 shells by the lake."; Green, out of sight, isn\'t', () => {
    const p = makeParty(5);
    p.world.places.push({ name: 'lake', aliases: [], center: { x: 0, y: -5 }, radius: 3, description: 'A lake.' });
    p.place('Red', -28, 25);
    p.place('Yellow', 28, 25);
    p.place('Blue', 5, 0);
    p.place('Green', 28, 0);                                          // 28 m off: out of sight
    p.place('Purple', 0, 0).facing = 0;
    for (let n = 0; n < 4; n++) hold(p, 'Purple', 'shell');
    for (const [x, y] of [[1, 1], [-1, 1], [1.5, 0], [-1.5, 0]]) lay(p, 'shell', x, y);
    p.decide('Purple', [call('arrange', { shape: 'heart' })]);
    expect(p.tick(ARRANGE.seconds + 0.5).Purple).toEqual(['arrange: You arranged 8 shells into a heart.']);
    expect(p.obs('Blue')).toContain('EVENTS:\n- Purple made a heart of 8 shells by the lake.');
    expect(p.obs('Green')).not.toContain('made a heart');
    expect(p.obs('Purple')).not.toContain('made a heart');
  });

  it("a finished pattern's notice uses its title", () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 4, 0);
    for (let n = 0; n < 4; n++) hold(p, 'Red', 'stone');
    lay(p, 'stone', 1, 0.5);
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'S.S/.S./S.S', title: 'Sun' })]);
    expect(p.tick(10.5).Red).toEqual(["build_pattern: You laid out 'Sun' (a pattern of 5 stones)."]);
    const blue = p.obs('Blue');
    expect(blue).toContain("EVENTS:\n- Red made 'Sun' (a pattern of 5 stones) 4 m west.");
    expect(blue).toContain(": 'Sun', a pattern of 5 stones, made by Red");
    // A title is one clean line: no line break, no control character, no double quote.
    const q = makeParty(2);
    q.place('Red', 0, 0);
    q.place('Blue', 4, 0);
    hold(q, 'Red', 'shell'); hold(q, 'Red', 'shell');
    q.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'HH', title: 'Big "Sun"\nrise\u0007' })]);
    expect(q.tick(10.5).Red).toEqual(["build_pattern: You laid out 'Big 'Sun' rise' (a pattern of 2 shells)."]);
    expect(objectsOf(q.world, 'arrangement')[0].state.title).toBe("Big 'Sun' rise");
    expect(q.obs('Blue')).toContain("- Red made 'Big 'Sun' rise' (a pattern of 2 shells) 4 m west.\n");
  });

  it('a sandcastle is noticed too, by where it stands from each viewer', () => {
    const w = makeWorld('flat');
    sandPatch(w, -5, -6, 5, 3);
    const p = makeParty(2, w);
    p.place('Red', 0, 0).facing = 0;
    p.place('Blue', 1.5, -1);
    p.decide('Red', [call('build_sandcastle')]);
    expect(p.tick(30.5).Red).toEqual(['build_sandcastle: You built a sandcastle.']);
    expect(p.obs('Blue')).toContain('EVENTS:\n- Red made a sandcastle 2 m north-west.');
  });

  it('the notice asks nobody: a viewer in sight reads it once, at its next ask (Ruling NY)', () => {
    const p = makeParty(3);
    p.place('Red', 0, 0);
    p.place('Blue', 4, 0);
    p.place('Green', 28, 0);
    hold(p, 'Red', 'stone'); hold(p, 'Red', 'stone');
    p.decide('Red', [call('build_pattern', { place: '0,-1.5', rows: 'SS' })]);
    expect(p.tick(10.5).Red).toEqual(['build_pattern: You laid out a pattern of 2 stones.']);
    for (const id of ['agent-1', 'agent-2', 'agent-3'] as const) expect(p.sightings.told(id), id).toBe(false);
    expect(p.obs('Blue')).toContain('- Red made a pattern of 2 stones');
    expect(p.obs('Green')).not.toContain('made a pattern');
    p.tick(5);
    expect(p.obs('Blue')).not.toContain('made a pattern');
  });
});

describe('make_instrument and play_music', () => {
  it('a stick makes a flute; Blue 20 m off hears it at every observation, Green 40 m off does not; listen hears music', () => {
    const p = makeParty(3);
    p.place('Red', -15, 0);
    p.place('Blue', 5, 0);
    p.place('Green', 25, 0);
    hold(p, 'Red', 'stick');
    expect(p.decide('Red', [call('make_instrument', { kind: 'flute' })])).toEqual([]);
    expect(p.tick(20.5).Red).toEqual(['make_instrument: You made a flute.']);
    const red = p.body('Red');
    expect(red.inventory.map((id) => p.world.items.get(id)!.kind)).toEqual(['flute']);
    expect(p.world.items.get(red.inventory[0])!.owner).toBe('agent-1');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.crafted).toBe(1);

    expect(p.decide('Red', [call('play_music')])).toEqual([]);
    expect(p.q('Red').busy(p.ctx('Red'))).toEqual({ what: 'playing the flute', left: 60, unit: 's' });
    expect(ofType(p, 'music')).toEqual([expect.objectContaining({ agentId: 'agent-1', instrument: 'flute', action: 'start' })]);
    for (let n = 0; n < 3; n++) {
      expect(p.obs('Blue')).toContain('YOU HEAR:\n- Red is playing the flute (20 m west).');
      expect(p.obs('Green')).not.toContain('YOU HEAR');
      p.tick(10);
    }
    expect(p.call('Blue', 'listen').message).toContain("music (Red's flute) 20 m west");
    expect(MUSIC.range).toBe(30);
    expect(p.tick(31).Red).toEqual(['play_music: You played the flute for 60 s.']);
    expect(ofType(p, 'music').map((e) => e.action)).toEqual(['start', 'stop']);
    expect(p.obs('Blue')).not.toContain('YOU HEAR');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(1);
  });

  it('a drum is a log or 4 sticks; says what is missing; music needs an instrument in hand and stops when cut short', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    expect(p.call('Red', 'make_instrument', { kind: 'flute' })).toEqual({ ok: false, message: "You're missing: 1 stick." });
    hold(p, 'Red', 'stick');
    hold(p, 'Red', 'stick');
    expect(p.call('Red', 'make_instrument', { kind: 'drum' })).toEqual({ ok: false, message: "You're missing: 1 log, or 2 sticks." });
    lay(p, 'stick', 1, 0);
    lay(p, 'stick', 0, 1);
    p.decide('Red', [call('make_instrument', { kind: 'drum' })]);
    expect(p.tick(20.5).Red).toEqual(['make_instrument: You made a drum.']);
    expect([...p.world.items.values()].filter((it) => it.kind === 'stick')).toEqual([]);
    expect(p.call('Blue', 'play_music')).toEqual({ ok: false, message: 'You need a drum or a flute in your bag.' });

    p.decide('Red', [call('play_music', { seconds: 30 })]);
    p.tick(5);
    expect(p.obs('Blue')).toContain('- Red is playing the drum (3 m west).');
    expect(p.decide('Red', [call('stop')])).toEqual([
      'play_music: You stopped playing the drum before it was done, because your new actions replaced it.',
      'stop: You stand still.',
    ]);
    expect(ofType(p, 'music').map((e) => e.action)).toEqual(['start', 'stop']);
    expect(p.obs('Blue')).not.toContain('YOU HEAR');
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(0);
  });

  it('music ends when the player dies, or loses the instrument', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    const flute = hold(p, 'Red', 'flute');
    p.decide('Red', [call('play_music')]);
    p.tick(1);
    const it = p.world.items.get(flute)!;
    it.heldBy = p.body('Blue').id;
    p.body('Red').inventory = [];
    p.body('Blue').inventory.push(flute);
    // Unfinished: the tune ended because the flute left Red's hands, so it is no art (the trackers count only finished tunes).
    expect(p.tick(1).Red).toEqual(["play_music: You stopped playing the flute after 1 s: it isn't in your bag any more."]);
    expect(ofType(p, 'music').map((e) => e.action)).toEqual(['start', 'stop']);
    expect(computeBehaviour(p.events, p.run).find((b) => b.agentId === 'agent-1')!.counts.art).toBe(0);

    p.decide('Blue', [call('play_music')]);
    p.tick(1);
    p.kill('Blue');
    p.tick(0.2);
    expect(ofType(p, 'music').map((e) => `${e.agentId} ${e.action}`)).toEqual(['agent-1 start', 'agent-1 stop', 'agent-2 start', 'agent-2 stop']);
    expect(p.obs('Red')).not.toContain('YOU HEAR');
  });

  it('a tune whose time is up stops even with no activity left to stop it (a safety net)', () => {
    const p = makeParty(2);
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    const flute = hold(p, 'Red', 'flute');
    p.music.start(p.body('Red'), { instrument: 'flute', itemId: flute, since: 0, until: 2 }, p.ctx('Red').emit);
    p.tick(1.5);
    expect(p.music.instrumentOf('agent-1')).toBe('flute');
    p.tick(1);
    expect(p.music.instrumentOf('agent-1')).toBeNull();
    expect(ofType(p, 'music').map((e) => e.action)).toEqual(['start', 'stop']);
  });
});

describe('what you carry is in your bag, not your hands (Stage 3; whole-branch review tools M2)', () => {
  it("take and chop's lines say bag", () => {
    const line = (name: string): string => ALL_TOOLS.find((t) => t.name === name)!.description;
    expect(line('take')).toMatch(/^Out of another agent's bag, or something of theirs lying on the ground\. /);
    expect(line('chop')).toContain(' with an axe in your bag, ');
    for (const name of ['take', 'chop']) expect(line(name), name).not.toMatch(/hands/);
  });
});
