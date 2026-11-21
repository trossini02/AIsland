import type { RunConfig } from '../../shared/config';
import type { WorldObject } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { homeMark } from '../law/homes';
import { lawsText } from '../law/laws';
import { REACH, type World } from '../world';
import { BIG } from '../worldgen/bigLayout';
import { LIBRARY_BOOKS } from '../worldgen/village';
import { norm, walkUpTo } from './hands';
import { objectLabel, placeList, placeNotes } from './look';
import type { ToolContext, ToolDef, ToolResult } from './registry';

const [MAP_BOOK, FOOD_BOOK, LAWS_BOOK] = LIBRARY_BOOKS;

/** What each book is about, as word stems a title may use ("the law book", "fish"); the best match wins. */
const BOOK_WORDS: Record<string, string[]> = {
  [MAP_BOOK]: ['map'],
  [FOOD_BOOK]: ['plant', 'fish', 'food'],
  [LAWS_BOOK]: ['law', 'rule'],
};

/** Where each food comes from, for the plants and fish book (the numbers come from ITEM_DEFS). */
const FOOD_SOURCE: Record<string, string> = {
  berries: 'picked from berry bushes',
  mushroom: 'picked from mushroom patches in the forest',
  vegetable: 'picked ripe from the farm beds',
  fish: 'caught in the lake, the stream or the sea',
  cooked_fish: 'a fish cooked at a lit fire',
};

/** How far a walk to the reading spot may end from it. */
const SPOT_SLACK = 0.75;

const inLibrary = (p: XY): boolean => p.x > BIG.library.x0 && p.x < BIG.library.x1 && p.y > BIG.library.y0 && p.y < BIG.library.y1;

/** The book a title means: the exact title (with or without "the"), else the one its words point to; null if none or unclear. */
function findBook(raw: string): string | null {
  const key = norm(raw).replace(/^the /, '');
  const exact = LIBRARY_BOOKS.find((t) => norm(t).replace(/^the /, '') === key);
  if (exact) return exact;
  const words = key.split(/[^a-z]+/).filter(Boolean);
  const scores = LIBRARY_BOOKS.map((t) => words.filter((w) => BOOK_WORDS[t].some((stem) => w.startsWith(stem))).length);
  const best = Math.max(...scores);
  return best > 0 && scores.filter((n) => n === best).length === 1 ? LIBRARY_BOOKS[scores.indexOf(best)] : null;
}

/** "- berries: +15 food (picked from berry bushes)." for every food, with what eating it can do to you on this island. */
function foodLines(w: World): string[] {
  const { hurtSelf } = w.cfg.rules;
  return Object.entries(ITEM_DEFS).flatMap(([kind, def]) => {
    if (!def.food) return [];
    const risk = def.food.risk === 'raw' && hurtSelf ? ' Raw fish can make you sick.'
      : def.food.risk === 'poison' && hurtSelf && w.cfg.vitals.health ? ' Some are poisonous.' : '';
    const from = FOOD_SOURCE[kind] ? ` (${FOOD_SOURCE[kind]})` : '';
    return [`- ${def.name}: +${def.food.hunger} food${from}.${risk}`];
  });
}

/**
 * The book's fixed text, read where the agent stands (the map gives directions from there, as check_map does). The
 * laws book holds this run's own laws (spec §12.6), in the system prompt's words.
 */
function bookText(ctx: ToolContext, title: string): string {
  if (title === LAWS_BOOK) return `You read "${title}": ${lawsText(ctx.world.cfg.law.illegal)}`;
  if (title === MAP_BOOK) return [`You read "${title}". The places of the island, from where you stand:`, ...placeList(ctx.world, ctx.agent.pos, homeMark(ctx.world, ctx.sys.homes, ctx.agent.id), placeNotes(ctx))].join('\n');
  return [`You read "${title}". What each food gives you when you eat it (your food goes up to 100):`, ...foodLines(ctx.world)].join('\n');
}

const reachOf = (shelf: WorldObject): number => shelf.radius + REACH;
/** At a shelf: within reach of it and inside the library (nobody reads through the wall). */
const atShelf = (ctx: ToolContext, shelf: WorldObject): boolean => inLibrary(ctx.agent.pos) && dist2(ctx.agent.pos, shelf.pos) <= reachOf(shelf);

function readBook(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const raw = String(args.title);
  const title = findBook(raw);
  if (!title) return { ok: false, message: `There's no book called "${raw.trim()}" here. The shelves hold: ${LIBRARY_BOOKS.join(', ')}.` };
  const shelves = [...ctx.world.objects.values()].filter((o) => o.kind === 'library_shelf')
    .sort((a, b) => dist2(ctx.agent.pos, a.pos) - dist2(ctx.agent.pos, b.pos));
  if (!shelves.length) return { ok: false, message: 'There are no books on this island.' };
  const read = () => ({ ok: true, message: bookText(ctx, title) });
  if (shelves.some((s) => atShelf(ctx, s))) return read();
  // The reading spot: the floor just past the shelf's end on the room side (shelves stand east-west in the west half).
  const shelf = shelves[0];
  const spot = { x: shelf.pos.x + shelf.radius + 1, y: shelf.pos.y };
  return walkUpTo(ctx, spot, `the ${objectLabel(shelf)}`, SPOT_SLACK, () => (atShelf(ctx, shelf) ? read() : { ok: false, message: "You can't reach the books from here." }));
}

export const LIBRARY_TOOLS: ToolDef[] = [
  {
    name: 'read_book', stage: 4, kind: 'activity', category: 'exploring',
    available: (run: RunConfig) => run.world.island === 'big',                // Ruling AG: where there is a library
    params: { title: { type: 'string', required: true, description: `A title, or a word from it: ${LIBRARY_BOOKS.join(', ')}.` } },
    description: 'At a bookshelf in the library; walks to one first.',
    run: readBook,
  },
];
