import { B } from '../shared/blocks';
import { defaultAppearance } from '../shared/appearance';
import { classicWorld, fullWorld, slotOf } from '../shared/config';
import type { GeneratedWorld } from '../shared/entities';
import type { AgentBody } from '../shared/entities';
import { VoxelGrid } from './voxels';
import { World } from './world';
import { generateWorld } from './worldgen';

/** Flat grass square centred on the origin (top face at h), sea around it, no objects. */
export function flatGenerated(sizeM = 60, h = 1): GeneratedWorld {
  const grid = new VoxelGrid();
  const [i0, j0] = grid.cellOf(-sizeM / 2, -sizeM / 2, h);
  const [i1, j1] = grid.cellOf(sizeM / 2 - 0.001, sizeM / 2 - 0.001, h);
  const layers = Math.min(grid.dims.nh, Math.round((h - grid.dims.h0) / 0.25));
  for (let k = 0; k < layers; k++) {
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) grid.set(i, j, k, B.Grass);
  }
  return {
    grid, objects: [], items: [], places: [],
    spawns: [0, 2, -2, 4, -4].map((x) => ({ x, y: 0, h })),
    boundaryR: 58,
  };
}

export function makeWorld(kind: 'full' | 'classic' | 'flat' = 'flat', dayLengthSec = 3600): World {
  if (kind === 'flat') return new World(fullWorld(1), flatGenerated(), dayLengthSec);
  const cfg = kind === 'full' ? fullWorld(1) : classicWorld(1);
  return new World(cfg, generateWorld(cfg), dayLengthSec);
}

const SLOTS = {
  Red: { id: 'agent-1', color: 'red' },
  Blue: { id: 'agent-2', color: 'blue' },
  Green: { id: 'agent-3', color: 'green' },
  Yellow: { id: 'agent-4', color: 'yellow' },
  Purple: { id: 'agent-5', color: 'purple' },
  Orange: { id: 'agent-6', color: 'orange' },
  Pink: { id: 'agent-7', color: 'pink' },
  Teal: { id: 'agent-8', color: 'teal' },
  Brown: { id: 'agent-9', color: 'brown' },
  Grey: { id: 'agent-10', color: 'grey' },
} as const;

/** Adds a test agent at the next free spawn. */
export function withAgent(w: World, name = 'Red'): AgentBody {
  const slot = SLOTS[name as keyof typeof SLOTS] ?? SLOTS.Red;
  return w.addAgent(
    { id: slot.id, name, color: slot.color, provider: 'fake', model: 'fake', prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none', appearance: defaultAppearance(slotOf(slot.id)) },
    w.agents.size % w.spawns.length,
  );
}
