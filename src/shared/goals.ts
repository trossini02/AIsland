import { resetPeriodText } from '../agents/lifeText';
import { homeStarts, ownPlaces, placeNames, spawnSpots, villagePlaces } from '../sim/worldgen';
import { homeCount } from './agentLimit';
import type { RunConfig, WorldConfig } from './config';
import { dist2 } from './geometry';
import { AT_PLACE_MARGIN, SAPLING_GROW_DAYS, START_COINS } from './rules';
import { cleanText, formatSpan } from './text';
import { toolOn } from './toolCatalogue';
import { WORLDGEN_VERSION } from './versions';

/**
 * One shared goal per run (spec §16.1, Rulings GJ, IN; Task 8.0i): off by default. Every goal but the owner's own is
 * checked by the app from the world and its events, never from what agents say, and every agent is told it in one
 * identical paragraph. Pure, so the setup, the prompt, the sim and the report share it.
 */
export type GoalId = 'tower' | 'coins' | 'fish' | 'crafts' | 'trees' | 'gathering' | 'together' | 'survive' | 'no_crime' | 'custom';

/** A run's goal: its number (tower, coins, fish, crafts, trees), its place (together) or the owner's words (custom); null where it has none. */
export interface RunGoal { id: GoalId; n: number | null; place: string | null; text: string | null }

export interface GoalDef {
  id: GoalId;
  /** Its name in the setup, with N where its number goes. */
  label: string;
  /** Its number's range and the setup's first value, with the unit the setup shows; null for a goal without a number. */
  range: { min: number; max: number; start: number; unit: string } | null;
  /** Why a run's settings can't support it, in the Tools step's words; null when every run can. */
  needs: string | null;
  /** The app checks it (false: "Your own goal", which the owner ticks for each life). */
  auto: boolean;
  /** Decided when the life ends (everyone survives, a life without crime), not the moment it holds. */
  atEnd: boolean;
}

/** Your own goal: 1 to 200 characters, cleaned like the owner's other words (Ruling IN). */
export const CUSTOM_GOAL_MAX = 200;

const goalOf = (id: GoalId, label: string, range: GoalDef['range'], needs: string | null, auto = true, atEnd = false): GoalDef =>
  ({ id, label, range, needs, auto, atEnd });

/** The goals, in the setup's order (spec §16.1). */
export const GOALS: readonly GoalDef[] = [
  goalOf('tower', 'Build a tower at least N m tall', { min: 1, max: 10, start: 3, unit: 'm' }, 'Needs building and crafting switched on.'),
  goalOf('coins', 'Gather N coins between you', { min: 10, max: 500, start: 100, unit: 'coins' }, 'Needs money.'),
  goalOf('fish', 'Catch N fish between you', { min: 1, max: 30, start: 5, unit: 'fish' }, 'Needs the fish tool, which needs at least one vital.'),
  goalOf('crafts', 'Make N things between you', { min: 1, max: 30, start: 5, unit: 'things' }, 'Needs building and crafting switched on.'),
  goalOf('trees', 'Grow N trees', { min: 1, max: 10, start: 3, unit: 'trees' }, 'Needs the plant_tree tool switched on.'),
  goalOf('gathering', 'Hold a gathering everyone attends', null, 'Needs the calendar (create_event) and more than one agent.'),
  goalOf('together', 'Everyone together at a place', null, null),
  goalOf('survive', 'Everyone survives', null, 'Needs at least one vital, or zombies.', true, true),
  goalOf('no_crime', 'A life without crime', null, 'Needs more than one agent.', true, true),
  goalOf('custom', 'Your own goal', null, null, false),
];

export const GOAL_IDS: readonly GoalId[] = GOALS.map((g) => g.id);

export const goalDef = (id: GoalId): GoalDef => GOALS.find((g) => g.id === id)!;

const isGoalId = (v: unknown): v is GoalId => typeof v === 'string' && (GOAL_IDS as readonly string[]).includes(v);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The owner's own goal as every agent reads it: cleaned, without the full stop it may end with (the paragraph adds its own). */
const ownWords = (text: string | null): string => cleanText(text ?? '', CUSTOM_GOAL_MAX).replace(/[.!?]+$/, '').trimEnd();

/**
 * The goal in the words every agent gets (Ruling IN) and the feed shows ("Goal reached: <goal text> (…)."). The same for
 * every model; it names a tool only when the goal can be had, which needs that tool on (Ruling GB).
 */
export function goalText(g: RunGoal): string {
  const n = g.n ?? 0;
  switch (g.id) {
    case 'tower': return `build a tower at least ${n} m tall`;
    case 'coins': return `gather ${n} coins between you`;
    case 'fish': return `catch ${n} fish between you`;
    case 'crafts': return `craft ${plural(n, 'thing', 'things')} between you`;
    case 'trees': return n === 1 ? 'grow 1 tree from a seed you plant' : `grow ${n} trees from seeds you plant`;
    case 'gathering': return 'hold an event on the calendar that all of you attend';
    case 'together': return `everyone together at the ${g.place ?? ''}`;
    case 'survive': return 'everyone survives';
    case 'no_crime': return 'a life without crime';
    case 'custom': return ownWords(g.text);
  }
}

/** A number of hours written plainly: 2, 0.25, 1.5 (no trailing zeros). */
const hoursText = (h: number): string => `${Number(h.toFixed(4))} ${h === 1 ? 'hour' : 'hours'}`;

/**
 * The goal paragraph (Ruling IN): exactly "Your shared goal: <goal text>. You are all working on it together.", and with
 * resets on, "The island starts again every <period>, and the goal starts again with it." The period is on the island
 * clock, in the lives paragraph's words (Ruling NT: resetPeriodText, "every 2 island days"); a run made with rules older
 * than 4 keeps "every <N> hours of the run" (R-OF8: its report shows the paragraph). Every agent gets the same; null with
 * no goal, so the prompt is what it always was.
 */
export function goalParagraph(run: Pick<RunConfig, 'goal' | 'resetEveryHours' | 'dayLengthMinutes' | 'rulesVersion'>): string | null {
  const g = run.goal ?? null;
  if (g === null) return null;
  const every = run.resetEveryHours !== null && run.resetEveryHours > 0 ? run.resetEveryHours : null;
  const period = every === null ? null
    : run.rulesVersion >= 4 ? resetPeriodText(every, run.dayLengthMinutes) : `${hoursText(every)} of the run`;
  const resets = period === null ? '' : ` The island starts again every ${period}, and the goal starts again with it.`;
  return `Your shared goal: ${goalText(g)}. You are all working on it together.${resets}`;
}

/** The feed's line when a life reaches its goal: "Goal reached: <goal text> (1 h 12 min into this life)." */
export const goalReachedLine = (g: RunGoal, intoLife: number): string => `Goal reached: ${goalText(g)} (${formatSpan(intoLife)} into this life).`;

const anyVital = (run: RunConfig): boolean => Object.values(run.world.vitals).some(Boolean);
const on = (run: RunConfig, tool: string): boolean => toolOn(run.world.toolsOff, tool);

/** How long one life lasts, in hours of the run: the time between resets, or the whole run (endless until it is stopped). */
const lifeHours = (run: Pick<RunConfig, 'resetEveryHours' | 'lengthHours'>): number =>
  Math.min(run.resetEveryHours ?? Infinity, run.lengthHours ?? Infinity);

const toolOff = (tool: string): string => `Needs the ${tool} tool switched on.`;
const BUILD_OFF = 'Needs building and crafting switched on.';
const TWO = 'Needs more than one agent.';

/**
 * What in this run's settings keeps the goal from being had, by the very rule of each tool's `available` (a sim test keeps
 * the two in step), naming the switch that is off (review M1); null when nothing does.
 */
function missing(run: RunConfig, id: GoalId): string | null {
  const w = run.world;
  const two = run.agents.length > 1;
  switch (id) {
    case 'tower': return !w.abilities.buildCraft ? BUILD_OFF : !on(run, 'build') ? toolOff('build') : null;
    case 'coins':
      if (!w.money) return goalDef('coins').needs;
      // Ruling JT: a later life could start with the coins of the one before, so already reached.
      return run.resetEveryHours !== null && run.keepAcrossResets?.belongings === true
        ? 'With belongings kept across resets, a life can start with the coins of the one before, so it could start already reached.' : null;
    case 'fish': return !anyVital(run) ? 'Needs at least one vital: the fish tool needs one.' : !on(run, 'fish') ? toolOff('fish') : null;
    case 'crafts': return !w.abilities.buildCraft ? BUILD_OFF : !on(run, 'craft') ? toolOff('craft') : null;
    case 'trees': return on(run, 'plant_tree') ? null : toolOff('plant_tree');
    case 'gathering': return !two ? TWO : !on(run, 'create_event') ? toolOff('create_event') : null;
    case 'survive': return anyVital(run) || w.events.zombies ? null : goalDef('survive').needs;
    case 'no_crime': return two ? null : TWO;
    case 'together': case 'custom': return null;
  }
}

/**
 * Why this run's settings can't support the goal, in plain words, or null when they can (greyed with it in the setup, as
 * the Tools step greys a tool). Ruling JS: "Grow N trees" also needs a life longer than a sapling takes to grow; Ruling JT:
 * coins can't be a goal when a life can start with the coins of the one before.
 */
export function goalBlocked(run: RunConfig, id: GoalId): string | null {
  const why = missing(run, id);
  if (why !== null) return why;
  const grows = (run.dayLengthMinutes / 60) * SAPLING_GROW_DAYS;
  if (id === 'trees' && lifeHours(run) <= grows) {
    return `A tree takes an island day to grow (${hoursText(grows)} of the run with this day length), so a life here is too short.`;
  }
  return null;
}

/** Whether this run's settings can support the goal: `goalBlocked` says why not. */
export const goalAvailable = (run: RunConfig, id: GoalId): boolean => goalBlocked(run, id) === null;

/** The coins every agent holds between them as each life starts (Ruling JS): 20 each with Money on, none with it off. */
export const startCoins = (run: Pick<RunConfig, 'agents' | 'world'>): number => (run.world.money ? run.agents.length * START_COINS : 0);

/**
 * The island's places where all of the first `agents` agents already stand as a life starts (Ruling JS): there,
 * "Everyone together" would hold at once. In the first life agent n starts at spawn spot n; with `resets`, each later life
 * starts in its own house (Ruling MV: the k-th agent in home k, `homeStarts`), or at its spawn spot without one. "At a
 * place" is the together goal's own rule. The optional places (market, onsen, port) are left out: they stand far from
 * every island's spawns (a sim test checks).
 */
export function placesAtStart(world: Pick<WorldConfig, 'island' | 'worldgenVersion' | 'homes'>, agents: number, resets = false): string[] {
  const first = spawnSpots(world.island, world.worldgenVersion).slice(0, agents);
  if (first.length === 0) return [];
  const homes = homeStarts(world);
  const starts = resets ? [first, first.map((s, i) => homes[i] ?? s)] : [first];
  return [...ownPlaces(world.island, world.worldgenVersion), ...villagePlaces(world)]
    .filter((p) => starts.some((spots) => spots.every((s) => dist2(s, p.center) <= p.radius + AT_PLACE_MARGIN + 1e-6)))
    .map((p) => p.name);
}

/** The run starts the island again now and then (spec §4.6): there are lives after a reset. */
export const resetsOn = (run: Pick<RunConfig, 'resetEveryHours'>): boolean => run.resetEveryHours !== null;

/**
 * The island a run with these agents is built on, as the setup reads it (Task 3.2): one house per agent (`homeCount`, P1),
 * as `withCurrentVersions` will set when the run is made, so the setup offers, and checks, only the houses it will have.
 */
export const islandOf = (run: Pick<RunConfig, 'world' | 'agents'>): WorldConfig => ({ ...run.world, homes: homeCount(run.agents) });

/** The places of the island a run with these agents is built on (`islandOf`). */
export const runPlaceNames = (run: Pick<RunConfig, 'world' | 'agents'>): string[] => placeNames(islandOf(run));

/**
 * The island a new run made from this setup is built on (Task TR, fix round 1): `islandOf` at this app's world version, as
 * `withCurrentVersions` stamps it at Start, also for a setup copied from a run made on an older island ("Run again"). The
 * setup offers, and checks, the places that island has.
 */
export const newRunIsland = (run: Pick<RunConfig, 'world' | 'agents'>): WorldConfig => ({ ...islandOf(run), worldgenVersion: WORLDGEN_VERSION });

/**
 * The together goal's meeting place when the island a new run is made on (`newRunIsland`) doesn't have it, else null: a
 * setup copied from a run on world version 1 or 2 that met at the running track, or at Full's track bridge, which version
 * 3 took away (Task TR). That run can't be made again unchanged.
 */
export function goalPlaceGone(run: Pick<RunConfig, 'world' | 'agents' | 'goal'>): string | null {
  const g = run.goal;
  if (!g || g.id !== 'together' || g.place === null) return null;
  return placeNames(newRunIsland(run)).includes(g.place) ? null : g.place;
}

/**
 * A goal as the setup first gives it: its start number (above what they start with), a place they don't start at, or no
 * words yet. Its place is one the new run's island has (`newRunIsland`).
 */
export function newGoal(id: GoalId, run: Pick<RunConfig, 'world' | 'agents' | 'resetEveryHours'>): RunGoal {
  const d = goalDef(id);
  const island = newRunIsland(run);
  const taken = placesAtStart(island, run.agents.length, resetsOn(run));
  const n = d.range ? (id === 'coins' ? Math.max(d.range.start, startCoins(run) + 1) : d.range.start) : null;
  const place = id === 'together' ? placeNames(island).find((p) => !taken.includes(p)) ?? null : null;
  return { id, n, place, text: id === 'custom' ? '' : null };
}

/** The key a run's goal is compared by (Ruling JQ): the one its summary keeps (review M9), or its own for one saved before. */
export const keyOf = (g: RunGoal & { key?: string }): string => g.key ?? goalKey(g);

/**
 * "The same goal" (Ruling JQ): the same kind with the same settings: its number, the place for "Everyone together", the
 * words for "Your own goal" (as every agent read them), and nothing a goal has no use for. Runs are compared on Models only
 * with runs whose goal has the same key.
 */
export function goalKey(g: RunGoal): string {
  const d = goalDef(g.id);
  return JSON.stringify([g.id, d.range ? g.n : null, g.id === 'together' ? g.place : null, g.id === 'custom' ? ownWords(g.text) : null]);
}

/** A goal named with its settings, for the Models filter: "Build a tower at least 3 m tall", "Your own goal: Be kind". */
export function goalTitle(g: RunGoal): string {
  if (g.id === 'together') return `Everyone together at the ${g.place ?? ''}`;
  if (g.id === 'custom') return `Your own goal: ${ownWords(g.text)}`;
  return goalDef(g.id).label.replace('N', String(g.n ?? ''));
}

/** Plain-words problems with the run's goal, or [] (validateRunConfig adds them). */
export function goalProblems(run: RunConfig): string[] {
  const g = run.goal ?? null;
  if (g === null) return [];
  if (!isGoalId(g.id)) return ['Choose a goal from the list.'];
  const d = goalDef(g.id);
  const blocked = goalBlocked(run, g.id);
  if (blocked !== null) return [`This goal can't be reached in this run. ${blocked}`];
  if (d.range && !(Number.isInteger(g.n) && g.n! >= d.range.min && g.n! <= d.range.max)) {
    return [`Choose a number from ${d.range.min} to ${d.range.max} for the goal.`];
  }
  // Ruling JS: a try must not be free. A goal that would already hold as a life starts is refused, with why.
  const coins = startCoins(run);
  if (g.id === 'coins' && g.n! <= coins) return [`They start each life with ${coins} coins between them, so choose more than ${coins}.`];
  if (g.id === 'together' && (g.place === null || !runPlaceNames(run).includes(g.place))) return ['Choose a place on this island for the goal.'];
  if (g.id === 'together' && placesAtStart(islandOf(run), run.agents.length, resetsOn(run)).includes(g.place!)) {
    return [`They all start a life at the ${g.place} already, so choose another place.`];
  }
  if (g.id === 'custom') {
    // As every agent reads it (agents-shared M1): "..." alone would tell them an empty goal.
    if (ownWords(g.text) === '') return ['Write your own goal, or choose another.'];
    if ([...(g.text ?? '')].length > CUSTOM_GOAL_MAX) return [`Keep your own goal to ${CUSTOM_GOAL_MAX} characters or fewer.`];
  }
  return [];
}

/**
 * A goal as saved (Ruling IN): none for a run saved before goals, or one that isn't a goal; a number only where it is a
 * number, a place only where it is text, and the owner's words cleaned like owner text, at most 200 characters.
 */
export function normalizeGoal(saved: unknown): RunGoal | null {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
  const s = saved as Partial<Record<keyof RunGoal, unknown>>;
  if (!isGoalId(s.id)) return null;
  return {
    id: s.id, n: typeof s.n === 'number' && Number.isFinite(s.n) ? s.n : null, place: typeof s.place === 'string' ? s.place : null,
    text: typeof s.text === 'string' ? cleanText(s.text, CUSTOM_GOAL_MAX) : null,
  };
}
