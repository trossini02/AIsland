import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { ALL_ILLEGAL, fullWorld, type WorldConfig } from '../../shared/config';
import type { GeneratedWorld, WorldObject } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { NavGrid } from '../nav';
import { zombieBarred } from '../shelter';
import { REACH, World } from '../world';
import { POST_SPOTS, addPolicePost } from './full';
import { doorSpec } from './houses';
import { generateWorld } from './index';
import { addObject } from './places';
import { FULL } from './layout';
import type { Rect } from './terrain';

const police = (seed: number): WorldConfig => ({ ...fullWorld(seed), law: { enforcement: 'police', officer: 'agent-1', illegal: { ...ALL_ILLEGAL } } });
const POST = FULL.police;
const inRect = (p: XY, r: Rect) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
const byKind = (w: GeneratedWorld, kind: WorldObject['kind']) => w.objects.filter((o) => o.kind === kind);
const middle = (r: Rect): XY => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
/** Terrain and loose decoration only: what the post may replace without cutting anything. */
const TERRAIN: number[] = [B.Air, B.Grass, B.Dirt, B.FlowerRed, B.FlowerYellow, B.FlowerWhite];

let lawsOnly: GeneratedWorld;
let withPost: GeneratedWorld;
/** Version 1's laws-only island (Task 3.2): the spare spots are tried there; on version 2 the village stands on them. */
let lawsOnlyV1: GeneratedWorld;
beforeAll(() => {
  lawsOnly = generateWorld(fullWorld(1));
  withPost = generateWorld(police(1));
  lawsOnlyV1 = generateWorld({ ...fullWorld(1), worldgenVersion: 1 });
});

/** The cells whose blocks differ between two islands of the same seed. */
function differing(a: GeneratedWorld, b: GeneratedWorld): number[] {
  const out: number[] = [];
  for (let c = 0; c < a.grid.data.length; c++) if (a.grid.data[c] !== b.grid.data[c]) out.push(c);
  return out;
}

describe('the Full island police post (police runs only, Ruling DS)', () => {
  it('a laws-only Full island has no post: no desk, no cell, no place', () => {
    expect(byKind(lawsOnly, 'police_desk')).toEqual([]);
    expect(byKind(lawsOnly, 'jail_cell')).toEqual([]);
    expect(lawsOnly.places.some((p) => p.name === 'police post')).toBe(false);
  });

  it('a police run gets a stone post at x −4..2, y 12..17 with a desk and a jail cell whose state carries its rectangle', () => {
    const [desk] = byKind(withPost, 'police_desk');
    const [cell] = byKind(withPost, 'jail_cell');
    expect(byKind(withPost, 'police_desk')).toHaveLength(1);
    expect(byKind(withPost, 'jail_cell')).toHaveLength(1);
    expect(POST).toMatchObject({ x0: -4, x1: 2, y0: 12, y1: 17 });
    expect(inRect(desk.pos, POST) && !inRect(desk.pos, POST.cell)).toBe(true);
    expect(cell.state.area).toEqual({ ...POST.cell });
    expect(inRect(cell.pos, POST.cell)).toBe(true);
    const place = withPost.places.find((p) => p.name === 'police post')!;
    expect(place.aliases).toContain('police');
    expect(inRect(place.center, POST)).toBe(true);
    const g = withPost.grid;
    expect(g.get(...g.cellOf(POST.x0 + 0.125, 13, desk.pos.h + 0.5))).toBe(B.StoneBrick);
    expect(g.get(...g.cellOf(POST.cell.x0 + 0.125, 15.5, desk.pos.h + 0.5))).toBe(B.StoneBrick);
  });

  it('draws nothing from the shared generation: everything else is exactly the laws-only island', () => {
    for (const c of differing(lawsOnly, withPost)) expect(inRect(withPost.grid.centerOf(...withPost.grid.fromIndex(c)), POST), `cell ${c}`).toBe(true);
    // World version 2 (Task 3.2): every building's door object comes last, after the post's desk and cell, the post's own last.
    const [things, doors] = [(g: GeneratedWorld) => g.objects.filter((o) => o.kind !== 'door'), (g: GeneratedWorld) => byKind(g, 'door')];
    const extra = things(withPost).slice(things(lawsOnly).length);
    expect(JSON.stringify(things(withPost).slice(0, things(lawsOnly).length))).toBe(JSON.stringify(things(lawsOnly)));
    expect(extra.map((o) => o.kind).sort()).toEqual(['jail_cell', 'police_desk']);
    expect(JSON.stringify(doors(withPost).slice(0, -1))).toBe(JSON.stringify(doors(lawsOnly)));
    expect(withPost.objects.at(-1)).toMatchObject({ kind: 'door', state: { side: 'north' } });
    expect(JSON.stringify(withPost.items)).toBe(JSON.stringify(lawsOnly.items));
    expect(JSON.stringify(withPost.places.slice(0, lawsOnly.places.length))).toBe(JSON.stringify(lawsOnly.places));
    expect(JSON.stringify(withPost.spawns)).toBe(JSON.stringify(lawsOnly.spawns));
    expect(withPost.skipped).toEqual([]);
  });

  it('cuts nothing: the post only replaces terrain and flowers, for a sample of seeds', () => {
    for (const seed of [1, 2, 3, 879813057, 1827500113]) {
      const a = seed === 1 ? lawsOnly : generateWorld(fullWorld(seed));
      const b = seed === 1 ? withPost : generateWorld(police(seed));
      expect(byKind(b, 'jail_cell'), `seed ${seed}`).toHaveLength(1);
      for (const c of differing(a, b)) expect(TERRAIN, `seed ${seed}: block ${a.grid.data[c]} at cell ${c}`).toContain(a.grid.data[c]);
      for (const o of a.objects) {
        const cells = Array.isArray(o.state.cells) ? (o.state.cells as number[]) : [];
        for (const c of cells) expect(b.grid.data[c], `seed ${seed}: ${o.id}`).toBe(a.grid.data[c]);
      }
    }
  }, 60_000);

  it('the desk can be reached from a spawn, and the cell from the desk through the barred gap (Ruling AT)', () => {
    const w = new World(police(1), withPost, 3600);
    const nav = new NavGrid(w);
    const [desk] = byKind(withPost, 'police_desk');
    const [cell] = byKind(withPost, 'jail_cell');
    // The floor just north of the desk, within reach of it (a desk, like a table, could be climbed onto).
    const byDesk = { x: desk.pos.x, y: desk.pos.y - 1 };
    expect(dist2(byDesk, desk.pos)).toBeLessThanOrEqual(REACH);
    expect(nav.findPath(w.spawns[0], byDesk)!.reached).toBe(true);
    const p = nav.findPath(byDesk, cell.pos)!;
    expect(p.reached).toBe(true);
    // The desk is west of the cell, whose west wall is solid: the way in goes round north of it, through the gap.
    expect(p.points.some((q) => q.y < POST.cell.y0) && inRect(p.points.at(-1)!, POST.cell)).toBe(true);
    expect(p.points.every((q) => Math.abs(q.h - desk.pos.h) < 0.3)).toBe(true);
  });
});

/**
 * A laws-only version-1 Full island of seed 1 with a stone lying in the middle of each of `blocked`, so the post can't
 * stand there (nothing may be cut, Ruling DS). Version 1: on version 2 the village stands on the spare spots (Task 3.2).
 */
function blockedIsland(blocked: readonly Rect[]): GeneratedWorld {
  const gen = generateWorld({ ...fullWorld(1), worldgenVersion: 1 });
  blocked.forEach((r, n) => {
    const p = middle(r);
    gen.items.push({ id: `stone#${900 + n}`, kind: 'stone', pos: { ...p, h: gen.grid.standH(p.x, p.y) }, vel: null, heldBy: null, owner: null, meta: {} });
  });
  return gen;
}

describe('the police post on a spare spot, or none (Ruling DS fallbacks)', () => {
  it('with FULL.police blocked the post stands on the second spot, and its cell, place, shelter and ways follow it', () => {
    const gen = blockedIsland([POST]);
    const spot = POST_SPOTS[1];
    expect(addPolicePost(gen)).toEqual(spot);
    expect(spot).toMatchObject({ x0: POST.x0, x1: POST.x1, y0: POST.y0 + 7, y1: POST.y1 + 7 });
    const [desk] = byKind(gen, 'police_desk');
    const [cell] = byKind(gen, 'jail_cell');
    expect(inRect(desk.pos, spot) && !inRect(desk.pos, spot.cell)).toBe(true);
    expect(cell.state.area).toEqual({ x0: POST.cell.x0, x1: POST.cell.x1, y0: POST.cell.y0 + 7, y1: POST.cell.y1 + 7 });
    expect(gen.places.find((p) => p.name === 'police post')!.center).toEqual(middle(spot));
    expect(gen.skipped).toEqual([]);
    // The shelter follows the spot used, not FULL.police: its door hung as world version 2 hangs it (addFullDoors, Task 3.5).
    addObject(gen, doorSpec(spot, 'north', spot.x0 + 1.5, desk.pos.h));
    const w = new World(police(1), gen, 3600);
    expect(zombieBarred(w, middle(spot)) && zombieBarred(w, middle(spot.cell))).toBe(true);
    expect(zombieBarred(w, middle(POST))).toBe(false);
    // The desk can be reached, and the cell from beside the desk through the gap.
    const nav = new NavGrid(w);
    const byDesk = { x: desk.pos.x, y: desk.pos.y - 1 };
    expect(nav.findPath(w.spawns[0], byDesk)!.reached).toBe(true);
    const p = nav.findPath(byDesk, cell.pos)!;
    expect(p.reached).toBe(true);
    expect(p.points.some((q) => q.y < spot.cell.y0) && inRect(p.points.at(-1)!, spot.cell)).toBe(true);
    // Nothing cut: only terrain and flowers inside the spot changed.
    for (const c of differing(lawsOnlyV1, gen)) {
      expect(inRect(gen.grid.centerOf(...gen.grid.fromIndex(c)), spot), `cell ${c}`).toBe(true);
      expect(TERRAIN).toContain(lawsOnlyV1.grid.data[c]);
    }
    for (const o of lawsOnlyV1.objects) {
      for (const c of Array.isArray(o.state.cells) ? (o.state.cells as number[]) : []) expect(gen.grid.data[c], o.id).toBe(lawsOnlyV1.grid.data[c]);
    }
  });

  it('with every spot blocked there is no post: nothing is built or thrown, and the island says what it left out', () => {
    const gen = blockedIsland(POST_SPOTS);
    expect(() => addPolicePost(gen)).not.toThrow();
    expect(byKind(gen, 'police_desk')).toEqual([]);
    expect(byKind(gen, 'jail_cell')).toEqual([]);
    expect(gen.places.some((p) => p.name === 'police post')).toBe(false);
    expect(gen.skipped).toEqual(['the police post']);
    expect(differing(lawsOnlyV1, gen)).toEqual([]);
    const w = new World(police(1), gen, 3600);
    expect(zombieBarred(w, middle(POST))).toBe(false);
  });
});
