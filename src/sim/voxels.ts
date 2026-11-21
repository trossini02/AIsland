import type { Pos } from '../shared/geometry';
import { B, isOverhead, isSolid } from '../shared/blocks';

export const CELL = 0.25;
export interface GridDims { nx: number; ny: number; nh: number; x0: number; y0: number; h0: number }

export const GRID_STD: GridDims = { nx: 512, ny: 512, nh: 96, x0: -64, y0: -64, h0: -3 };
export const GRID_BIG: GridDims = { nx: 1024, ny: 1024, nh: 128, x0: -128, y0: -128, h0: -3 };
/** The Classic and Full islands' grid; the world generators still build only these. */
export const GRID = GRID_STD;

/** Dense block grid. Flat index = i + nx * (j + ny * k). */
export class VoxelGrid {
  data: Uint8Array;
  private readonly slab: number;

  constructor(readonly dims: GridDims = GRID_STD, data?: Uint8Array) {
    this.slab = dims.nx * dims.ny;
    this.data = data ?? new Uint8Array(this.slab * dims.nh);
  }

  private inBounds(i: number, j: number, k: number): boolean {
    return i >= 0 && i < this.dims.nx && j >= 0 && j < this.dims.ny && k >= 0 && k < this.dims.nh;
  }

  index(i: number, j: number, k: number): number {
    return i + this.dims.nx * j + this.slab * k;
  }

  fromIndex(cell: number): [number, number, number] {
    const k = Math.floor(cell / this.slab);
    const rest = cell - k * this.slab;
    const j = Math.floor(rest / this.dims.nx);
    return [rest - j * this.dims.nx, j, k];
  }

  get(i: number, j: number, k: number): number {
    return this.inBounds(i, j, k) ? this.data[this.index(i, j, k)] : B.Air;
  }

  set(i: number, j: number, k: number, b: number): void {
    if (this.inBounds(i, j, k)) this.data[this.index(i, j, k)] = b;
  }

  /** Highest solid cell in the column, or -1. */
  topSolid(i: number, j: number): number {
    for (let k = this.dims.nh - 1; k >= 0; k--) if (isSolid(this.get(i, j, k))) return k;
    return -1;
  }

  /** Highest non-Air cell in the column (liquids included), or -1. */
  topAny(i: number, j: number): number {
    for (let k = this.dims.nh - 1; k >= 0; k--) if (this.get(i, j, k) !== B.Air) return k;
    return -1;
  }

  /** Metres: top face of the highest solid at (x, y), or this.dims.h0 if none. */
  surfaceH(x: number, y: number): number {
    const [i, j] = this.cellOf(x, y, this.dims.h0);
    const k = this.topSolid(i, j);
    return k < 0 ? this.dims.h0 : this.dims.h0 + (k + 1) * CELL;
  }

  /** Metres: top face of the highest solid, non-overhead cell at (x, y), or this.dims.h0 if none. */
  standH(x: number, y: number): number {
    const [i, j] = this.cellOf(x, y, this.dims.h0);
    for (let k = this.dims.nh - 1; k >= 0; k--) {
      const b = this.get(i, j, k);
      if (isSolid(b) && !isOverhead(b)) return this.dims.h0 + (k + 1) * CELL;
    }
    return this.dims.h0;
  }

  /** Metres: top face of the highest solid cell (any type) whose top face is at most h + 0.01, or this.dims.h0 if none. */
  floorBelow(x: number, y: number, h: number): number {
    const [i, j] = this.cellOf(x, y, this.dims.h0);
    for (let k = this.dims.nh - 1; k >= 0; k--) {
      const top = this.dims.h0 + (k + 1) * CELL;
      if (top <= h + 0.01 && isSolid(this.get(i, j, k))) return top;
    }
    return this.dims.h0;
  }

  cellOf(x: number, y: number, h: number): [number, number, number] {
    return [
      Math.floor((x - this.dims.x0) / CELL),
      Math.floor((y - this.dims.y0) / CELL),
      Math.floor((h - this.dims.h0) / CELL),
    ];
  }

  centerOf(i: number, j: number, k: number): Pos {
    return {
      x: this.dims.x0 + (i + 0.5) * CELL,
      y: this.dims.y0 + (j + 0.5) * CELL,
      h: this.dims.h0 + (k + 0.5) * CELL,
    };
  }

  clone(): VoxelGrid {
    return new VoxelGrid(this.dims, this.data.slice());
  }
}
