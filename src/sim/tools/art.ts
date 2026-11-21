import { B } from '../../shared/blocks';
import type { AgentId } from '../../shared/config';
import type { AgentBody, Item, ItemKind, WorldObject } from '../../shared/entities';
import { describeOffset, dist2, type Pos, type XY } from '../../shared/geometry';
import { ITEM_DEFS, itemPhrase, pluralOf } from '../../shared/items';
import { cutShort } from '../actionQueue';
import { walkFrom } from '../beds';
import { quoted } from '../hearing';
import { ownerOfCell } from '../law/crimes';
import { chestItems, chestOwner, homeOwnerAt, hostOf, itemOwner } from '../law/homes';
import { letGo } from '../law/ownership';
import { type Activity } from '../movement';
import { placeAt } from '../people';
import { restingSpot } from '../physics';
import { INSTRUMENTS, MUSIC, type Instrument, type Playing } from '../music';
import { gatherMaterials, type Gathered, type Recipe } from '../recipes';
import { canReach } from '../reach';
import { CELL } from '../voxels';
import type { World } from '../world';
import { buildRefusal, edit, floorCell, missingParts } from './craft';
import { blockOnTop, stoppedShort, timed, walkThen } from './hands';
import { isMine, outOfChest } from './home';
import type { ToolContext, ToolDef, ToolResult } from './registry';
import { feetWords, receive } from './survival';

// Task 7.4, batch C (spec §12.3): arrange, build_sandcastle, make_instrument and play_music. Durations are sim seconds
// (Ruling DF); each is an activity under Rulings FT and FW (a busy line, kept going by a wait, ended by stop).

/** The shapes arrange knows, besides one capital letter A–Z. */
export const SHAPES = ['heart', 'circle', 'line', 'star', 'spiral'] as const;
/**
 * Arranging: how many things at least and at most, how far round the agent lying ones are used (m), and how long it takes.
 * Task 3.6: the bag holds piles, and every thing in a pile is an item of its own, so held ones count one by one.
 */
export const ARRANGE = { min: 5, max: 24, reach: 3, seconds: 20 };

type Outcome = { ok: boolean; message: string };
const always = () => true;
const EPS = 1e-6;
/** How far in front of the agent an arrangement or a sandcastle has its middle, in metres. */
const AHEAD = 2;
/** Metres between neighbouring things along a shape's line, and between a letter's dots. */
const SPACING = 0.35;
const DOT = 0.3;
/** A thing still lies in its place within this many metres of its point; with fewer than STILL_THERE in place, it is gone. */
const IN_PLACE = 0.5;
const STILL_THERE = 3;
/** How far above or below its feet a lying thing (or a shape's point) may be, in metres. */
const REACH_H = 2.25;
const ARRANGEABLE = new Set<ItemKind>(['stone', 'shell', 'stick', 'block', 'log', 'plank', 'stone_block']);
const SANDCASTLE_SECONDS = 30;
const INSTRUMENT_SECONDS = 20;
const PLAY = { min: 10, max: 300, otherwise: 60 };

const BAD_SHAPE: Outcome = { ok: false, message: 'shape must be heart, circle, line, star, spiral or one letter from A to Z.' };
const NO_ROOM: Outcome = { ok: false, message: "There isn't room for that here." };
const COME_DOWN: Outcome = { ok: false, message: 'Come down from the tree first.' };
const NOT_ON_SAND: Outcome = { ok: false, message: 'You need to stand on sand.' };
const NO_INSTRUMENT: Outcome = { ok: false, message: 'You need a drum or a flute in your bag.' };
const DIDNT: Outcome = { ok: false, message: "That didn't work." };

/** The way the agent faces, and its right hand, as map vectors (bearing 0 is north, −y). */
function axes(facing: number): { ahead: XY; right: XY } {
  const r = (facing * Math.PI) / 180;
  return { ahead: { x: Math.sin(r), y: -Math.cos(r) }, right: { x: Math.cos(r), y: Math.sin(r) } };
}

/** A spot a thing can be laid on by a body standing at height `h`: on the island, dry, and within REACH_H of `h`. */
const openFor = (w: World, h: number) => (p: XY): boolean =>
  w.inBounds(p.x, p.y) && !w.isWater(p.x, p.y) && Math.abs(w.grid.standH(p.x, p.y) - h) <= REACH_H;

/**
 * Things of `kinds` lying within ARRANGE.reach of the agent that nobody holds (not in flight, not under a block), nearest
 * first. Each thing is its own item (a pile is only how a bag or chest is told, Task 3.6), so 10 stones give up to 10.
 */
function lyingNear(ctx: ToolContext, kinds: ReadonlySet<ItemKind>): Item[] {
  const { world: w, agent } = ctx;
  return [...w.items.values()]
    .filter((it) => kinds.has(it.kind) && it.heldBy === null && it.vel === null && !ctx.flights.has(it.id)
      && dist2(it.pos, agent.pos) <= ARRANGE.reach + EPS && Math.abs(it.pos.h - agent.pos.h) <= REACH_H && !blockOnTop(ctx, it))
    .sort((a, b) => dist2(a.pos, agent.pos) - dist2(b.pos, agent.pos));
}

/**
 * Shows every awake agent in sight of the maker that its art is finished (Task 4.9): "Purple made a heart of 8 shells by
 * the lake.", by the place its middle is near, else by where it lies from that viewer. Only on a finish that worked. A
 * plain post, so it asks nobody (Ruling NY): each viewer reads it at its next ask, at most 120 island seconds on (Ruling MA).
 */
function tellArt(ctx: ToolContext, what: string, middle: XY): void {
  const place = placeAt(ctx.world, middle);
  ctx.sys.sightings?.post(ctx.world, ctx.agent, (v) => `${ctx.agent.name} made ${what} ${place ? `by the ${place}` : describeOffset(v.pos, middle)}.`);
}

/**
 * The art of `shape` (a pattern also of `rows`) already standing where `where` says. The same art there again is not new
 * art (Task 4.9 review 1): it is refused, so it is never counted or told a second time and leaves no second object.
 */
function artThere(w: World, shape: string, rows: string[] | null, where: (at: XY) => boolean): WorldObject | undefined {
  const same = (o: WorldObject): boolean => o.state.shape === shape
    && (rows === null || (Array.isArray(o.state.rows) && (o.state.rows as string[]).join('/') === rows.join('/')));
  return [...w.objects.values()].find((o) => o.kind === 'arrangement' && same(o) && where(o.pos));
}

/** True within IN_PLACE of `middle`: the same spot for art, a walk's rounded x,y included. */
const sameSpot = (middle: XY) => (at: XY): boolean => dist2(at, middle) <= IN_PLACE + EPS;

// ---------- arrange ----------

/** A 5 × 7 dot font, row by row from the top ('#' a dot): the letters arrange lays out. */
const FONT: Record<string, string> = {
  A: '.###./#...#/#...#/#####/#...#/#...#/#...#', B: '####./#...#/#...#/####./#...#/#...#/####.',
  C: '.###./#...#/#..../#..../#..../#...#/.###.', D: '####./#...#/#...#/#...#/#...#/#...#/####.',
  E: '#####/#..../#..../####./#..../#..../#####', F: '#####/#..../#..../####./#..../#..../#....',
  G: '.###./#...#/#..../#.###/#...#/#...#/.###.', H: '#...#/#...#/#...#/#####/#...#/#...#/#...#',
  I: '.###./..#../..#../..#../..#../..#../.###.', J: '..###/...#./...#./...#./...#./#..#./.##..',
  K: '#...#/#..#./#.#../##.../#.#../#..#./#...#', L: '#..../#..../#..../#..../#..../#..../#####',
  M: '#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#', N: '#...#/#...#/##..#/#.#.#/#..##/#...#/#...#',
  O: '.###./#...#/#...#/#...#/#...#/#...#/.###.', P: '####./#...#/#...#/####./#..../#..../#....',
  Q: '.###./#...#/#...#/#...#/#.#.#/#..#./.##.#', R: '####./#...#/#...#/####./#.#../#..#./#...#',
  S: '.####/#..../#..../.###./....#/....#/####.', T: '#####/..#../..#../..#../..#../..#../..#..',
  U: '#...#/#...#/#...#/#...#/#...#/#...#/.###.', V: '#...#/#...#/#...#/#...#/#...#/.#.#./..#..',
  W: '#...#/#...#/#...#/#.#.#/#.#.#/#.#.#/.#.#.', X: '#...#/#...#/.#.#./..#../.#.#./#...#/#...#',
  Y: '#...#/#...#/.#.#./..#../..#../..#../..#..', Z: '#####/....#/...#./..#../.#.../#..../#####',
};

/** A shape as typed: a SHAPES word in any case, or one letter (made a capital); null for anything else. */
function shapeNamed(raw: string): string | null {
  const t = raw.trim();
  if ((SHAPES as readonly string[]).includes(t.toLowerCase())) return t.toLowerCase();
  return /^[a-z]$/i.test(t) ? t.toUpperCase() : null;
}

/** "a heart", "the letter A". */
const shapeWords = (shape: string): string => (shape.length === 1 ? `the letter ${shape}` : `a ${shape}`);

/** A letter's dots in the agent's frame (x to its right, y ahead), top row farthest, row by row. */
function letterDots(letter: string): XY[] {
  const out: XY[] = [];
  FONT[letter].split('/').forEach((row, r) => {
    for (let c = 0; c < row.length; c++) if (row[c] === '#') out.push({ x: (c - 2) * DOT, y: (3 - r) * DOT });
  });
  return out;
}

/** A shape's outline at unit size, densely, in the agent's frame (x right, y ahead), and whether it closes on itself. */
function outline(shape: string): { pts: XY[]; closed: boolean } {
  const n = 240;
  const at = (f: (t: number) => XY, from: number, to: number, count = n): XY[] =>
    Array.from({ length: count }, (_, k) => f(from + ((to - from) * k) / count));
  switch (shape) {
    case 'circle': return { pts: at((t) => ({ x: Math.sin(t), y: Math.cos(t) }), 0, 2 * Math.PI), closed: true };
    case 'heart':
      return {
        pts: at((t) => ({ x: Math.sin(t) ** 3, y: (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16 }), 0, 2 * Math.PI),
        closed: true,
      };
    case 'star': {
      const tips = Array.from({ length: 10 }, (_, k) => {
        const r = k % 2 ? 0.45 : 1;
        return { x: r * Math.sin((k * Math.PI) / 5), y: r * Math.cos((k * Math.PI) / 5) };
      });
      const pts = tips.flatMap((p, k) => at((t) => ({ x: p.x + (tips[(k + 1) % 10].x - p.x) * t, y: p.y + (tips[(k + 1) % 10].y - p.y) * t }), 0, 1, 24));
      return { pts, closed: true };
    }
    case 'spiral': return { pts: [...at((t) => ({ x: (t / (4 * Math.PI)) * Math.sin(t), y: (t / (4 * Math.PI)) * Math.cos(t) }), 0, 4 * Math.PI), { x: 0, y: 1 }], closed: false };
    default: return { pts: [{ x: -1, y: 0 }, { x: 1, y: 0 }], closed: false };   // line: across, in front of the agent
  }
}

/** `n` points evenly along the outline, SPACING apart along it: the shape grows with the count. */
function along(shape: string, n: number): XY[] {
  const { pts, closed } = outline(shape);
  const ring = closed ? [...pts, pts[0]] : pts;
  const lens = [0];
  for (let k = 1; k < ring.length; k++) lens.push(lens[k - 1] + Math.hypot(ring[k].x - ring[k - 1].x, ring[k].y - ring[k - 1].y));
  const total = lens[lens.length - 1];
  const step = total / (closed ? n : n - 1);
  const scale = SPACING / step;
  const out: XY[] = [];
  let seg = 1;
  for (let k = 0; k < n; k++) {
    const d = Math.min(total, k * step);
    while (seg < ring.length - 1 && lens[seg] < d) seg++;
    const u = (d - lens[seg - 1]) / Math.max(EPS, lens[seg] - lens[seg - 1]);
    const a = ring[seg - 1], b = ring[seg];
    out.push({ x: (a.x + (b.x - a.x) * u) * scale, y: (a.y + (b.y - a.y) * u) * scale });
  }
  const mid = { x: out.reduce((s, p) => s + p.x, 0) / n, y: out.reduce((s, p) => s + p.y, 0) / n };
  return out.map((p) => ({ x: p.x - mid.x, y: p.y - mid.y }));
}

/**
 * The points for `n` things in the agent's frame (x right, y ahead), about its middle: along a shape's line, or a letter's
 * dots (as many as it has at most; with fewer things, dots evenly through the letter).
 */
function shapePoints(shape: string, n: number): XY[] {
  if (shape.length > 1) return along(shape, n);
  const dots = letterDots(shape);
  if (n >= dots.length) return dots;
  return Array.from({ length: n }, (_, k) => dots[Math.round((k * (dots.length - 1)) / (n - 1))]);
}

/**
 * What arrange can use: held ones first (in the order held: each thing in the bag is its own item, Task 3.6), then ones
 * lying within ARRANGE.reach that nobody holds, nearest first (`lyingNear`, Task 4.9).
 */
function arrangeables(ctx: ToolContext): Item[] {
  const { world: w, agent } = ctx;
  const held = agent.inventory.map((id) => w.items.get(id)).filter((it): it is Item => !!it && ARRANGEABLE.has(it.kind));
  return [...held, ...lyingNear(ctx, ARRANGEABLE)].slice(0, ARRANGE.max);
}

/** Why there are too few things, and which ones the agent holds that don't count. */
function tooFew(ctx: ToolContext, things: Item[]): Outcome {
  const n = things.length;
  const have = n === 0 ? 'none are' : `only ${thingsWords(things)} ${n === 1 ? 'is' : 'are'}`;
  const odd = [...new Set(ctx.agent.inventory.map((id) => ctx.world.items.get(id)).filter((it): it is Item => !!it && !ARRANGEABLE.has(it.kind)).map((it) => it.kind))]
    .map((k) => pluralOf(k));
  const list = odd.length === 0 ? '' : odd.length === 1 ? odd[0] : `${odd.slice(0, -1).join(', ')} and ${odd[odd.length - 1]}`;
  const doesnt = list ? ` ${list[0].toUpperCase()}${list.slice(1)} don't count.` : '';
  return { ok: false, message: `You need at least ${ARRANGE.min} things to arrange, and ${have} here. Stones, shells, sticks, logs, planks, stone blocks and blocks count, `
    + `in your bag or lying within ${ARRANGE.reach} m.${doesnt}` };
}

interface Layout { items: Item[]; points: XY[]; middle: Pos }

/** What arranging `shape` would do now: which things go to which point on the ground, or why it can't be done. */
function layout(ctx: ToolContext, shape: string): Layout | Outcome {
  const { world: w, agent } = ctx;
  const things = arrangeables(ctx);
  if (things.length < ARRANGE.min) return tooFew(ctx, things);
  const local = shapePoints(shape, things.length);
  const { ahead, right } = axes(agent.facing);
  const mid = { x: agent.pos.x + AHEAD * ahead.x, y: agent.pos.y + AHEAD * ahead.y };
  const points = local.map((p) => ({ x: mid.x + p.x * right.x + p.y * ahead.x, y: mid.y + p.x * right.y + p.y * ahead.y }));
  if (artThere(w, shape, null, sameSpot(mid))) return { ok: false, message: `There's already ${shapeWords(shape)} there.` };
  if (!points.every(openFor(w, agent.pos.h))) return NO_ROOM;
  return { items: things.slice(0, points.length), points, middle: { ...mid, h: w.grid.standH(mid.x, mid.y) } };
}

/** One of a kind whose name is already plural: "1 bunch of flowers", never "1 flowers". */
const ONE_OF: Partial<Record<ItemKind, string>> = { flowers: 'bunch of flowers' };

/**
 * "1 shell", "3 stones", "1 bunch of flowers", "2 bunches of flowers": a count of one kind, more than one in the bag's pile
 * words (`pluralOf`, Task 3.6).
 */
const countOf = (kind: ItemKind, n: number): string => `${n} ${n === 1 ? ONE_OF[kind] ?? ITEM_DEFS[kind].name : pluralOf(kind)}`;

/** "8 shells", "6 things": things of one kind by its name (`countOf`), a mix as things. */
function thingsWords(items: Item[]): string {
  const kinds = new Set(items.map((it) => it.kind));
  const n = items.length;
  return kinds.size === 1 ? countOf(items[0].kind, n) : `${n} ${n === 1 ? 'thing' : 'things'}`;
}

/** "a", "a and b", "a, b and c". */
const andList = (parts: string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** "8 shells", "1 stone, 1 stick and 4 blocks": each kind counted, in the order first met (Ruling NX: art's line in YOU SEE). */
function kindsWords(items: Item[]): string {
  if (!items.length) return thingsWords(items);
  const counts = new Map<ItemKind, number>();
  for (const it of items) counts.set(it.kind, (counts.get(it.kind) ?? 0) + 1);
  return andList([...counts].map(([kind, n]) => countOf(kind, n)));
}

/**
 * Carries the thing to (x, y) and lets go of it there (`letGo`: a block in the middle of its cell, on any other blocks
 * lying there). Moving a thing isn't taking it: a thing nobody owned that lay in an owned home stays that home owner's
 * once it leaves (Ruling CH, as kick keeps it). Laid down, it is let go of (Task 3.8, P7): the agent's own is nobody's
 * outside its home; anyone else's stays theirs.
 */
function layDown(ctx: ToolContext, it: Item, p: XY): void {
  const { world: w, agent } = ctx;
  if (it.owner === null) it.owner = itemOwner(it, ctx.sys.homes);
  const at = restingSpot(w, it.kind, p.x, p.y);
  it.heldBy ??= agent.id;                                               // in hand on its way, so not under itself
  letGo(w, w.agents.get(it.heldBy)!, it, ctx.sys.homes, at, w.restingHeight(at.x, at.y));
}

function arrange(ctx: ToolContext, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const shape = shapeNamed(raw);
  if (!shape) return BAD_SHAPE;
  if (agent.upIn) return COME_DOWN;
  const first = layout(ctx, shape);
  if ('ok' in first) return first;
  return timed(ctx, ARRANGE.seconds, `arranging ${shapeWords(shape)}`, () => {
    const plan = layout(ctx, shape);
    if ('ok' in plan) return plan;
    plan.items.forEach((it, k) => layDown(ctx, it, plan.points[k]));
    const radius = Math.max(0.5, ...plan.points.map((p) => dist2(p, plan.middle)));
    w.addObject('arrangement', 'arrangement', plan.middle, radius, {
      shape, maker: agent.id, items: plan.items.map((it, k) => ({ id: it.id, x: plan.points[k].x, y: plan.points[k].y })),
    });
    tellArt(ctx, `${shapeWords(shape)} of ${thingsWords(plan.items)}`, plan.middle);
    return { ok: true, message: `You arranged ${thingsWords(plan.items)} into ${shapeWords(shape)}.` };
  }, 'idle', { work: 'gather' });
}

/** Where an arrangement's (or a pattern's) things were put: each one's id and point. */
const spotsOf = (o: WorldObject): { id: string; x: number; y: number }[] =>
  (Array.isArray(o.state.items) ? (o.state.items as { id: string; x: number; y: number }[]) : []);

/**
 * An arrangement's things that still lie where they were put (within IN_PLACE of their points). YOU SEE lists them only
 * as the arrangement's own line (Ruling NX).
 */
export function inPlace(w: World, o: WorldObject): Item[] {
  return spotsOf(o).map((s) => {
    const it = w.items.get(s.id);
    return it && it.heldBy === null && dist2(it.pos, s) <= IN_PLACE + EPS ? it : null;
  }).filter((it): it is Item => it !== null);
}

/**
 * What others see of an arrangement after its id: "a heart of 8 shells, made by Red" ("by you" for its maker); a pattern
 * (Task 4.9) by its title, if it has one: "'Sun', a pattern of 5 stones, made by Red". It stands for its things lying in
 * place, which YOU SEE doesn't list one by one (Ruling NX), so a mix names each kind: "a circle of 1 stone and 4 blocks".
 */
export function arrangementWords(w: World, o: WorldObject, viewer: AgentBody['id']): string {
  const shape = typeof o.state.shape === 'string' ? o.state.shape : 'line';
  const maker = o.state.maker === viewer ? 'you' : w.agents.get(o.state.maker as AgentBody['id'])?.name ?? 'someone';
  const things = kindsWords(inPlace(w, o));
  if (shape !== 'pattern') return `${shapeWords(shape)} of ${things}, made by ${maker}`;
  const title = typeof o.state.title === 'string' && o.state.title ? `'${o.state.title}', ` : '';
  return `${title}a pattern of ${things}, made by ${maker}`;
}

/**
 * Keeps the art true to the island (the run calls it every step): an arrangement with fewer than STILL_THERE of its
 * things still in place goes (a pattern of 2 things, Task 4.9, as soon as one has moved), and so does a sandcastle with
 * no sand left of it.
 */
export function stepArt(w: World): void {
  for (const o of [...w.objects.values()]) {
    if (o.kind === 'arrangement' && inPlace(w, o).length < Math.min(STILL_THERE, Math.max(1, spotsOf(o).length))) w.removeObject(o.id);
    if (o.kind === 'sandcastle') {
      const cells = Array.isArray(o.state.cells) ? (o.state.cells as number[]) : [];
      if (!cells.some((c) => w.grid.data[c] === B.Sand)) w.removeObject(o.id);
    }
  }
}

// ---------- build_sandcastle ----------

/** True when the agent stands on Sand that is nature (not the pier, the track or anything built), not up a tree or in water. */
function onSand(w: World, a: AgentBody): boolean {
  if (a.upIn || w.isWater(a.pos.x, a.pos.y)) return false;
  const floor = w.grid.floorBelow(a.pos.x, a.pos.y, a.pos.h);
  const [i, j] = w.grid.cellOf(a.pos.x, a.pos.y, 0);
  const k = Math.round((floor - w.grid.dims.h0) / CELL) - 1;
  return w.grid.get(i, j, k) === B.Sand && ownerOfCell(w, w.grid.index(i, j, k)) === 'nature';
}

/**
 * The castle 2 m in front of the agent: a 4 × 4-cell base, 2 cells high on the floor of each column, with a tower 2 cells
 * higher at each corner (40 cells), checked by Task 6.3's placement rules (buildRefusal, the base standing on the floor
 * whole); or why it can't go there.
 */
function castleSite(ctx: ToolContext): { cells: number[]; middle: Pos } | Outcome {
  const { world: w, agent } = ctx;
  if (!onSand(w, agent)) return NOT_ON_SAND;
  const { ahead } = axes(agent.facing);
  const mid = { x: agent.pos.x + AHEAD * ahead.x, y: agent.pos.y + AHEAD * ahead.y };
  const [i0, j0] = w.grid.cellOf(mid.x - 0.5 + CELL / 2, mid.y - 0.5 + CELL / 2, 0);
  const slab = w.grid.dims.nx * w.grid.dims.ny;
  const cells: number[] = [];
  for (let dj = 0; dj < 4; dj++) {
    for (let di = 0; di < 4; di++) {
      const c = w.grid.centerOf(i0 + di, j0 + dj, 0);
      if (!w.inBounds(c.x, c.y)) return { ok: false, message: "That spot is outside the island's waters." };
      const floor = floorCell(w, c.x, c.y);
      if (floor === null) return NO_ROOM;
      const corner = (di === 0 || di === 3) && (dj === 0 || dj === 3);
      for (let up = 1; up <= (corner ? 4 : 2); up++) cells.push(floor + up * slab);
    }
  }
  if (cells.some((c) => c >= w.grid.data.length)) return NO_ROOM;
  for (const c of cells) {
    const no = buildRefusal(ctx, c, true);
    if (no) return no;
  }
  return { cells, middle: { ...mid, h: w.grid.standH(mid.x, mid.y) } };
}

function buildSandcastle(ctx: ToolContext): ToolResult {
  const first = castleSite(ctx);
  if ('ok' in first) return first;
  return timed(ctx, SANDCASTLE_SECONDS, 'building a sandcastle', () => {
    const site = castleSite(ctx);
    if ('ok' in site) return site;
    edit(ctx, site.cells, B.Sand, ctx.agent.id);                    // the builder's cells (Task 6.3's cellOwner)
    ctx.world.addObject('sandcastle', 'sandcastle', site.middle, 0.75, { maker: ctx.agent.id, cells: site.cells });
    tellArt(ctx, 'a sandcastle', site.middle);
    return { ok: true, message: 'You built a sandcastle.' };
  }, 'idle', { work: 'dig' });
}

// ---------- build_pattern (Task 4.9) ----------

/** A pattern: at most `max` rows of at most `max` cells, cells `cell` m apart, `secondsEach` a thing, at least `minSeconds`. */
export const PATTERN = { max: 7, cell: 0.5, secondsEach: 1.5, minSeconds: 10 };
/** The letters of a pattern's rows and the thing each stands for; '.' is an empty cell. */
export const PATTERN_KEY: Record<string, ItemKind> = { S: 'stone', H: 'shell', K: 'stick', F: 'flowers', B: 'block', P: 'plank', L: 'log', Q: 'stone_block' };
/** Characters of a pattern's title. */
const TITLE_MAX = 40;
/** How near its middle the agent lays a pattern, in metres: farther off, it walks there first. */
const PATTERN_NEAR = 2;
/** A row as typed may hold only the key's letters (either case) and '.'. */
const ROW_CHARS = new RegExp(`^[${Object.keys(PATTERN_KEY).join('')}.]+$`, 'i');

const BAD_ROWS: Outcome = { ok: false, message: `rows is a grid of up to ${PATTERN.max} rows of up to ${PATTERN.max} letters, split by /, like S.S/.S./S.S.` };
const BAD_LETTER: Outcome = { ok: false, message: 'Use only these letters in rows: S, H, K, F, B, P, L, Q, and . for an empty spot.' };
const ONE_THING: Outcome = { ok: false, message: 'A pattern needs at least 2 things.' };
const LONG_TITLE: Outcome = { ok: false, message: `That title is too long: at most ${TITLE_MAX} characters.` };
/** No place given, or an agent's name (review 1: no free walk to wherever that agent is). */
const SAY_WHERE: Outcome = { ok: false, message: 'Say where its middle goes: a place name, an id or x,y.' };
const ALREADY_THERE: Outcome = { ok: false, message: "There's already that pattern there." };

/**
 * A pattern's rows as typed: split on '/', each trimmed and made upper case; 1 to PATTERN.max rows of 1 to PATTERN.max
 * characters, each a PATTERN_KEY letter or '.', padded on the right with '.' to the widest row; at least 2 filled cells.
 */
export function parseRows(raw: string): string[] | Outcome {
  const rows = raw.split('/').map((r) => r.trim());
  if (rows.length > PATTERN.max || rows.some((r) => [...r].length < 1 || [...r].length > PATTERN.max)) return BAD_ROWS;
  if (!rows.every((r) => ROW_CHARS.test(r))) return BAD_LETTER;
  const width = Math.max(...rows.map((r) => r.length));
  const grid = rows.map((r) => r.toUpperCase().padEnd(width, '.'));
  return grid.join('').replace(/\./g, '').length < 2 ? ONE_THING : grid;
}

/** Every cell of a pattern about its middle, row by row (row 1 north, −y; x east), with the thing a filled one takes (null: empty). */
function patternCells(grid: string[], middle: XY): { kind: ItemKind | null; at: XY }[] {
  const [rows, cols] = [grid.length, grid[0].length];
  return grid.flatMap((row, r) => [...row].map((ch, c) => ({
    kind: ch === '.' ? null : PATTERN_KEY[ch],
    at: { x: middle.x + (c - (cols - 1) / 2) * PATTERN.cell, y: middle.y + (r - (rows - 1) / 2) * PATTERN.cell },
  })));
}

/**
 * True inside another agent's home: its inside, as Stage 3 has it (`homeOwnerAt`, Task 3.4). The home a partner moved into
 * is its own too (Ruling NW, as `letGo` has it).
 */
function othersHome(ctx: ToolContext, p: XY): boolean {
  const owner = homeOwnerAt(ctx.world, p);
  return owner !== null && owner !== ctx.agent.id && ctx.sys.homes?.residentOf(owner) !== ctx.agent.id;
}

/**
 * True when a pattern of `grid` fits with its middle at `middle` for a body standing at height `h`: every cell, empty ones
 * too, is open (arrange's test).
 */
function patternFits(ctx: ToolContext, grid: string[], middle: XY, h: number): boolean {
  return patternCells(grid, middle).every(({ at }) => openFor(ctx.world, h)(at));
}

/**
 * Where a pattern's middle goes. x,y, an object or an item: that spot (the agent's own choice). An agent's name is no
 * place (SAY_WHERE). A place: where the same pattern already lies there, if it does (so a call sent again finds it);
 * else the open spot nearest the agent among the walk map's 0.5 m cells a walk reaches, where every cell lies within the
 * place's radius + 3 m and in nobody else's home, and the whole pattern fits at that spot's own height (so "the lake" lands
 * on its shore, never in its water or on a roof). NO_ROOM when there is none.
 */
function patternMiddle(ctx: ToolContext, raw: string, grid: string[]): XY | Outcome {
  const { world: w, agent } = ctx;
  if (!raw.trim()) return SAY_WHERE;
  const t = w.resolveTarget(raw, agent.pos, agent.id, hostOf(w, ctx.sys.homes, agent.id));
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind === 'agent') return SAY_WHERE;
  if (t.kind !== 'place') return { x: t.at.x, y: t.at.y };
  const { center, radius } = t.place;
  const atPlace = (q: XY): boolean => dist2(q, center) <= radius + 3 + EPS;
  const there = artThere(w, 'pattern', grid, (at) => patternCells(grid, at).every((c) => atPlace(c.at)));
  if (there) return { x: there.pos.x, y: there.pos.y };
  // Only reachable, flat, dry walk-map cells, so never a roof (tested on a version-2 island with houses).
  const spot = ctx.nav.nearestOpen(agent.pos, walkFrom(agent), (at) => atPlace(at)
    && patternCells(grid, at).every((c) => atPlace(c.at) && !othersHome(ctx, c.at)) && patternFits(ctx, grid, at, w.grid.standH(at.x, at.y)));
  return spot ? { x: spot.x, y: spot.y } : NO_ROOM;
}

/**
 * The chests a pattern takes things from (Ruling NZ), nearest first: ones the agent reaches as take_from does (`canReach`:
 * in the chest's room, Ruling NV) that are its own, the one of the home it shares with a partner (Ruling NW, as "my chest"
 * finds it), or nobody's (a common chest). So no other chest's owner is ever told of it (Ruling NU).
 */
function usableChests(ctx: ToolContext): WorldObject[] {
  const { world: w, agent } = ctx;
  return [...w.objects.values()]
    .filter((o) => o.kind === 'chest' && canReach(w, agent.pos, o) && (isMine(ctx, o) || chestOwner(w, o) === null))
    .sort((a, b) => dist2(a.pos, agent.pos) - dist2(b.pos, agent.pos));
}

/**
 * What a pattern may take from the chest (Ruling NZ): the agent's own things, and nobody's in a nobody's chest, as a counted
 * take_from does (Ruling NL), its own first. Whose a thing is there is its owner, or the chest's owner for one nobody owned
 * (P8): in the home a partner shares, the home owner's things stay the owner's.
 */
function chestThings(ctx: ToolContext, chest: WorldObject, kinds: ReadonlySet<ItemKind>): Item[] {
  const keeper = chestOwner(ctx.world, chest);
  const whose = (it: Item): AgentId | null => it.owner ?? keeper;
  return chestItems(chest).filter((it) => kinds.has(it.kind) && (whose(it) === ctx.agent.id || whose(it) === null))
    .sort((a, b) => (whose(a) === null ? 1 : 0) - (whose(b) === null ? 1 : 0));
}

/** A thing a pattern uses, and the chest it comes out of (null: carried, or lying near). */
interface Source { item: Item; chest: WorldObject | null }

/**
 * The things a pattern of `grid` uses, one per filled cell in row order. Of each kind: what the agent carries first (in
 * the order carried), then what lies within ARRANGE.reach that nobody holds (nearest first; whose it is doesn't change),
 * then what `chestThings` gives from the chests it may use (`usableChests`). Or what is missing: "You need 2 stones and
 * 1 shell more for that."
 */
function patternThings(ctx: ToolContext, grid: string[]): Source[] | Outcome {
  const { world: w, agent } = ctx;
  const wanted = [...grid.join('')].filter((ch) => ch !== '.').map((ch) => PATTERN_KEY[ch]);
  const kinds = new Set(wanted);
  const pool: Source[] = [
    ...agent.inventory.map((id) => w.items.get(id)).filter((it): it is Item => !!it && kinds.has(it.kind)).map((item) => ({ item, chest: null })),
    ...lyingNear(ctx, kinds).map((item) => ({ item, chest: null })),
    ...usableChests(ctx).flatMap((chest) => chestThings(ctx, chest, kinds).map((item) => ({ item, chest }))),
  ];
  const used = new Set<Source>();
  const missing = new Map<ItemKind, number>();
  for (const kind of wanted) {
    const s = pool.find((x) => !used.has(x) && x.item.kind === kind);
    if (s) used.add(s);
    else missing.set(kind, (missing.get(kind) ?? 0) + 1);
  }
  if (missing.size === 0) return [...used];
  const parts = Object.values(PATTERN_KEY).filter((k) => missing.has(k)).map((k) => countOf(k, missing.get(k)!));
  return { ok: false, message: `You need ${andList(parts)} more for that.` };
}

interface PatternPlan { things: Source[]; spots: XY[] }

/** What laying the pattern now would do, from where the agent stands: which thing goes to which cell, or why it can't. */
function patternPlan(ctx: ToolContext, grid: string[], middle: XY): PatternPlan | Outcome {
  if (artThere(ctx.world, 'pattern', grid, sameSpot(middle))) return ALREADY_THERE;
  if (!patternFits(ctx, grid, middle, ctx.agent.pos.h)) return NO_ROOM;
  const things = patternThings(ctx, grid);
  if (!Array.isArray(things)) return things;
  return { things, spots: patternCells(grid, middle).filter((c) => c.kind !== null).map((c) => c.at) };
}

/** Two decimals, for a walk's follow-up call to name its middle as x,y. */
const twoPlaces = (n: number): number => Math.round(n * 100) / 100;

function buildPattern(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world: w, agent } = ctx;
  const grid = parseRows(String(args.rows ?? ''));
  if (!Array.isArray(grid)) return grid;
  const title = quoted(typeof args.title === 'string' ? args.title : '');   // agent text others read: one clean line
  if ([...title].length > TITLE_MAX) return LONG_TITLE;
  if (agent.upIn) return COME_DOWN;
  const middle = patternMiddle(ctx, String(args.place ?? ''), grid);
  if ('ok' in middle) return middle;
  if (artThere(w, 'pattern', grid, sameSpot(middle))) return ALREADY_THERE;   // never set off to lay it again
  const away = dist2(agent.pos, middle);
  if (away > PATTERN_NEAR + EPS) {
    if (ctx.afterWalk) return stoppedShort(away);                   // a walk got as near as it could: no second walk
    if (!patternFits(ctx, grid, middle, w.grid.standH(middle.x, middle.y))) return NO_ROOM;   // never set off for no room
    const then = { place: `${twoPlaces(middle.x)},${twoPlaces(middle.y)}`, rows: grid.join('/'), ...(title ? { title } : {}) };
    return walkThen(ctx, middle, 'the spot', PATTERN_NEAR, { tool: 'build_pattern', args: then });
  }
  const first = patternPlan(ctx, grid, middle);
  if ('ok' in first) return first;
  const seconds = Math.max(PATTERN.minSeconds, PATTERN.secondsEach * first.things.length);
  return timed(ctx, seconds, 'laying out a pattern', () => {
    const plan = patternPlan(ctx, grid, middle);
    if ('ok' in plan) return plan;
    const items = plan.things.map(({ item, chest }, k) => {
      if (chest) outOfChest(ctx, chest, item);
      layDown(ctx, item, plan.spots[k]);                             // let go of through letGo, as arrange (Task 3.8)
      return item;
    });
    const at = { ...middle, h: w.grid.standH(middle.x, middle.y) };
    const radius = Math.max(0.5, ...plan.spots.map((p) => dist2(p, at)));
    w.addObject('arrangement', 'arrangement', at, radius, {
      shape: 'pattern', rows: grid, title: title || null, maker: agent.id,
      items: items.map((it, k) => ({ id: it.id, x: plan.spots[k].x, y: plan.spots[k].y })),
    });
    const things = thingsWords(items);
    const what = title ? `'${title}' (a pattern of ${things})` : `a pattern of ${things}`;
    tellArt(ctx, what, at);
    return { ok: true, message: `You laid out ${what}.` };
  }, 'idle', { work: 'build' });                                        // the 3D view's work pose (Task 5.2)
}

// ---------- make_instrument ----------

/** What each instrument takes; a drum takes a log or else 4 sticks. */
const INSTRUMENT_NEEDS: Record<Instrument, Recipe['needs'][]> = { flute: [{ stick: 1 }], drum: [{ log: 1 }, { stick: 4 }] };

/** The items an instrument would use (held first, then within 2 m; the agent's own or nobody's), or what is missing. */
function instrumentCheck(ctx: ToolContext, kind: Instrument): Outcome | { ids: string[] } {
  const tries: Gathered[] = INSTRUMENT_NEEDS[kind].map((needs) => gatherMaterials(ctx.world, ctx.agent, needs, ctx.sys.homes));
  for (const g of tries) if (g.ok) return { ids: g.itemIds };
  const parts = tries.map((g) => (g.ok ? '' : missingParts(g)));
  return { ok: false, message: `You're missing: ${parts.join(', or ')}.` };
}

function makeInstrument(ctx: ToolContext, kind: Instrument): ToolResult {
  const first = instrumentCheck(ctx, kind);
  if ('ok' in first) return first;
  return timed(ctx, INSTRUMENT_SECONDS, `making ${itemPhrase(kind)}`, () => {
    const now = instrumentCheck(ctx, kind);
    if ('ok' in now) return now;
    const { world, agent } = ctx;
    for (const id of now.ids) {
      const it = world.items.get(id);
      const holder = it?.heldBy ? world.agents.get(it.heldBy) : undefined;
      if (holder) holder.inventory = holder.inventory.filter((h) => h !== id);
      world.removeItem(id);
    }
    agent.inventory = agent.inventory.filter((id) => !now.ids.includes(id));
    const got = receive(ctx, kind);
    return { ok: true, message: `You made ${itemPhrase(kind)}.${feetWords(got.held)}` };
  }, 'idle', { work: 'craft' });
}

// ---------- play_music ----------

/** The first drum or flute in the agent's hands. */
const heldInstrument = (ctx: ToolContext): Item | undefined =>
  ctx.agent.inventory.map((id) => ctx.world.items.get(id)).find((it): it is Item => !!it && (INSTRUMENTS as readonly string[]).includes(it.kind));

/**
 * Playing as an activity until `p.until`: it ends early, unfinished, when the instrument leaves the agent's hands, and
 * stopping it (finished, cut short, or ended early) stops the music, once. Only a tune played to its end is art.
 */
function playing(ctx: ToolContext, p: Playing): ToolResult {
  const label = `playing the ${p.instrument}`;
  const music = ctx.sys.music;
  const ours = (a: AgentBody): boolean => { const now = music?.of(a.id); return !!now && now.since === p.since && now.itemId === p.itemId; };
  const stop = (a: AgentBody): void => { if (ours(a)) music?.stop(a.id, ctx.emit); };
  let done: Outcome = { ok: false, message: '' };
  const activity: Activity = {
    kind: 'timed', untilT: p.until, label, anim: 'idle',
    endWhen: (_w, a) => !a.inventory.includes(p.itemId) || !ours(a),
    finish: (w, a) => {
      stop(a);
      const played = Math.round(w.t - p.since);
      done = a.inventory.includes(p.itemId) && w.t >= p.until - 1
        ? { ok: true, message: `You played the ${p.instrument} for ${played} s.` }
        : { ok: false, message: `You stopped playing the ${p.instrument} after ${played} s: it isn't in your bag any more.` };
      return done.message;
    },
    cut: (_w, a) => { stop(a); return { ok: false, message: cutShort(label) }; },
  };
  return { ok: true, message: `You start ${label}.`, activity, finish: () => done };
}

function playMusic(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world: w, agent } = ctx;
  const music = ctx.sys.music;
  if (!music) return DIDNT;
  const item = heldInstrument(ctx);
  if (!item) return NO_INSTRUMENT;
  const seconds = typeof args.seconds === 'number' ? args.seconds : PLAY.otherwise;
  music.stop(agent.id, ctx.emit);                                     // a new tune ends the one before
  const p: Playing = { instrument: item.kind as Instrument, itemId: item.id, since: w.t, until: w.t + seconds };
  music.start(agent, p, ctx.emit);
  return playing(ctx, p);
}

/** A resumed run puts back the tune an agent was playing (it is in Snapshot.extra.music; activities aren't saved). */
export function resumeMusic(ctx: ToolContext): ToolResult | null {
  const p = ctx.sys.music?.of(ctx.agent.id);
  return p ? playing(ctx, p) : null;
}

export const ART_TOOLS: ToolDef[] = [
  {
    name: 'arrange', stage: 7, kind: 'activity', category: 'playing', available: always,
    params: { shape: { type: 'string', required: true, description: 'heart, circle, line, star, spiral or a capital letter A-Z.' } },
    description: `Lay out stones, shells, sticks, logs, planks, stone blocks or blocks on the ground ${AHEAD} m ahead of you in that shape: `
      + `${ARRANGE.min} to ${ARRANGE.max} of them, held first, then ones lying within ${ARRANGE.reach} m. `
      // Ruling OU (P7: layDown lets go); a thing let go in a home is its owner's (Ruling CH, H1)
      + `Yours become nobody's, in a home its owner's (yours where you live); others' stay theirs. ${ARRANGE.seconds} s.`,
    run: (ctx, args) => arrange(ctx, String(args.shape ?? '')),
  },
  {
    name: 'build_sandcastle', stage: 7, kind: 'activity', category: 'playing', available: always, params: {},
    description: `A 1 m square of sand with a little tower at each corner, ${AHEAD} m in front of you; you must stand on sand. `
      + `It is yours. ${SANDCASTLE_SECONDS} s.`,
    run: buildSandcastle,
  },
  {
    name: 'build_pattern', stage: 7, kind: 'activity', category: 'playing', available: always,
    sinceRules: 4,                                               // Stage 4's rules (Ruling MY): older runs never had it (R-OF8)
    params: {
      place: { type: 'string', required: true, description: 'Where its middle goes: a place, an id or x,y.' },
      rows: { type: 'string', required: true, description: 'The grid, north row first, rows split by /.' },
      title: { type: 'string', description: `What it shows, at most ${TITLE_MAX} characters.` },
    },
    description: `Lay things out flat in a pattern, like S.S/.S./S.S (up to ${PATTERN.max} by ${PATTERN.max}). `
      + 'S stone, H shell, K stick, F flowers, B block, P plank, L log, Q stone block; . is empty. '
      + `Uses what you carry, what lies within ${ARRANGE.reach} m, and what is yours or nobody's in your own or a common chest within reach.`,
    run: buildPattern,
  },
  {
    name: 'make_instrument', stage: 7, kind: 'activity', category: 'working', available: always,
    params: { kind: { type: 'string', required: true, enum: [...INSTRUMENTS], description: '' } },
    description: 'A drum from 1 log or 4 sticks, a flute from 1 stick: materials you hold or that lie within 2 m '
      + `(held first; only yours or nobody's). ${INSTRUMENT_SECONDS} s.`,
    run: (ctx, args) => makeInstrument(ctx, args.kind as Instrument),
  },
  {
    name: 'play_music', stage: 7, kind: 'activity', category: 'playing', available: always,
    params: {
      seconds: { type: 'number', min: PLAY.min, max: PLAY.max, description: `Default ${PLAY.otherwise}.` },
    },
    description: `Play a drum or a flute you hold; every agent within ${MUSIC.range} m hears it while it lasts.`,
    run: playMusic,
  },
];
