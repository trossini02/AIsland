import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { B } from '../shared/blocks';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { WorldObject } from '../shared/entities';
import { CELL } from '../sim/voxels';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

// Task 3.5 in a run: the doors are stepped every tick after everyone has moved, and the rooms follow the walls once the
// walk map has (a smash edits a block at once, while the walk map catches up when the tick's edits are published).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-doors-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });

function make(): RunController {
  const cfg: RunConfig = { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, askMood: false };
  const store = RunStore.create(root, cfg);
  const provider = new FakeProvider({ script: [LOOK, LOOK, LOOK] });
  return new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
}
const doorOf = (c: RunController): WorldObject => [...c.world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === 1)!;

describe('doors and rooms in a run', { timeout: 30_000 }, () => {
  it("Red's door opens while it stands by it and shuts once it is in, each tick", async () => {
    const c = make();
    const red = c.world.agents.get('agent-1')!;
    const door = doorOf(c);
    red.pos = { x: door.pos.x, y: door.pos.y + 0.5, h: c.world.grid.standH(door.pos.x, door.pos.y + 0.5) };   // just outside (a south door)
    c.start();
    await runFor(c, 0.2);
    expect(door.state.open).toBe(true);
    red.pos = { x: door.pos.x, y: door.pos.y - 2, h: c.world.grid.standH(door.pos.x, door.pos.y - 2) };       // 2 m in
    await runFor(c, 0.2);
    expect(door.state.open).toBe(false);
  });

  it('a hole knocked in a wall leaves the room open as soon as the walk map has caught up, within the tick', async () => {
    const c = make();
    const door = doorOf(c);
    const r = door.state.area as { x0: number; x1: number; y0: number; y1: number };
    c.start();
    await runFor(c, 0.2);
    expect(door.state.closed).toBe(true);
    // As a smash does it: blocks set at once, the walk map not rebuilt. A gap a walk-map cell wide, 2 m tall, in the
    // north (back) wall of home 1, whose door is in its south wall.
    const x0 = Math.floor((r.x0 + r.x1) / 2 / 0.5) * 0.5;
    for (const x of [x0 + CELL / 2, x0 + CELL * 1.5]) {
      for (let h = door.pos.h + CELL / 2; h < door.pos.h + 2; h += CELL) c.world.setBlock(...c.world.grid.cellOf(x, r.y0 + CELL / 2, h), B.Air);
    }
    await runFor(c, 0.1);
    expect(door.state.closed).toBe(false);
  });
});
