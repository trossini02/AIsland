import type { ToolCall } from '../../shared/agentTypes';
import { bullets } from './fakeSociety';

/**
 * The `fake-builder` Demo policy (Task 6.4, Ruling BA): a deterministic stand-in that gathers, crafts and builds, for e2e
 * and dev only. Like the other demos it reads only what a real model is given (its observation) and uses only the tools
 * the run offers. It chops down the nearest tree (walking to the forest when none is in sight), crafts planks from a log,
 * and stacks them on one spot 1 m beside it: a small tower of 8 blocks (2 m), crafting more planks halfway. A first block
 * refused on its spot moves the tower to the next spot beside it. Each step waits for its result line before the next;
 * while it waits it only looks around (an instant action), so a walk, a chop or a craft is never cut short.
 */
export interface BuilderMemory {
  phase: Phase;
  /** The tool whose result it waits for, if any. */
  awaiting: string | null;
  /** Chops that failed so far; it gives up after CHOP_TRIES. */
  failedChops: number;
  /** It has walked to the forest already. */
  wentToForest: boolean;
  /** Planks crafted so far (each craft makes 4). */
  crafts: number;
  /** The tower's spot as x,y once it starts building, and which of the spots beside it that is. */
  site: string | null;
  siteIndex: number;
  /** Blocks it placed on the tower. */
  placed: number;
}

type Phase = 'chop' | 'forest' | 'craft' | 'build' | 'done';

export const newBuilderMemory = (): BuilderMemory =>
  ({ phase: 'chop', awaiting: null, failedChops: 0, wentToForest: false, crafts: 0, site: null, siteIndex: 0, placed: 0 });

/** The tower's height in blocks (0.25 m each): 2 m, within an agent's reach from the ground (about 2.25 m). */
const TOWER = 8;
/** Each craft makes 4 planks: two crafts make the tower. */
const PER_CRAFT = 4;
const CRAFTS = TOWER / PER_CRAFT;
const CHOP_TRIES = 4;
/** Where the tower may go, metres from where it stands: east first, then south, west, north and the corners. */
const SPOTS: [dx: number, dy: number][] = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];

const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });
const LOOK = call('look_around');
/** The tools it uses: without any of them it only looks around. */
const NEEDS = ['chop', 'go_to', 'craft', 'build'];

/** Where it stands, from "YOU: at (14.0, 8.0), standing on grass ...", or null. */
function position(obs: string): { x: number; y: number } | null {
  const m = /^YOU: at \((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)/m.exec(obs);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/**
 * The final result of `tool` among the last results, or null while it is still under way. A walk-first tool reports its
 * arrival on the way ("chop: You reached the tree."); that isn't the result yet.
 */
function resultOf(obs: string, tool: string): string | null {
  const lines = bullets(obs, 'RESULTS OF YOUR LAST ACTIONS:')
    .filter((r) => r.startsWith(`${tool}: `)).map((r) => r.slice(tool.length + 2))
    .filter((r) => !r.startsWith('You reached '));
  return lines.length ? lines[lines.length - 1] : null;
}

/** One decision for the builder demo: its thought and its one action. `tools`: the tools this run offers. */
export function builderStep(obs: string, tools: Set<string>, mem: BuilderMemory): { thought: string; action: ToolCall } {
  if (!NEEDS.every((t) => tools.has(t))) return { thought: 'There is nothing to build with here.', action: LOOK };
  if (mem.awaiting) {
    const result = resultOf(obs, mem.awaiting);
    if (result === null) return { thought: 'Still at it.', action: LOOK };
    const tool = mem.awaiting;
    mem.awaiting = null;
    learn(mem, tool, result);
  }
  const start = (tool: string, args: Record<string, unknown>, thought: string): { thought: string; action: ToolCall } => {
    mem.awaiting = tool;
    return { thought, action: call(tool, args) };
  };
  switch (mem.phase) {
    case 'chop':
      return start('chop', { target: 'tree' }, 'I need wood. That tree will do.');
    case 'forest':
      mem.wentToForest = true;
      return start('go_to', { target: 'forest' }, 'There are trees in the forest.');
    case 'craft':
      return start('craft', { recipe: 'plank' }, 'Planks from a log.');
    case 'build': {
      if (mem.site === null) {
        const here = position(obs);
        const [dx, dy] = SPOTS[mem.siteIndex];
        if (!here) { mem.phase = 'done'; return { thought: 'I am not sure where I am.', action: LOOK }; }
        mem.site = `${(here.x + dx).toFixed(1)},${(here.y + dy).toFixed(1)}`;
      }
      return start('build', { material: 'plank', at: mem.site }, mem.placed === 0 ? 'A tower, right here.' : 'One more block on my tower.');
    }
    case 'done':
      return { thought: mem.placed > 0 ? 'My tower stands.' : 'Maybe another time.', action: LOOK };
  }
}

/** What a finished tool's result tells it: what to do next. */
function learn(mem: BuilderMemory, tool: string, result: string): void {
  switch (tool) {
    case 'chop':
      if (result.startsWith('You chopped down')) { mem.phase = 'craft'; return; }
      if (++mem.failedChops >= CHOP_TRIES) mem.phase = 'done';
      else if (result.startsWith("You don't see any") && !mem.wentToForest) mem.phase = 'forest';   // no tree in sight: the forest first
      return;
    case 'go_to':
      mem.phase = 'chop';
      return;
    case 'craft':
      if (result.startsWith('You made')) { mem.crafts++; mem.phase = 'build'; return; }
      mem.phase = 'done';
      return;
    case 'build':
      if (result.startsWith('You placed')) {
        mem.placed++;
        if (mem.placed >= TOWER) mem.phase = 'done';
        else if (mem.placed % PER_CRAFT === 0) mem.phase = mem.crafts < CRAFTS ? 'craft' : 'done';
        return;
      }
      if (result.startsWith('You have no plank')) { mem.phase = mem.crafts < CRAFTS ? 'craft' : 'done'; return; }
      // The first block refused on this spot: the next spot beside it. Once the tower has begun, it is as tall as it gets.
      if (mem.placed === 0 && mem.siteIndex + 1 < SPOTS.length) { mem.siteIndex++; mem.site = null; return; }
      mem.phase = 'done';
  }
}
