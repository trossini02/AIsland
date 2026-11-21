import { B, BLOCKS, isSolid } from '../../../shared/blocks';
import type { GeneratedWorld, Place, WorldObject } from '../../../shared/entities';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { ONSEN_RIM } from '../../../sim/worldgen/structures';
import type { Building } from './buildings';
import type { Decor, DecorKind } from './decor';

// Task 5.11: the props of the places and the town's buildings, drawn from the places, the objects and the grid (Ruling
// FB): the market's striped sloped awning, its goods and its sign; the onsen's stone lanterns and bamboo fence; the port's
// bollards, lamp post and crates; the town hall's bell cupola, the shop's and the library's boards and the lamps by the
// police station's and the cabin's doors. Pictures only: nothing here is a block, so the sim and its hashes never see them.

/** A prop's box; `glow` ones (a lantern's window, a lamp's glass) glow warm at night. */
export type Prop = Decor & { glow?: true };

/** The walk map's cell (metres), as the sim's (`NAV_CELL`, a test checks they agree): props keep off its cells' middles. */
export const WALK_CELL = 0.5;
/** How far a prop keeps from a walk-map cell's middle it must not hold (metres). */
const MARGIN = 0.01;
/** The grid's sea level (metres): h 0. */
const SEA_LEVEL = 0;
/** How far over or under the sea a dock's deck is looked for (metres): worldgen lays it 0.75 m over the sea. */
const DECK_BAND = 2;
/**
 * How far along the dock from a bollard the walk-map cells beside it must be water (metres): those a body standing within
 * a head's half-width (0.27 m) of the pile can be in.
 */
const BESIDE = 0.75;
/**
 * A stall's flat awning, as worldgen stands it: at least `over` cells (2 m) over the ground the counter stands on, on at
 * least `posts` plank posts at its corners. Cloth anywhere else (an agent's) is never hidden.
 */
const STALL = { over: 8, posts: 2 };
/** An edit within this of a prop's footprint (metres) can change the props: their support, the hidden awning. */
const PROP_NEAR = 1;

/** The props' sizes (metres) and colours (sRGB). Original art: no game's look. */
export const PROPS = {
  /**
   * The market's awning: 0.25 m stripes of cream and terracotta down its slope, its front `drop` lower than its back and
   * `lift` over the flat cloth it stands for, reaching `front` past the stall's front, `back` past its back, in `steps`
   * steps `thick` thick, `stripe` wide. Its posts are drawn up to it in the planks' colour.
   */
  awning: { cream: 0xefe6d2, terracotta: 0xc0573e, stripe: 0.25, drop: 0.4, lift: 0.35, front: 0.3, back: 0.1, thick: 0.07 },
  /** Goods on a market counter: fruit in crates, fish in a basket. */
  goods: { fruit: [0xc8372d, 0xe8892b, 0xe8c838, 0x7fae3a] as const, fish: 0x9fb3c0, crate: 0x8a5a32, basket: 0xb0864e, inset: 0.07 },
  /** A sign board: a dark back, a cream face and a picture on it in small boxes. */
  board: { wood: 0x4a3020, face: 0xefe6d2, books: [0xc0392b, 0x2e6db4, 0x3f8f4a, 0xd9a520, 0x7a4fa0, 0x2a8c8c, 0x7a4a2a] as const },
  /** An onsen's stone lantern, `size` square and `tall` tall, its window glowing at night. */
  lantern: { stone: 0x9a9a95, roof: 0x7b7b77, window: 0xf3e3c0, size: 0.3, tall: 0.7 },
  /** The onsen's bamboo fence: poles `pole` square, `every` apart, `tall` tall (every other one a little shorter). */
  fence: { greens: [0x7fa35a, 0x6e9450] as const, pole: 0.08, every: 0.12, tall: 0.6, short: 0.55 },
  /** A bollard: a dark pile `size` square standing `over` over the deck, with a rope round it. */
  bollard: { colour: 0x45474d, rope: 0xc8b48a, size: 0.2, over: 0.4, gap: 0.04 },
  /** A lamp: a dark post or arm and a glass that glows at night. */
  lamp: { post: 0x2f3136, glass: 0xf6e7c4, tall: 2.2 },
  /** The port's crates. */
  crate: { colours: [0x8a5a32, 0x9c6a3c] as const, sizes: [0.45, 0.38] as const },
  /** The town hall's cupola: cream posts, a dark cap, a bronze bell. */
  cupola: { wood: 0xefe6d2, cap: 0x5c2a20, bell: 0xc9a13a, finial: 0x3a3a3f, size: 1.2 },
};

type Grid = Pick<VoxelGrid, 'dims' | 'get' | 'surfaceH'>;
type Side = Building['door']['side'];
/** A box by its corners (metres: x east, y up, z south). */
type Span = [number, number];

/**
 * The props of an island's places and buildings (Task 5.11), and the grid cells the view hides for them (the market's flat
 * awning, whose sloped one is drawn instead). Everything comes from the places, the objects and the grid as it stands, so
 * a version-1 island (an old run) gets the market's, the onsen's and the port's props too; the town's need `buildings`.
 *
 * No prop stands in a doorway, nor where a body standing on the walk map meets it, but for the few that can only stand on
 * walkable ground (Ruling PD: the onsen's lanterns and fence on its rim, the port's crates, goods on a counter whose top is
 * walkable): those keep clear of every walk-map cell's middle, and a body walking there can pass through them.
 */
export function placeProps(gen: Pick<GeneratedWorld, 'grid' | 'places' | 'objects'>, buildings: readonly Building[]): { boxes: Prop[]; hidden: number[] } {
  const g: Grid = gen.grid;
  const { nx, ny, nh, x0: gx, y0: gy, h0 } = g.dims;
  const boxes: Prop[] = [];
  const hidden: number[] = [];
  const get = (i: number, j: number, k: number): number => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nh ? B.Air : g.get(i, j, k));
  const colOf = (x: number, z: number): [number, number] => [Math.floor((x - gx) / CELL), Math.floor((z - gy) / CELL)];
  const layerAt = (h: number): number => Math.floor((h - h0) / CELL);
  const box = (kind: DecorKind, [xa, xb]: Span, [ya, yb]: Span, [za, zb]: Span, colour: number, glow = false): Prop => {
    const p: Prop = { kind, x: (xa + xb) / 2, y: (ya + yb) / 2, z: (za + zb) / 2, sx: xb - xa, sy: yb - ya, sz: zb - za, turn: 0, colour };
    if (glow) p.glow = true;
    return p;
  };
  const middle = { x: gx + (nx * CELL) / 2, z: gy + (ny * CELL) / 2 };

  for (const o of gen.objects) if (o.kind === 'market_counter') market(o);
  for (const o of gen.objects) if (o.kind === 'onsen_pool') onsen(o);
  for (const p of gen.places) if (p.name === 'port') port(p);
  for (const b of buildings) town(b);
  return { boxes, hidden };

  // ---------- the market ----------

  /**
   * A market counter: goods on its top, and, where a flat cloth awning stands over it on four posts (the Full island's
   * stall), that awning hidden and a striped one sloping down to the stall's front drawn instead, with a sign under it.
   */
  function market(counter: WorldObject): void {
    const cells = solidCells(counter);
    if (!cells.length) return;
    const ci0 = Math.min(...cells.map((c) => c[0])), ci1 = Math.max(...cells.map((c) => c[0]));
    const cj0 = Math.min(...cells.map((c) => c[1])), cj1 = Math.max(...cells.map((c) => c[1]));
    const kTop = Math.max(...cells.map((c) => c[2]));
    const top = h0 + (kTop + 1) * CELL;
    goods([gx + ci0 * CELL, gx + (ci1 + 1) * CELL], [gy + cj0 * CELL, gy + (cj1 + 1) * CELL], top);
    awning(counter, (ci0 + ci1) / 2, (cj0 + cj1) / 2, kTop);
  }

  /** Four goods along the counter's top (`xs` × `zs`, metres, its top at `top`): a crate of fruit, a basket of fish, and so on. */
  function goods(xs: Span, zs: Span, top: number): void {
    const alongX = xs[1] - xs[0] >= zs[1] - zs[0];
    const [la, lb] = alongX ? xs : zs, [wa, wb] = alongX ? zs : xs;
    const n = Math.max(1, Math.min(4, Math.floor((lb - la) / 0.5 + 1e-6)));
    const slot = (lb - la) / n, { inset, fruit, fish, crate, basket } = PROPS.goods;
    const half = Math.min(slot, wb - wa) / 2 - inset;                       // each good's half-size across the counter
    const put = (kind: DecorKind, a: Span, w: Span, h: number, colour: number): void => {
      boxes.push(alongX ? box(kind, a, [top, top + h], w, colour) : box(kind, w, [top, top + h], a, colour));
    };
    const wm = (wa + wb) / 2;
    for (let s = 0; s < n; s++) {
      const m = la + (s + 0.5) * slot;
      const a: Span = [m - half, m + half], w: Span = [wm - half, wm + half];
      if (s % 2 === 0) {
        // A crate of fruit: the crate, and the fruit heaped in it, standing out over its rim in four lumps of two colours.
        put('goods', a, w, 0.2, crate);
        const [c1, c2] = s === 0 ? [fruit[0], fruit[1]] : [fruit[1], fruit[2]];
        const q = half - 0.03;
        for (const [da, dw, c] of [[-1, -1, c1], [1, 1, c1], [-1, 1, c2], [1, -1, c2]] as const) {
          const ac = m + (da * q) / 2, wc = wm + (dw * q) / 2;
          put('goods', [ac - q / 2 + 0.005, ac + q / 2 - 0.005], [wc - q / 2 + 0.005, wc + q / 2 - 0.005], 0.24 + (da > 0 ? 0.02 : 0), c);
        }
      } else {
        // A low basket: fish laid across it, or lemons and greens.
        put('goods', a, w, 0.12, basket);
        const fishy = s === 1;
        for (const d of [-1, 0, 1]) {
          const ac = m + d * half * 0.6;
          if (fishy) put('goods', [ac - 0.035, ac + 0.035], [wm - half + 0.03, wm + half - 0.03], 0.16, fish);
          else put('goods', [ac - 0.05, ac + 0.05], [wm - 0.05 + d * 0.04, wm + 0.05 + d * 0.04], 0.16, d === 0 ? fruit[3] : fruit[2]);
        }
      }
    }
  }

  /**
   * The flat cloth awning over a counter, if it has one: the lowest layer within 3 m over the counter's top holding Cloth
   * within 3 m of its middle (`ci`, `cj`, in cells), on posts at its corners. Its cells are hidden; a sloped, striped
   * awning is drawn over the same stall, its front (the side towards the market's "Market" sign, where the path comes in;
   * without one, towards the island's middle) PROPS.awning.drop lower than its back, the posts drawn up to it, and a sign
   * board hanging under its front edge.
   */
  function awning(counter: WorldObject, ci: number, cj: number, kTop: number): void {
    const reach = Math.round(3 / CELL);
    const posts = (r: [number, number, number, number], k: number): number =>
      [[r[0], r[2]], [r[1], r[2]], [r[0], r[3]], [r[1], r[3]]].filter(([i, j]) => get(i, j, k - 1) === B.Planks).length;
    let cloth: [number, number][] = [], kA = -1, rect: [number, number, number, number] = [0, 0, 0, 0];
    for (let k = Math.max(kTop + 1, layerAt(counter.pos.h) + STALL.over); k <= kTop + reach && kA < 0; k++) {
      const here: [number, number][] = [];
      for (let j = Math.floor(cj) - reach; j <= Math.ceil(cj) + reach; j++) {
        for (let i = Math.floor(ci) - reach; i <= Math.ceil(ci) + reach; i++) if (get(i, j, k) === B.Cloth) here.push([i, j]);
      }
      if (here.length < 4) continue;
      const r: [number, number, number, number] = [Math.min(...here.map((c) => c[0])), Math.max(...here.map((c) => c[0])),
        Math.min(...here.map((c) => c[1])), Math.max(...here.map((c) => c[1]))];
      if (posts(r, k) >= STALL.posts) [cloth, kA, rect] = [here, k, r];
    }
    if (kA < 0) return;
    for (const [i, j] of cloth) hidden.push(i + nx * j + nx * ny * kA);
    const [si0, si1, sj0, sj1] = rect;
    const X: Span = [gx + si0 * CELL, gx + (si1 + 1) * CELL], Z: Span = [gy + sj0 * CELL, gy + (sj1 + 1) * CELL];
    const flat = h0 + kA * CELL;                                                // the flat cloth's underside: the posts' tops
    const ground = counter.pos.h;
    const centre = { x: (X[0] + X[1]) / 2, z: (Z[0] + Z[1]) / 2 };
    const front = frontOf(counter, centre);
    const A = PROPS.awning;
    // In the awning's own frame: depth `d` from the stall's front edge in (negative in front of it), width `w` across it.
    const alongX = front === 'west' || front === 'east';
    const [D0, D1] = alongX ? X : Z, [W0, W1] = alongX ? Z : X;
    const depth = D1 - D0, stripes = Math.max(1, Math.round((W1 - W0) / A.stripe) + 1), side = (stripes * A.stripe - (W1 - W0)) / 2;
    const into = front === 'west' || front === 'north' ? 1 : -1;               // map metres per metre of depth
    const edge = into > 0 ? D0 : D1;                                           // the front edge, in map metres
    const at = (d: number): number => edge + into * d;
    const span = (d0: number, d1: number): Span => [Math.min(at(d0), at(d1)), Math.max(at(d0), at(d1))];
    const put = (kind: DecorKind, d: Span, y: Span, w: Span, colour: number): void => {
      const dm = span(d[0], d[1]);
      boxes.push(alongX ? box(kind, dm, y, w, colour) : box(kind, w, y, dm, colour));
    };
    const total = A.front + depth + A.back;
    const low = flat + A.lift;
    /** The awning's underside `d` metres into the stall from its front edge. */
    const bottomAt = (d: number): number => low + (A.drop * (d + A.front)) / total;
    // Task 5.12 fix round 1: each stripe one sloped slab from the front to the back (a sheared box), so the stripes run down
    // the slope unbroken; as sixteen steps, each step's lit edge crossed every stripe and the awning read as a check.
    const rise = into > 0 ? A.drop : -A.drop;                                   // map +axis runs into the stall: up
    for (let s = 0; s < stripes; s++) {
      const w: Span = [W0 - side + s * A.stripe, W0 - side + (s + 1) * A.stripe], d = span(-A.front, depth + A.back);
      const y: Span = [low, low + A.drop + A.thick], colour = s % 2 === 0 ? A.terracotta : A.cream;
      boxes.push({ ...(alongX ? box('awning', d, y, w, colour) : box('awning', w, y, d, colour)), slope: { along: alongX ? 'x' : 'z', rise } });
    }
    // The posts up to it: each corner post (planks under the cloth's corner cell) from its top to the awning over it, at
    // its back side, where the slope is higher (its front side is inside the slab).
    for (const [i, j] of [[si0, sj0], [si1, sj0], [si0, sj1], [si1, sj1]]) {
      if (get(i, j, kA - 1) !== B.Planks) continue;
      const x: Span = [gx + i * CELL, gx + (i + 1) * CELL], z: Span = [gy + j * CELL, gy + (j + 1) * CELL];
      const d = ((alongX ? (x[0] + x[1]) / 2 : (z[0] + z[1]) / 2) - edge) * into;
      boxes.push(box('stall', x, [flat, bottomAt(d + CELL / 2)], z, BLOCKS[B.Planks].color));
    }
    // A sign board hanging under the front edge, its face out, its bottom well over a body's head.
    const wm = (W0 + W1) / 2, dFace = -A.front + 0.06;
    const bottom = Math.max(ground + 2.25, low - 0.33), topB = low - 0.04;
    put('board', [dFace, dFace + 0.04], [bottom, topB], [wm - 0.6, wm + 0.6], PROPS.board.wood);
    for (const s of [-1, 1]) put('board', [dFace + 0.01, dFace + 0.03], [topB, low], [wm + s * 0.5 - 0.015, wm + s * 0.5 + 0.015], PROPS.board.wood);
    put('board', [dFace - 0.01, dFace], [bottom + 0.05, topB - 0.05], [wm - 0.52, wm + 0.52], PROPS.board.face);
    const ym = (bottom + topB) / 2;
    [PROPS.goods.fruit[0], PROPS.goods.fish, PROPS.goods.fruit[2]].forEach((c, n) => {
      put('board', [dFace - 0.02, dFace - 0.01], [ym - 0.05, ym + 0.05], [wm + (n - 1) * 0.3 - 0.05, wm + (n - 1) * 0.3 + 0.05], c);
    });
  }

  /** Which side of a stall is its front: the one facing the market's "Market" sign nearest it, else the island's middle. */
  function frontOf(counter: WorldObject, centre: { x: number; z: number }): Side {
    const signs = gen.objects.filter((o) => o.kind === 'sign' && o.state.text === 'Market' && Math.hypot(o.pos.x - counter.pos.x, o.pos.y - counter.pos.y) < 8);
    signs.sort((a, b) => Math.hypot(a.pos.x - centre.x, a.pos.y - centre.z) - Math.hypot(b.pos.x - centre.x, b.pos.y - centre.z));
    const to = signs.length ? { x: signs[0].pos.x - centre.x, z: signs[0].pos.y - centre.z } : { x: middle.x - centre.x, z: middle.z - centre.z };
    return Math.abs(to.x) >= Math.abs(to.z) ? (to.x < 0 ? 'west' : 'east') : to.z < 0 ? 'north' : 'south';
  }

  /** An object's cells (`state.cells`) that are still solid, as grid cells. */
  function solidCells(o: WorldObject): [number, number, number][] {
    const out: [number, number, number][] = [];
    for (const c of Array.isArray(o.state.cells) ? o.state.cells : []) {
      if (typeof c !== 'number' || !Number.isInteger(c) || c < 0) continue;
      const k = Math.floor(c / (nx * ny)), rest = c - k * nx * ny, j = Math.floor(rest / nx), i = rest - j * nx;
      if (isSolid(get(i, j, k))) out.push([i, j, k]);
    }
    return out;
  }

  // ---------- the onsen ----------

  /**
   * An onsen pool: two stone lanterns on the outer half of its stone rim, either side of a bamboo fence along the quarter
   * of the rim facing away from the island's middle. They stand only where the rim's stone does (a trail across the rim
   * keeps its gravel), and keep off every walk-map cell's middle (Ruling PD: the rim is walkable).
   */
  function onsen(pool: WorldObject): void {
    const c = { x: pool.pos.x, z: pool.pos.y }, r = pool.radius, R = r + ONSEN_RIM;
    const rimK = Math.round((pool.pos.h - h0) / CELL), rimTop = pool.pos.h + CELL;
    const isRim = (x: number, z: number): boolean => {
      const [i, j] = colOf(x, z);
      return get(i, j, rimK) === B.StoneBrick && !isSolid(get(i, j, rimK + 1));
    };
    const away = Math.atan2(c.x - middle.x, -(c.z - middle.z));                 // a bearing, radians: 0 north, π/2 east
    const point = (bearing: number, d: number) => ({ x: c.x + Math.sin(bearing) * d, z: c.z - Math.cos(bearing) * d });
    const F = PROPS.fence, quarter = Math.PI / 4;
    const steps = Math.floor((2 * quarter * (R - 0.1)) / F.every);
    for (let n = 0; n <= steps; n++) {
      const bearing = away - quarter + (2 * quarter * n) / steps;
      let d = R - 0.05;
      while (d > r && !isRim(point(bearing, d).x, point(bearing, d).z)) d -= 0.01;
      if (d <= r) continue;
      const p = point(bearing, d), h = n % 2 === 0 ? F.tall : F.short;
      const pole = [box('fence', [p.x - F.pole / 2, p.x + F.pole / 2], [rimTop, rimTop + h], [p.z - F.pole / 2, p.z + F.pole / 2], F.greens[n % 2])];
      const moved = offWalk(pole);
      if (moved && isRim(moved[0].x, moved[0].z) && within(moved[0], r, R)) boxes.push(...moved);
    }
    for (const s of [-1, 1]) {
      const l = lanternNear(away + s * (quarter + (9 * Math.PI) / 180));
      if (l) boxes.push(...l);
    }

    /** True when a box's middle is between d0 and d1 from the pool's middle. */
    function within(p: Prop, d0: number, d1: number): boolean {
      const d = Math.hypot(p.x - c.x, p.z - c.z);
      return d >= d0 - 1e-9 && d <= d1 + 1e-9;
    }

    /** A lantern on the rim's outer half near `bearing`, standing on its stone, off the walk-map cells' middles; or none. */
    function lanternNear(bearing: number): Prop[] | null {
      const L = PROPS.lantern;
      for (let t = 0; t <= 20; t++) {
        const b = bearing + (t % 2 === 0 ? 1 : -1) * Math.ceil(t / 2) * ((2 * Math.PI) / 180);
        for (let d = R - L.size / 2; d >= r + ONSEN_RIM / 2; d -= 0.02) {
          const p = point(b, d);
          const moved = offWalk(lantern(p.x, p.z, rimTop));
          if (!moved) continue;
          const m = { x: (Math.min(...moved.map((q) => q.x - q.sx / 2)) + Math.max(...moved.map((q) => q.x + q.sx / 2))) / 2,
            z: (Math.min(...moved.map((q) => q.z - q.sz / 2)) + Math.max(...moved.map((q) => q.z + q.sz / 2))) / 2 };
          const dm = Math.hypot(m.x - c.x, m.z - c.z);
          if (dm < r + ONSEN_RIM / 2 || dm > R) continue;
          if ([[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]].every(([a, e]) => isRim(m.x + a * 0.1, m.z + e * 0.1))) return moved;
        }
      }
      return null;
    }
  }

  /** A stone lantern (PROPS.lantern) centred on (x, z) standing at `base`: a slab, a post, a firebox with a glowing window, a roof. */
  function lantern(x: number, z: number, base: number): Prop[] {
    const L = PROPS.lantern;
    const sq = (kind: DecorKind, s: number, y0: number, y1: number, colour: number, glow = false, t = s): Prop =>
      box(kind, [x - s / 2, x + s / 2], [base + y0, base + y1], [z - t / 2, z + t / 2], colour, glow);
    return [
      sq('lantern', L.size, 0, 0.12, L.stone),
      sq('lantern', 0.14, 0.12, 0.34, L.stone),
      sq('lantern', 0.24, 0.34, 0.5, L.stone),
      sq('lantern', 0.26, 0.37, 0.47, L.window, true, 0.14),                  // the window, through the firebox both ways
      sq('lantern', 0.14, 0.37, 0.47, L.window, true, 0.26),
      sq('lantern', L.size, 0.5, 0.58, L.roof),
      sq('lantern', 0.2, 0.58, 0.64, L.roof),
      sq('lantern', 0.08, 0.64, L.tall, L.roof),
    ];
  }

  // ---------- the port ----------

  /**
   * The port's dock (its plank deck at the layer with the most planks round the port): bollards every 2 m along its long
   * edges where they stand over the sea, a lamp post at the corner of its sea end on the right looking out, and two
   * crates stacked at its land end against its other edge. The bollards and the lamp post stand in the sea against the
   * deck, piles from the sea floor, so nobody on the deck meets them; the crates stand on the deck (Ruling PD).
   */
  function port(place: Place): void {
    // The deck's layer: the one with the most planks within a metre of the port's middle (the dock's middle); then its
    // planks on that layer round the port.
    const reach = place.radius + 2;
    const [ci, cj] = colOf(place.center.x, place.center.y), m = Math.round(1 / CELL);
    const count = new Map<number, number>();
    for (let k = Math.max(0, layerAt(SEA_LEVEL - DECK_BAND)); k <= Math.min(nh - 1, layerAt(SEA_LEVEL + DECK_BAND)); k++) {
      for (let j = cj - m; j <= cj + m; j++) for (let i = ci - m; i <= ci + m; i++) if (get(i, j, k) === B.Planks) count.set(k, (count.get(k) ?? 0) + 1);
    }
    if (!count.size) return;
    const kd = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    const [ia, ja] = colOf(place.center.x - reach, place.center.y - reach), [ib, jb] = colOf(place.center.x + reach, place.center.y + reach);
    let [i0, i1, j0, j1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let j = ja; j <= jb; j++) {
      for (let i = ia; i <= ib; i++) {
        if (get(i, j, kd) !== B.Planks) continue;
        i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
      }
    }
    const X: Span = [gx + i0 * CELL, gx + (i1 + 1) * CELL], Z: Span = [gy + j0 * CELL, gy + (j1 + 1) * CELL];
    const deck = h0 + (kd + 1) * CELL;
    const alongX = X[1] - X[0] >= Z[1] - Z[0];
    const [L0, L1] = alongX ? X : Z, [E0, E1] = alongX ? Z : X;
    // The sea end: where the ground under the deck's middle line is lower (else the end farther from the island's middle).
    const under = (l: number): number => {
      const [i, j] = colOf(alongX ? l : (E0 + E1) / 2, alongX ? (E0 + E1) / 2 : l);
      for (let k = kd - 1; k >= 0; k--) if (isSolid(get(i, j, k))) return h0 + (k + 1) * CELL;
      return h0;
    };
    const a = under(L0 + 0.1), b = under(L1 - 0.1);
    const farther = Math.abs(L1 - (alongX ? middle.x : middle.z)) >= Math.abs(L0 - (alongX ? middle.x : middle.z));
    const out = a === b ? (farther ? 1 : -1) : b < a ? 1 : -1;                   // +1: the sea end is at L1
    const seaEnd = out > 0 ? L1 : L0, landEnd = out > 0 ? L0 : L1;
    // Looking out to sea, the right-hand edge (map: right of (dx, dz) is (−dz, dx)).
    const rightEdge = alongX ? (out > 0 ? E1 : E0) : (out > 0 ? E0 : E1);
    const leftEdge = rightEdge === E1 ? E0 : E1;
    const put = (kind: DecorKind, l: Span, y: Span, e: Span, colour: number, glow = false): void => {
      boxes.push(alongX ? box(kind, l, y, e, colour, glow) : box(kind, e, y, l, colour, glow));
    };
    // Bollards: piles against the deck's long edges, every 2 m in from the sea end, while all the ground beside the pile is
    // under the sea: the walk-map cells there are water, so no body stands where it would meet one.
    const P = PROPS.bollard;
    const ground = (l: number, e: number): number => g.surfaceH(alongX ? l : e, alongX ? e : l);
    for (const edge of [E0, E1]) {
      const outward = edge === E0 ? -1 : 1;
      const e: Span = outward < 0 ? [edge - P.gap - P.size, edge - P.gap] : [edge + P.gap, edge + P.gap + P.size];
      for (let s = 1; s < L1 - L0; s += 2) {
        const l = seaEnd - out * s;
        let wet = true;
        for (let dl = -BESIDE; dl <= BESIDE + 1e-9 && wet; dl += CELL) {
          for (let de = CELL / 2; de < WALK_CELL && wet; de += CELL) wet = ground(l + dl, edge + outward * de) < SEA_LEVEL;
        }
        if (!wet) break;
        const floor = ground(l, (e[0] + e[1]) / 2);
        put('bollard', [l - P.size / 2, l + P.size / 2], [floor, deck + P.over], e, P.colour);
        put('bollard', [l - P.size / 2 - 0.005, l + P.size / 2 + 0.005], [deck + 0.12, deck + 0.17], [e[0] - 0.005, e[1] + 0.005], P.rope);
      }
    }
    // The lamp post: a pile just past the sea end, at its right-hand corner, its glass high over the deck.
    const M = PROPS.lamp;
    const lp: Span = out > 0 ? [seaEnd + 0.04, seaEnd + 0.16] : [seaEnd - 0.16, seaEnd - 0.04];
    const ep: Span = rightEdge === E1 ? [E1 - 0.16, E1 - 0.04] : [E0 + 0.04, E0 + 0.16];
    const lm = (lp[0] + lp[1]) / 2, em = (ep[0] + ep[1]) / 2;
    const seaFloor = g.surfaceH(alongX ? lm : em, alongX ? em : lm);
    if (seaFloor < deck) {
      put('lamp', lp, [seaFloor, deck + 1.9], ep, M.post);
      put('lamp', [lm - 0.1, lm + 0.1], [deck + 1.9, deck + 2.12], [em - 0.1, em + 0.1], M.glass, true);
      put('lamp', [lm - 0.13, lm + 0.13], [deck + 2.12, deck + 2.17], [em - 0.13, em + 0.13], M.post);
      put('lamp', [lm - 0.04, lm + 0.04], [deck + 2.17, deck + M.tall], [em - 0.04, em + 0.04], M.post);
    }
    // Two crates stacked at the land end, against its left-hand edge, off the walk-map cells' middles along the dock.
    const [s0, s1] = PROPS.crate.sizes;
    const inward = leftEdge === E0 ? 1 : -1;
    const eSpan = (size: number, from = 0): Span => (inward > 0 ? [leftEdge + from, leftEdge + from + size] : [leftEdge - from - size, leftEdge - from]);
    const lStart = landEnd + out * 0.3;
    const l0: Span = out > 0 ? [lStart, lStart + s0] : [lStart - s0, lStart];
    const shift = offMiddles(l0, alongX ? gx : gy);
    if (shift === null) return;
    const L: Span = [l0[0] + shift, l0[1] + shift], lc = (L[0] + L[1]) / 2;
    put('crate', L, [deck, deck + s0], eSpan(s0), PROPS.crate.colours[0]);
    put('crate', [lc - s1 / 2, lc + s1 / 2], [deck + s0, deck + s0 + s1], eSpan(s1, 0.02), PROPS.crate.colours[1]);
  }

  // ---------- the town's buildings ----------

  /**
   * A generated building's props, by the place it holds: the town hall a bell cupola on its ridge, the shop and the library
   * a sign board over the door, the police station and the cabin (the Full island's `house`) a lamp beside the door.
   */
  function town(b: Building): void {
    const name = gen.places.find((p) => p.center.x > b.area.x0 && p.center.x < b.area.x1 && p.center.y > b.area.y0 && p.center.y < b.area.y1)?.name;
    if (name === 'town hall') cupola(b);
    else if (name === 'shop') board(b, 'shop');
    else if (name === 'library') board(b, 'library');
    else if (name === 'police station' || name === 'house') doorLamp(b);
  }

  /** The face of a building's door wall: where it is (map metres), which way is out, and the door's middle along it. */
  function doorWall(b: Building): { face: number; out: 1 | -1; alongX: boolean; door: number } {
    const side = b.door.side;
    const alongX = side === 'north' || side === 'south';
    const face = side === 'north' ? b.area.y0 : side === 'south' ? b.area.y1 : side === 'west' ? b.area.x0 : b.area.x1;
    return { face, out: side === 'north' || side === 'west' ? -1 : 1, alongX, door: alongX ? b.door.x : b.door.y };
  }

  /** A box against a building's door wall: `al` metres along it, `o` metres out from its face, `y` over its floor. */
  function onDoorWall(b: Building, kind: DecorKind, al: Span, o: Span, y: Span, colour: number, glow = false): void {
    const w = doorWall(b);
    const out: Span = w.out > 0 ? [w.face + o[0], w.face + o[1]] : [w.face - o[1], w.face - o[0]];
    const yy: Span = [b.floorH + y[0], b.floorH + y[1]];
    boxes.push(w.alongX ? box(kind, al, yy, out, colour, glow) : box(kind, out, yy, al, colour, glow));
  }

  /** True when the door wall stands at `along` (map metres), `over` metres over the floor: something to hang a prop on. */
  function wallAt(b: Building, along: number, over: number): boolean {
    const w = doorWall(b);
    const inside = w.face - (w.out * CELL) / 2;
    const [i, j] = w.alongX ? colOf(along, inside) : colOf(inside, along);
    return isSolid(get(i, j, layerAt(b.floorH + over)));
  }

  /**
   * A sign board over the door (PROPS.board), from 2.42 m to 2.7 m over the floor: under the eaves, clear of the dark band
   * round the walls' top (0.04 m out) and of the door's frame, on two small brackets; on its face the shop's goods or the
   * library's books.
   */
  function board(b: Building, what: 'shop' | 'library'): void {
    const { door } = doorWall(b), W = PROPS.board;
    if (!wallAt(b, door, 2.5)) return;
    onDoorWall(b, 'board', [door - 0.8, door + 0.8], [0.05, 0.09], [2.42, 2.7], W.wood);
    for (const s of [-1, 1]) onDoorWall(b, 'board', [door + s * 0.6 - 0.02, door + s * 0.6 + 0.02], [0, 0.05], [2.44, 2.48], W.wood);
    onDoorWall(b, 'board', [door - 0.7, door + 0.7], [0.09, 0.1], [2.46, 2.66], W.face);
    if (what === 'shop') {
      PROPS.goods.fruit.slice(0, 3).forEach((c, n) => onDoorWall(b, 'board', [door + (n - 1) * 0.3 - 0.05, door + (n - 1) * 0.3 + 0.05], [0.1, 0.11], [2.51, 2.61], c));
    } else {
      W.books.forEach((c, n) => {
        const a = door + (n - 3) * 0.14;
        onDoorWall(b, 'board', [a - 0.04, a + 0.04], [0.1, 0.11], [2.49, 2.49 + 0.13 + (n % 3) * 0.02], c);
      });
    }
  }

  /** A lamp beside the door, on the right as one walks in: an arm out from the wall and a lantern hanging from it, from 2.23 m up. */
  function doorLamp(b: Building): void {
    const w = doorWall(b), M = PROPS.lamp;
    // Walking in goes −out across the wall; the right of a heading (dx, dz) is (−dz, dx).
    const inX = w.alongX ? 0 : -w.out, inZ = w.alongX ? -w.out : 0;
    const right = w.alongX ? -inZ : inX;                                         // along the wall, in its own axis
    const a = w.door + right * 0.85;
    if (!wallAt(b, a, 2.5)) return;
    onDoorWall(b, 'lamp', [a - 0.02, a + 0.02], [0, 0.26], [2.5, 2.54], M.post);
    onDoorWall(b, 'lamp', [a - 0.1, a + 0.1], [0.1, 0.3], [2.46, 2.5], M.post);
    onDoorWall(b, 'lamp', [a - 0.075, a + 0.075], [0.125, 0.275], [2.26, 2.46], M.glass, true);
    onDoorWall(b, 'lamp', [a - 0.09, a + 0.09], [0.11, 0.29], [2.23, 2.26], M.post);
  }

  /**
   * The town hall's bell cupola, over its middle on the ridge (which runs along its longer side, as stampBuilding lays
   * it): a base astride the ridge, four posts, a bell hanging between them, and a stepped cap with a finial. None when the
   * roof under it is gone.
   */
  function cupola(b: Building): void {
    const C = PROPS.cupola, half = C.size / 2;
    const cx = (b.area.x0 + b.area.x1) / 2, cz = (b.area.y0 + b.area.y1) / 2;
    let ridge = -Infinity, foot = Infinity;
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) {
      const x = cx + dx * (half - 0.05), z = cz + dz * (half - 0.05);
      const top = g.surfaceH(x, z);
      const [i, j] = colOf(x, z);
      if (get(i, j, layerAt(top) - 1) !== B.Roof) return;                        // the roof under it is gone
      foot = Math.min(foot, top);
      if (dx === 0) ridge = top;
    }
    const sq = (kind: DecorKind, s: number, y0: number, y1: number, colour: number): Prop =>
      box(kind, [cx - s / 2, cx + s / 2], [y0, y1], [cz - s / 2, cz + s / 2], colour);
    const at = (h: number): number => ridge + h;
    boxes.push(sq('cupola', C.size, foot - 0.05, at(0.2), C.wood));
    const p = half - 0.12;
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      boxes.push(box('cupola', [cx + dx * p - 0.06, cx + dx * p + 0.06], [at(0.2), at(0.95)], [cz + dz * p - 0.06, cz + dz * p + 0.06], C.wood));
    }
    boxes.push(sq('bell', 0.38, at(0.42), at(0.47), C.bell), sq('bell', 0.32, at(0.47), at(0.75), C.bell), sq('bell', 0.12, at(0.75), at(0.85), C.bell));
    boxes.push(sq('bell', 0.04, at(0.85), at(0.95), C.finial));
    boxes.push(sq('cupola', C.size + 0.24, at(0.95), at(1.07), C.cap), sq('cupola', 1.0, at(1.07), at(1.19), C.cap), sq('cupola', 0.56, at(1.19), at(1.31), C.cap));
    boxes.push(sq('cupola', 0.08, at(1.31), at(1.56), C.finial));
  }

  // ---------- keeping off the walk map's cells ----------

  /**
   * The boxes moved by the least, along x or along z (whichever is less), so that their footprint holds no walk-map
   * cell's middle on that axis (Ruling PD); null when neither can be cleared.
   */
  function offWalk(group: Prop[]): Prop[] | null {
    const lo = (a: 'x' | 'z') => Math.min(...group.map((p) => p[a] - (a === 'x' ? p.sx : p.sz) / 2));
    const hi = (a: 'x' | 'z') => Math.max(...group.map((p) => p[a] + (a === 'x' ? p.sx : p.sz) / 2));
    const sx = offMiddles([lo('x'), hi('x')], gx), sz = offMiddles([lo('z'), hi('z')], gy);
    if (sx === null && sz === null) return null;
    const alongX = sz === null || (sx !== null && Math.abs(sx) <= Math.abs(sz));
    const by = alongX ? sx! : sz!;
    return group.map((p) => (alongX ? { ...p, x: p.x + by } : { ...p, z: p.z + by }));
  }
}

/**
 * The least shift (metres) that moves `span` (along a map axis whose grid starts at `origin`) off every walk-map cell's
 * middle on that axis, by MARGIN; null for a span too wide to fit between two of them.
 */
function offMiddles([a, b]: Span, origin: number): number | null {
  if (b - a + 2 * MARGIN >= WALK_CELL) return null;
  const first = origin + WALK_CELL / 2;
  const line = first + Math.ceil((a - MARGIN - first) / WALK_CELL) * WALK_CELL;   // the first middle at or past a − MARGIN
  if (line > b + MARGIN) return 0;
  const up = line + MARGIN - a, down = line - MARGIN - b;
  return Math.abs(up) <= Math.abs(down) ? up : down;
}

/** True when an edit in the column at (x, y) (map metres) can change the props: it is within PROP_NEAR of one's footprint. */
export function nearProps(boxes: readonly Prop[], x: number, y: number): boolean {
  return boxes.some((p) => Math.abs(x - p.x) <= p.sx / 2 + PROP_NEAR && Math.abs(y - p.z) <= p.sz / 2 + PROP_NEAR);
}

/**
 * True when an edit in the column at (x, y) can change the props (Task 5.12): it is near one drawn now, or near one the
 * island was made with (`made`, worked out before its edits), so mending the support of a prop that went brings it back.
 */
export function propsTouched(now: readonly Prop[], made: readonly Prop[], x: number, y: number): boolean {
  return nearProps(now, x, y) || nearProps(made, x, y);
}
