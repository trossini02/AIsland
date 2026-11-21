import type { ItemKind } from '../../shared/entities';
import { mayUse, notYours } from '../owned';
import { reachableOf } from '../recipes';
import { timed } from './hands';
import type { ToolContext, ToolDef, ToolResult } from './registry';
import { feetWords, litFireNear, receive, waterNear } from './survival';

// Task 7.3, batch B (spec §12.3): the kitchen tools make_soup and squeeze_juice. What they use up is the agent's own or
// nobody's, held first, then lying within 2 m (Ruling FK, as craft); what they make is the agent's (spec §11.3).

type Outcome = { ok: boolean; message: string };

/** The foods a soup is made of: any 2 of these. */
const SOUP_FOODS: readonly ItemKind[] = ['berries', 'fish', 'cooked_fish', 'mushroom', 'vegetable'];
/** Sim seconds (Ruling DF). */
const SOUP_SECONDS = 20;
const JUICE_SECONDS = 5;
/** How near fresh water must be for a soup, in metres. */
const SOUP_WATER = 6;

const NEAR_FIRE: Outcome = { ok: false, message: 'You need to be near a lit fire for that.' };
const NO_WATER: Outcome = { ok: false, message: 'You need fresh water close by: a pond, lake, stream, spring or well.' };
const NO_FOODS: Outcome = { ok: false, message: 'You need 2 foods: berries, fish, mushrooms or vegetables.' };
const NO_BERRIES: Outcome = { ok: false, message: 'You need 2 handfuls of berries.' };

/** Uses up the items (held or lying), makes one `kind` for the agent, and says so, with where it went. */
function makeFrom(ctx: ToolContext, ids: string[], kind: ItemKind, said: string): Outcome {
  const { world, agent } = ctx;
  for (const id of ids) {
    agent.inventory = agent.inventory.filter((h) => h !== id);
    world.removeItem(id);
  }
  return { ok: true, message: `${said}${feetWords(receive(ctx, kind).held)}` };
}

/** An activity of `seconds` whose end checks everything again (`ready`) and then makes the thing; the call's result is what that said. */
function cooking(ctx: ToolContext, seconds: number, label: string, ready: () => Outcome | string[], make: (ids: string[]) => Outcome): ToolResult {
  return timed(ctx, seconds, label, () => {
    const now = ready();
    return Array.isArray(now) ? make(now) : now;
  }, 'idle', { work: 'cook' });
}

/**
 * The ids of `n` items of `kinds` the agent may use up (held first, then lying within 2 m), or why not: when another agent's
 * would make up the number, that it is theirs (Ruling GQ); else `none`.
 */
function usable(ctx: ToolContext, kinds: readonly ItemKind[], n: number, none: Outcome): Outcome | string[] {
  const all = reachableOf(ctx.world, ctx.agent, kinds);
  const mine = all.filter((it) => mayUse(it, ctx.agent.id, ctx.sys.homes));
  if (mine.length >= n) return mine.slice(0, n).map((it) => it.id);
  const theirs = all.find((it) => !mine.includes(it));
  return theirs && all.length >= n ? notYours(ctx.world, theirs, ctx.sys.homes) : none;
}

/** Why no soup can be made here now, or the 2 foods it would use: a lit fire within 2 m, fresh water within 6 m, 2 foods. */
function soupReady(ctx: ToolContext): Outcome | string[] {
  const { world, agent } = ctx;
  if (!litFireNear(world, agent.pos)) return NEAR_FIRE;
  if (!waterNear(world, agent.pos, SOUP_WATER).fresh) return NO_WATER;
  return usable(ctx, SOUP_FOODS, 2, NO_FOODS);
}

function makeSoup(ctx: ToolContext): ToolResult {
  const first = soupReady(ctx);
  if (!Array.isArray(first)) return first;
  return cooking(ctx, SOUP_SECONDS, 'making a soup', () => soupReady(ctx), (ids) => makeFrom(ctx, ids, 'soup', 'You made a soup.'));
}

function juiceReady(ctx: ToolContext): Outcome | string[] {
  return usable(ctx, ['berries'], 2, NO_BERRIES);
}

function squeezeJuice(ctx: ToolContext): ToolResult {
  const first = juiceReady(ctx);
  if (!Array.isArray(first)) return first;
  return cooking(ctx, JUICE_SECONDS, 'squeezing berries', () => juiceReady(ctx), (ids) => makeFrom(ctx, ids, 'juice', 'You squeezed a cup of juice.'));
}

export const KITCHEN_TOOLS: ToolDef[] = [
  {
    name: 'make_soup', stage: 7, kind: 'activity', category: 'working', available: (run) => run.world.vitals.hunger, params: {},
    description: `${SOUP_SECONDS} s, from 2 foods (berries, fish, mushrooms or vegetables) you hold or that lie within 2 m, yours or nobody's. `
      + `You must be within 2 m of a lit campfire or fireplace and ${SOUP_WATER} m of fresh water. A soup gives 45 food and 20 water.`,
    run: makeSoup,
  },
  {
    name: 'squeeze_juice', stage: 7, kind: 'activity', category: 'working', available: (run) => run.world.vitals.thirst, params: {},
    description: `2 handfuls of berries you hold or that lie within 2 m, yours or nobody's, make a cup of juice in ${JUICE_SECONDS} s. `
      + 'A juice gives 25 water and 5 food.',
    run: squeezeJuice,
  },
];
