import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { bigWorld, fullWorld } from '../../../shared/config';
import type { Pos } from '../../../shared/geometry';
import { CELL, type GridDims } from '../../../sim/voxels';
import { generateWorld } from '../../../sim/worldgen';
import { buildingsOf, type Building } from './buildings';
import { decorChunk } from './decor';
import { easeOut } from './easing';
import { CUT, RoofFades, chooseCuts, inside, zoneOf } from './roofCut';

// Task 5.8 (P5): which roofs fade, so the owner can see inside a house.

const full5 = generateWorld(fullWorld(1));
const houses5 = buildingsOf(full5.objects);
const homeOf = (list: readonly Building[], k: number): Building => list.find((b) => b.home === k)!;
const middle = (b: Building, h = b.floorH): Pos => ({ x: (b.area.x0 + b.area.x1) / 2, y: (b.area.y0 + b.area.y1) / 2, h });
const DEG = Math.PI / 180;
/** Following `p`; the camera 16 m off, looking a little down at it. */
const follow = (p: Pos) => ({ followed: p, target: { ...p, h: p.h + 1 }, cameraDist: 16, lookDown: 30 * DEG });
/** Not following: the camera `dist` m from `target`, looking `down` degrees below level. */
const look = (target: Pos, dist: number, down: number) => ({ followed: null, target, cameraDist: dist, lookDown: down * DEG });
const none: ReadonlySet<string> = new Set();

describe('chooseCuts (Task 5.8, P5)', () => {
  it('following someone inside house 2 cuts house 2', () => {
    const home2 = homeOf(houses5, 2);
    expect(chooseCuts(houses5, follow(middle(home2)), none)).toEqual([home2.id]);
    // Only that house, wherever the camera looks meanwhile.
    const home1 = homeOf(houses5, 1);
    expect(chooseCuts(houses5, { ...follow(middle(home2)), target: middle(home1), cameraDist: 10, lookDown: 60 * DEG }, none)).toEqual([home2.id]);
  });

  it('standing in the doorway is not inside; once cut, it stays cut until 1 m outside', () => {
    const home1 = homeOf(houses5, 1);
    expect(home1.door.side).toBe('south');
    const at = (dy: number): Pos => ({ x: home1.door.x, y: home1.area.y1 + dy, h: home1.floorH });
    const doorway: Pos = { x: home1.door.x, y: home1.door.y, h: home1.floorH };
    expect(inside(home1, doorway, CUT.enterM)).toBe(false);
    expect(chooseCuts(houses5, follow(doorway), none)).toEqual([]);
    expect(chooseCuts(houses5, follow(at(-1)), none)).toEqual([home1.id]);           // 1 m in
    const was = new Set([home1.id]);
    expect(chooseCuts(houses5, follow(doorway), was)).toEqual([home1.id]);           // back in the doorway: still cut
    expect(chooseCuts(houses5, follow(at(0.9)), was)).toEqual([home1.id]);           // 0.9 m outside the wall
    expect(chooseCuts(houses5, follow(at(1.1)), was)).toEqual([]);                   // more than 1 m outside
  });

  it('looking down at house 1 from 20 m cuts it; from 40 m, or from a low level look, it does not', () => {
    const home1 = homeOf(houses5, 1);
    const target = middle(home1, home1.floorH + 0.8);
    expect(chooseCuts(houses5, look(target, 20, 60), none)).toEqual([home1.id]);
    expect(chooseCuts(houses5, look(target, 40, 60), none)).toEqual([]);
    expect(chooseCuts(houses5, look(target, 20, 21), none)).toEqual([]);
    // Just outside its walls nothing is cut, however steep the look.
    expect(chooseCuts(houses5, look({ ...target, y: home1.area.y0 - 0.3 }, 20, 80), none)).toEqual([]);
  });

  it('while following, walking past a wall cuts nothing', () => {
    const home1 = homeOf(houses5, 1);
    const past: Pos = { x: (home1.area.x0 + home1.area.x1) / 2, y: home1.area.y0 - 0.5, h: home1.floorH };
    expect(chooseCuts(houses5, follow(past), none)).toEqual([]);
    expect(chooseCuts(houses5, { ...follow(past), target: middle(home1), cameraDist: 8, lookDown: 70 * DEG }, none)).toEqual([]);
  });

  it('cuts at most 8', () => {
    const one = homeOf(houses5, 1);
    const ten = Array.from({ length: 10 }, (_, n): Building => ({ ...one, id: `door#${100 + n}` }));   // ten on one spot
    expect(chooseCuts(ten, follow(middle(one)), none)).toHaveLength(CUT.max);
    expect(chooseCuts(ten, look(middle(one), 10, 60), none)).toEqual(ten.slice(0, 8).map((b) => b.id));
    expect(CUT.max).toBe(8);
  });
});

describe('zoneOf (Task 5.8): each roof cell belongs to one building', () => {
  const full10 = generateWorld({ ...fullWorld(1), homes: 10 });
  const houses10 = buildingsOf(full10.objects);
  const zone10 = zoneOf(houses10, full10.grid.dims);

  /** The floor's cell level of a building (its floor's top face is floorH). */
  const floorK = (b: Building, dims: GridDims): number => Math.round((b.floorH - dims.h0) / CELL) - 1;

  it("cutting home 1 leaves home 4's roof whole", () => {
    const g = full10.grid, { x0, y0, h0, nh } = g.dims;
    const z1 = houses10.indexOf(homeOf(houses10, 1)), z4 = houses10.indexOf(homeOf(houses10, 4));
    const [h1, h4] = [houses10[z1], houses10[z4]];
    expect(h1.area.x0 - h4.area.x1).toBeCloseTo(0.25);                              // side by side, 0.25 m apart
    const top4 = floorK(h4, g.dims) + 12;                                            // the first layer over its walls
    const grow = CUT.grow * CELL;
    const inArea = (a: Building['area'], x: number, y: number, by = 0) => x >= a.x0 - by && x <= a.x1 + by && y >= a.y0 - by && y <= a.y1 + by;
    let own = 0;
    for (let j = 0; j < g.dims.ny; j++) {
      for (let i = 0; i < g.dims.nx; i++) {
        const x = x0 + (i + 0.5) * CELL, y = y0 + (j + 0.5) * CELL;
        if (!inArea(h4.area, x, y, grow) || inArea(h1.area, x, y)) continue;
        for (let k = top4; k < nh; k++) {
          if (g.get(i, j, k) === B.Air) continue;
          expect(zone10(i, j, k), `cell ${i},${j},${k}`).not.toBe(z1);
          if (inArea(h4.area, x, y)) { expect(zone10(i, j, k)).toBe(z4); own++; }
        }
      }
    }
    expect(own).toBeGreaterThan(100);
    // Its eaves too, the east one hanging into the 0.25 m gap towards home 1: each fades with home 4's roof, not home 1's.
    const eaves = [7, 8].flatMap((cx) => [8, 9].flatMap((cy) => decorChunk(g, cx, cy)))
      .filter((d) => d.kind === 'eave' && d.y > h0 + top4 * CELL - 0.1 && inArea(h4.area, d.x, d.z, 0.1));
    expect(eaves.some((d) => d.x > h4.area.x1)).toBe(true);
    for (const d of eaves) expect(zone10.at(d.x, d.y, d.z), `eave at ${d.x},${d.y},${d.z}`).toBe(z4);
    // And home 1's west eave, in the same gap, fades with home 1.
    const west1 = [8].flatMap((cx) => [8, 9].flatMap((cy) => decorChunk(g, cx, cy)))
      .filter((d) => d.kind === 'eave' && d.x < h1.area.x0 && d.x > h1.area.x0 - 0.1 && d.y > h0 + top4 * CELL - 0.1);
    expect(west1.length).toBeGreaterThan(0);
    for (const d of west1) expect(zone10.at(d.x, d.y, d.z)).toBe(z1);
  });

  it("a building's zone starts on its walls' top, where its eaves sit, and takes in its chimney (Full and Big, ten homes)", () => {
    const big10 = generateWorld({ ...bigWorld(1), homes: 10 });
    for (const gen of [full10, big10]) {
      const g = gen.grid, { x0, y0, nh } = g.dims;
      const list = buildingsOf(gen.objects);
      const zone = zoneOf(list, g.dims);
      expect(list.length).toBeGreaterThan(10);
      for (const [z, b] of list.entries()) {
        const columns: [number, number][] = [];
        for (let j = 0; j < g.dims.ny; j++) {
          const y = y0 + (j + 0.5) * CELL;
          if (y < b.area.y0 || y > b.area.y1) continue;
          for (let i = 0; i < g.dims.nx; i++) {
            const x = x0 + (i + 0.5) * CELL;
            if (x >= b.area.x0 && x <= b.area.x1) columns.push([i, j]);
          }
        }
        // Its eaves: the lowest roof block over its walls (the columns round its edge; inside, a book can be a roof block).
        const [iA, iB] = [Math.min(...columns.map((c) => c[0])), Math.max(...columns.map((c) => c[0]))];
        const [jA, jB] = [Math.min(...columns.map((c) => c[1])), Math.max(...columns.map((c) => c[1]))];
        let eaves = nh;
        for (const [i, j] of columns) {
          if (i !== iA && i !== iB && j !== jA && j !== jB) continue;
          for (let k = 0; k < eaves; k++) if (g.get(i, j, k) === B.Roof) { eaves = k; break; }
        }
        expect(eaves, b.id).toBe(floorK(b, g.dims) + 12);
        const wrong: string[] = [];
        for (const [i, j] of columns) {
          for (let k = 0; k < nh; k++) if (zone(i, j, k) !== (k >= eaves ? z : -1)) wrong.push(`${i},${j},${k}: ${zone(i, j, k)}`);
        }
        expect(wrong.slice(0, 5), `${b.id}: ${wrong.length} cells in the wrong zone`).toEqual([]);
      }
    }
  }, 60_000);

  it('gives no zone to a cell far from every building, nor to buildings past the first 32', () => {
    const dims: GridDims = { nx: 1100, ny: 8, nh: 24, x0: 0, y0: 0, h0: 0 };
    const row = Array.from({ length: CUT.zones + 1 }, (_, n): Building => ({
      id: `door#${n + 1}`, area: { x0: n * 8, x1: n * 8 + 1, y0: 0, y1: 1 }, floorH: 0.25,
      door: { side: 'south', x: n * 8 + 0.5, y: 0.875 }, home: null, owner: null,
    }));
    const zone = zoneOf(row, dims);
    const over = 13;                                                             // floor cell 0: walls to 11, roof from 12
    expect(zone(Math.floor((31 * 8 + 0.5) / CELL), 1, over)).toBe(31);
    expect(zone(Math.floor((32 * 8 + 0.5) / CELL), 1, over)).toBe(-1);
    expect(zone(Math.floor((31 * 8 + 0.5) / CELL), 1, 11)).toBe(-1);
    expect(zone(Math.floor(5 / CELL), 1, over)).toBe(-1);                       // 4 m from the nearest
    expect(zone(-1, 1, over)).toBe(-1);
  });
});

describe('RoofFades (Task 5.8): the dithered fade of each roof', () => {
  it('fades a roof out in 0.2 s and back in 0.3 s on the strong ease-out, turning back from where it is', () => {
    const f = new RoofFades();
    const cut = new Set([3]);
    let crossed = 0;
    for (let n = 0; n < 6; n++) if (f.step(cut, 1 / 60, false)) crossed++;          // 0.1 s of the 0.2 s
    expect(f.fade[3]).toBeCloseTo(easeOut(0.5), 5);
    expect(f.fade[2]).toBe(0);
    for (let n = 0; n < 6; n++) if (f.step(cut, 1 / 60, false)) crossed++;
    expect(f.fade[3]).toBe(1);
    expect(crossed).toBe(1);                                                        // shadows drawn again once, at half way
    f.step(new Set(), 0.15, false);                                                 // half of the 0.3 s back
    expect(f.fade[3]).toBeCloseTo(1 - easeOut(0.5), 5);
    const mid = f.fade[3];
    expect(f.step(cut, 0, false)).toBe(false);                                      // cut again: from where it is, no jump
    expect(f.fade[3]).toBeCloseTo(mid, 6);
    f.step(cut, 0.2 * (1 - mid), false);
    expect(f.fade[3]).toBe(1);
  });

  it('under reduced motion a roof goes and comes back at once', () => {
    const f = new RoofFades();
    expect(f.step(new Set([0]), 1 / 60, true)).toBe(true);
    expect(f.fade[0]).toBe(1);
    expect(f.step(new Set(), 1 / 60, true)).toBe(true);
    expect(f.fade[0]).toBe(0);
    expect(f.step(new Set(), 1 / 60, true)).toBe(false);
  });
});
