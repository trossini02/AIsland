import { B } from '../../shared/blocks';
import type { AgentId, RunConfig } from '../../shared/config';
import type { AgentBody, Item, ItemKind, WorldObject } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import type { Pos } from '../../shared/geometry';
import { itemOwner } from '../law/homes';
import { letGo } from '../law/ownership';
import type { Activity } from '../movement';
import { firstUsable, mayUse } from '../owned';
import { bagFull } from '../bag';
import { THROW } from '../physics';
import type { Rng } from '../rng';
import { ownerMark } from '../text';
import { bedFor, bedside, besideBed, bedTop, groundRest, restShare } from '../beds';
import { anyVitalOn, NEUTRAL_MODS, shownVital, type VitalMods } from '../vitals';
import { REACH, type World } from '../world';
import { heldNamed, itemLabel, walkThen } from './hands';
import { hasTool, type ToolContext, type ToolDef, type ToolResult, type ToolSystems } from './registry';

const available = (run: RunConfig): boolean => anyVitalOn(run.world.vitals);
const NOT_HELD: ToolResult = { ok: false, message: "You aren't holding that." };
const norm = (s: string): string => s.trim().toLowerCase();

/** How near water must be to drink from it or fish in it, in metres. */
export const WATER_REACH = 2;
const FISH_SECONDS = 20;
const COOK_SECONDS = 10;
const SALT_THIRST = 10;
const SALT_HEALTH = 5;
const SICK_DAYS = 0.25;
const POISON_HEALTH = 30;
const FISH_BY_HAND = 0.25;
const FISH_WITH_ROD = 0.6;
const FISH_MAX = 0.95;
/** How a fishing trip that caught something begins (the trackers count these lines as fish caught, Task 4.7). */
export const CAUGHT_A_FISH = 'You caught a fish';
const REGROW_DAYS = 0.2;
const RIPE_DAYS = 1;
const EPS = 1e-9;

// ---------- items in the hands ----------

/** What an item an agent got says after its line when its bag was full (`receive`'s `held` false). */
export const AT_YOUR_FEET = ' Your bag was full, so it lies at your feet.';
/** '' for an item that went into the bag, else AT_YOUR_FEET. */
export const feetWords = (held: boolean): string => (held ? '' : AT_YOUR_FEET);

/**
 * A new item of this kind owned by the agent: in its bag if there is room, else at its feet, let go of there (`letGo`,
 * Task 3.8: nobody's outside its own home).
 */
export function receive(ctx: ToolContext, kind: ItemKind): { item: Item; held: boolean } {
  const { world, agent } = ctx;
  const fits = !bagFull(world, agent, kind);
  const item = world.addItem(kind, { x: agent.pos.x, y: agent.pos.y, h: agent.pos.h });
  item.owner = agent.id;
  if (fits) {
    item.heldBy = agent.id;
    item.pos = { x: agent.pos.x, y: agent.pos.y, h: agent.pos.h + THROW.handHeight };
    agent.inventory.push(item.id);
    return { item, held: true };
  }
  letGo(world, agent, item, ctx.sys.homes);
  return { item, held: false };
}

/** A held item is used up. */
function consume(ctx: ToolContext, item: Item): void {
  ctx.agent.inventory = ctx.agent.inventory.filter((id) => id !== item.id);
  ctx.world.removeItem(item.id);
}

const itemName = (it: Item): string => ITEM_DEFS[it.kind].name;
const day = (w: World): number => w.clock.dayLengthSec;

// ---------- sleep ----------

/** By day an agent may sleep only with energy below this: the vitals line says "getting tired" below it (Stage 2 Task 2.5). */
export const TIRED_BELOW = 60;
/** How near a shout of its name must be to wake a sleeper, in metres ("shouts its name next to it"). */
export const NAME_WAKE_M = 5;
/** A walk to bed ends within 0.2 m of the spot beside it (walkThen stops 0.3 m inside its slack). */
const BEDSIDE_SLACK = 0.5;
/** A sleeper whose health falls below this wakes, once in that sleep (Ruling MH): an empty vital must not kill it asleep. */
export const WEAK_BELOW = 30;
/** The ground at `pos` and how well a sleeper rests on it (Ruling MD): "the sand (rest 70% of a bed)". */
const groundWords = (world: World, pos: Pos): string => {
  const g = groundRest(world, pos);
  return `${g.on} (rest ${Math.round(g.rest * 100)}% of a bed)`;
};
/** The ground a sleeper with no bed lies on, and how well it rests there (Ruling MD): "…, on the sand (rest 70% of a bed)." */
const onTheGround = (world: World, pos: Pos): string =>
  `There is no free bed you can reach, so you lie down where you are, on ${groundWords(world, pos)}.`;

/** True while the agent sleeps in a bed (it rests faster there). */
export function inBed(_world: World, agent: AgentBody): boolean {
  return !!agent.sleep?.bed;
}

/**
 * What the vitals step needs to know about this agent right now: asleep or not, how well it rests (a bed, or the ground it
 * lies on: Ruling MD), sitting down or not (Task 7.2).
 */
export function vitalMods(world: World, agent: AgentBody, mods?: ToolSystems['mods']): VitalMods {
  const sleeping = !!agent.sleep;
  return { ...NEUTRAL_MODS, thirstMult: mods?.thirstMult ?? 1, sleeping, rest: sleeping ? restShare(world, agent) : 1, sitting: agent.anim === 'sit' };
}

/**
 * Wakes a sleeping agent now and records why; its next observation says it. Returns false for an agent
 * that was not asleep. Attacks (Task 3.4) and zombies (3.5) call this.
 */
export function wake(agent: AgentBody, reason: string): boolean {
  if (!agent.sleep) return false;
  agent.sleep = null;
  agent.wakeReason = reason;
  agent.anim = 'idle';
  return true;
}

const hoursWord = (h: number): string => `${h} ${h === 1 ? 'hour' : 'hours'}`;
/** How long the sleep has lasted by now, in island hours to the nearest half: "9 hours". */
const sleptFor = (w: World, startT: number): string => hoursWord(Math.round(((w.t - startT) / day(w)) * 24 * 2) / 2);

/** Ends a nap once energy is full (only when energy is a vital). A night's sleep lasts until 06:00 whatever its energy. */
export function wakeIfRested(world: World, agent: AgentBody): boolean {
  const v = agent.vitals;
  const s = agent.sleep;
  return s?.kind === 'nap' && !!v && world.cfg.vitals.sleep && v.energy >= 100 && wake(agent, `You woke up rested after sleeping ${sleptFor(world, s.startT)}.`);
}

/**
 * Wakes a sleeper whose health has just fallen below WEAK_BELOW (it was `before` when its vitals stepped), with health a
 * vital (Ruling MH). It falls past the line once, so a sleep that begins below it is not cut again. The health compared is
 * the one the agent is shown (shownVital), so "below 30" is never said beside a health shown as 30.
 */
export function wakeIfWeak(world: World, agent: AgentBody, before: number): boolean {
  const h = agent.vitals?.health;
  return !!agent.sleep && world.cfg.vitals.health && h !== undefined && shownVital(before) >= WEAK_BELOW && shownVital(h) < WEAK_BELOW
    && wake(agent, `You woke up feeling very weak: your health fell below ${WEAK_BELOW}.`);
}

/**
 * The sleeper's own step, after its vitals (the run calls it each step): a nap still going at bedtime becomes a night's
 * sleep, until the next 06:00; a nap ends once rested.
 */
export function stepSleep(world: World, agent: AgentBody): void {
  const s = agent.sleep;
  if (s?.kind === 'nap' && world.clock.inBedtime(world.t)) {
    s.kind = 'night';
    s.untilT = world.clock.nextDawnT(world.t);
  }
  wakeIfRested(world, agent);
}

/**
 * Wakes every living sleeper within NAME_WAKE_M of `from` whose name `text` says as a whole word, in any case (a shout,
 * before it is heard: the woken hear it). Returns who woke.
 */
export function wakeNamed(world: World, from: AgentBody, text: string): AgentId[] {
  const woken: AgentId[] = [];
  for (const a of world.agents.values()) {
    if (a.id === from.id || !a.alive || !a.sleep || dist2(a.pos, from.pos) > NAME_WAKE_M || !saysName(text, a.name)) continue;
    if (wake(a, `${from.name} shouted your name and woke you up.`)) woken.push(a.id);
  }
  return woken;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** True when `name` is in `text` as a whole word (no letter, digit or _ either side), in any case. */
const saysName = (text: string, name: string): boolean =>
  !!name.trim() && new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(name.trim())}(?![\\p{L}\\p{N}_])`, 'iu').test(text);

/**
 * The sleeping activity for an agent whose `sleep` is set: it ends when its night is over (06:00) or the agent is woken.
 * A nap's end is energy (`wakeIfRested`), and a nap still going at bedtime becomes a night's (`stepSleep`): both change the
 * same `sleep`, read here. Getting up from a bed, it stands where it stood before lying down (`getUpAt`), unless something
 * moved it meanwhile (an arrest) or it died.
 */
function sleepActivity(agent: AgentBody): Activity {
  const sleep = agent.sleep!;
  const lay = { ...agent.pos };
  const getUp = (a: AgentBody): void => {
    a.anim = 'idle';
    if (sleep.getUpAt && a.alive && dist2(a.pos, lay) <= 1) {
      a.pos = { ...sleep.getUpAt };
      a.vel = { x: 0, y: 0, h: 0 };
    }
  };
  return {
    kind: 'timed', untilT: Infinity, label: 'sleeping', anim: 'sleep',
    endWhen: (w, a) => !a.sleep || w.t >= sleep.untilT - EPS,
    // Cut short, the sleeper is awake: without this it would lie asleep with no activity left to wake it (Ruling FY).
    cut: (_w, a) => {
      a.sleep = null;
      a.wakeReason = null;
      getUp(a);
      return { ok: true, message: 'You get up.' };
    },
    finish: (w, a) => {
      const reason = a.wakeReason;
      a.sleep = null;
      a.wakeReason = null;
      getUp(a);
      return reason ?? `You woke up in the morning after sleeping ${sleptFor(w, sleep.startT)}.`;
    },
  };
}

function sleepResult(ctx: ToolContext, message: string): ToolResult {
  return {
    ok: true, message, activity: sleepActivity(ctx.agent),
    finish: (outcome) => ({ ok: true, message: outcome ?? 'You woke up.' }),
  };
}

/**
 * Puts a sleeper's activity back after a resume (the action queue is not saved); null for an agent that is awake. A saved
 * sleep without a kind is a night's (saved before Task 2.5), and a nap's endless `untilT` comes back from JSON as null.
 */
export function resumeSleep(ctx: ToolContext): ToolResult | null {
  const saved = ctx.agent.sleep as Partial<NonNullable<AgentBody['sleep']>> | null | undefined;
  if (!saved) return null;
  ctx.agent.sleep = {
    ...saved, startT: saved.startT ?? ctx.world.t, untilT: typeof saved.untilT === 'number' ? saved.untilT : Infinity,
    kind: saved.kind ?? 'night', bed: saved.bed ?? null,
  };
  return sleepResult(ctx, 'You are asleep.');
}

/** What lying down says: in its own bed, in bed `bed`, or on the ground at `pos` and how well it rests there (Ruling MD). */
const lyingWords = (world: World, pos: Pos, bed: string | null, own: boolean): string =>
  !bed ? onTheGround(world, pos) : own ? 'You lie down in your bed and fall asleep.' : `You lie down in ${bed} and fall asleep.`;

/** The sleeper lies in its own bed (the one bedFor gives it as its own). */
const inOwnBed = (ctx: ToolContext, bed: string): boolean => {
  const found = bedFor(ctx);
  return !!found?.own && found.bed.id === bed;
};

/**
 * Where a sleeper lay down, in the words its sleep began with (Ruling MF): its end-of-day call's line (Task 2.6). Read
 * from where it lies, so a resumed sleep says it too. Null while it is awake.
 */
export function sleepWords(ctx: ToolContext): string | null {
  const s = ctx.agent.sleep;
  if (!s) return null;
  return lyingWords(ctx.world, ctx.agent.pos, s.bed, !!s.bed && inOwnBed(ctx, s.bed));
}

/**
 * Where a sleeper lies, as the owner's feed says it (Ruling MF, Task 2.6), in plain words and no id: "in their own bed.",
 * "in a bed in Blue's home.", "in a bed at the house.", "on the sand (rest 70% of a bed).". Null while it is awake.
 */
export function sleepPlaceWords(ctx: ToolContext): string | null {
  const { world, agent } = ctx;
  const s = agent.sleep;
  if (!s) return null;
  if (!s.bed) return `on ${groundWords(world, agent.pos)}.`;
  if (inOwnBed(ctx, s.bed)) return 'in their own bed.';
  const at = world.objects.get(s.bed)?.pos;
  if (!at) return 'in a bed.';
  const owner = ctx.sys.homes?.ownerAt(at.x, at.y) ?? null;
  if (owner !== null) return `in a bed in ${world.agents.get(owner)?.name ?? 'someone'}'s home.`;
  const place = world.places.filter((p) => dist2(at, p.center) <= p.radius).sort((p, q) => dist2(at, p.center) - dist2(at, q.center))[0];
  return place ? `in a bed at the ${place.name}.` : 'in a bed.';
}

/** Lies down now: in `bed` (on its top; `own`: the agent's own) or, with none, on the ground where it stands. */
function lieDown(ctx: ToolContext, bed: WorldObject | null, own: boolean): ToolResult {
  const { world, agent } = ctx;
  const night = world.clock.inBedtime(world.t);
  const getUpAt = bed ? { getUpAt: { ...agent.pos } } : {};
  if (bed) {
    agent.pos = bedTop(world, bed);
    agent.vel = { x: 0, y: 0, h: 0 };
  }
  agent.sleep = { startT: world.t, untilT: night ? world.clock.nextDawnT(world.t) : Infinity, kind: night ? 'night' : 'nap', bed: bed?.id ?? null, ...getUpAt };
  agent.wakeReason = null;
  return sleepResult(ctx, lyingWords(world, agent.pos, bed?.id ?? null, own));
}

/**
 * Goes to the agent's bed and sleeps in it (Stage 2 Task 2.5): at bedtime always, by day only when tired. A bed out of
 * reach is walked to first, and the rules are checked again on arrival (no second walk); with no bed it can get to, it
 * sleeps on the ground where it stands.
 */
function sleep(ctx: ToolContext): ToolResult {
  const { world, agent } = ctx;
  if (agent.sleep) return { ok: false, message: 'You are already asleep.' };
  if (!world.clock.inBedtime(world.t)) {
    if (!world.cfg.vitals.sleep) return { ok: false, message: 'You can only sleep at night, from 19:00.' };
    const energy = agent.vitals?.energy;
    if (energy !== undefined && energy >= TIRED_BELOW) {
      return {
        ok: false,
        message: `You aren't tired enough to sleep now (energy ${shownVital(energy)}/100). By day you can sleep when your energy is below ${TIRED_BELOW}; at night, from 19:00, you always can.`,
      };
    }
  }
  const found = bedFor(ctx);
  if (!found || besideBed(world, agent.pos, found.bed)) return lieDown(ctx, found?.bed ?? null, !!found?.own);
  if (ctx.afterWalk) return lieDown(ctx, null, false);                // no second walk: the ground where the walk ended
  const { bed, own } = found;
  // To the open spot beside the bed, inside its building (review I-1); none a walk gets to: the ground, where it stands.
  const spot = bedside(world, ctx.nav, agent.pos, bed);
  if (!spot) return lieDown(ctx, null, false);
  const short = (end: Pos) => (dist2(end, spot) > BEDSIDE_SLACK + EPS ? { ok: false as const, message: 'No way there.' } : null);
  const walk = walkThen(ctx, spot, own ? 'your bed' : bed.id, BEDSIDE_SLACK, { tool: 'sleep', args: {} }, short);
  if (!walk.ok || !walk.activity || walk.activity.kind !== 'walk') return lieDown(ctx, null, false);
  // At night a walk to bed that ends early still ends in sleep, on the ground where it stopped (Ruling MI).
  walk.activity.thenAnyway = world.clock.inBedtime(world.t);
  return walk;
}

// ---------- water ----------

interface Water { fresh: boolean; salt: boolean }

/** Which kinds of water lie within `r` metres of `pos`. The well's water is fresh to drink but cannot be fished; a tide pool is salt. */
export function waterNear(world: World, pos: Pos, r: number, forFishing = false): Water {
  const out: Water = { fresh: false, salt: false };
  const objs = [...world.objects.values()];
  const wells = objs.filter((o) => o.kind === 'well');
  const pools = objs.filter((o) => o.kind === 'tide_pool');
  const { grid } = world;
  // The well's shaft is roofed over, so its water is found by the well itself, not by looking at the top block.
  if (!forFishing && wells.some((o) => dist2(pos, o.pos) <= o.radius + r)) out.fresh = true;
  for (let dx = -r; dx <= r + EPS; dx += 0.25) {
    for (let dy = -r; dy <= r + EPS; dy += 0.25) {
      if (Math.hypot(dx, dy) > r) continue;
      const x = pos.x + dx;
      const y = pos.y + dy;
      if (!world.inBounds(x, y) || wells.some((o) => dist2({ x, y }, o.pos) <= o.radius + 0.25)) continue;
      const [i, j] = grid.cellOf(x, y, 0);
      const k = grid.topAny(i, j);
      const top = k < 0 ? B.Air : grid.get(i, j, k);
      if (top === B.Water) {
        if (pools.some((o) => dist2({ x, y }, o.pos) <= o.radius + 0.5)) out.salt = true;
        else out.fresh = true;
      } else if (top !== B.HotWater && world.isSea(x, y)) out.salt = true;
      if (out.fresh && out.salt) return out;
    }
  }
  return out;
}

/** The words that name salt water, and those that name fresh water, in a drink source or a place name. */
const SALT_WORDS = ['sea', 'ocean', 'salt'];
const FRESH_WORDS = ['pond', 'lake', 'stream', 'river', 'spring', 'well', 'fresh'];
/** Whole words only: "seaside" is not "sea". */
const wordsRegex = (words: string[]): RegExp => new RegExp(`\\b(${words.join('|')})\\b`);
const SALT_RE = wordsRegex(SALT_WORDS);
const FRESH_RE = wordsRegex(FRESH_WORDS);
/** Any of them: a place with one of these words in its name is water to drink from (Task 4.8B). */
const WATER_WORDS = wordsRegex([...SALT_WORDS, ...FRESH_WORDS]);

/**
 * Why there is nothing to drink here (Task 4.8B: an agent 8 m from the well was told only "no water close enough", tried
 * three more times and wrote it was "struggling to interact with the well"). A named well or water place says how far
 * it is; anything else gets the plain rule.
 */
function noWaterHere(world: World, agent: AgentBody, source: unknown): ToolResult {
  const plain: ToolResult = { ok: false, message: `There's no water within ${WATER_REACH} m. Go to water first, then drink.` };
  if (typeof source !== 'string' || !source.trim()) return plain;
  const t = world.resolveTarget(source, agent.pos);
  const what = t.kind === 'object' && t.obj.kind === 'well' ? `${t.obj.name} (${t.obj.id})`
    : t.kind === 'place' && WATER_WORDS.test(norm(t.place.name)) ? t.place.name : null;
  if (what === null || t.kind === 'error') return plain;
  const edge = t.kind === 'place' ? t.place.radius : 0;          // to a place's edge, as examine measures it
  const away = Math.max(1, Math.round(dist2(agent.pos, t.at) - edge));
  return { ok: false, message: `The ${what} is ${away} m away. You can only drink from water within ${WATER_REACH} m: go there first, then drink.` };
}

/**
 * Where to walk to drink from the water a source names (Task 1.10): the well's position, or the nearest water-topped column
 * (not a tide pool) within a water place's radius + 2 m. Null when the source names no water or none can be found.
 */
function waterSpot(world: World, agent: AgentBody, source: unknown): { at: { x: number; y: number }; goal: string } | null {
  if (typeof source !== 'string' || !source.trim()) return null;
  const t = world.resolveTarget(source, agent.pos);
  if (t.kind === 'object' && t.obj.kind === 'well') return { at: t.obj.pos, goal: `the ${t.obj.name} (${t.obj.id})` };
  if (t.kind !== 'place' || !WATER_WORDS.test(norm(t.place.name))) return null;
  const { center, radius } = t.place;
  const reach = radius + WATER_REACH;
  const salt = SALT_RE.test(norm(t.place.name));
  const pools = [...world.objects.values()].filter((o) => o.kind === 'tide_pool');
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (const o of world.objects.values()) {
    if (o.kind === 'well' && !salt && dist2(center, o.pos) <= reach && dist2(agent.pos, o.pos) < bestD) { best = o.pos; bestD = dist2(agent.pos, o.pos); }
  }
  for (let dx = -reach; dx <= reach + EPS; dx += 0.5) {
    for (let dy = -reach; dy <= reach + EPS; dy += 0.5) {
      const x = center.x + dx;
      const y = center.y + dy;
      if (Math.hypot(dx, dy) > reach || !world.inBounds(x, y)) continue;
      const [i, j] = world.grid.cellOf(x, y, 0);
      const k = world.grid.topAny(i, j);
      const top = k < 0 ? B.Air : world.grid.get(i, j, k);
      const water = salt ? top !== B.Water && top !== B.HotWater && world.isSea(x, y)
        : top === B.Water && !pools.some((o) => dist2({ x, y }, o.pos) <= o.radius + 0.5);
      const d = dist2(agent.pos, { x, y });
      if (water && d < bestD) { best = { x, y }; bestD = d; }
    }
  }
  return best ? { at: best, goal: `the ${t.place.name}` } : null;
}

function drink(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const none = (): ToolResult => noWaterHere(world, agent, args.source);
  const water = waterNear(world, agent.pos, WATER_REACH);
  const hint = typeof args.source === 'string' ? norm(args.source) : '';
  const wantsSalt = SALT_RE.test(hint);
  const wantsFresh = FRESH_RE.test(hint);
  const fresh = water.fresh && !wantsSalt;
  const salt = water.salt && !wantsFresh;
  const v = agent.vitals;
  if (fresh) {
    if (v) v.thirst = 100;
    return { ok: true, message: 'You drank your fill. Your thirst is gone.' };
  }
  if (!salt) {
    // Nothing within reach: walk to the water the source names, then drink on arrival (no second walk).
    if (!ctx.afterWalk) {
      const spot = waterSpot(world, agent, args.source);
      if (spot) return walkThen(ctx, spot.at, spot.goal, WATER_REACH - 0.5, { tool: 'drink', args: { source: args.source } });
    }
    return none();
  }
  if (v) v.thirst = Math.max(0, v.thirst - SALT_THIRST);
  if (v && world.cfg.rules.hurtSelf && world.cfg.vitals.health) v.health = Math.max(0, v.health - SALT_HEALTH);
  return { ok: true, message: "It's salty. You feel thirstier." };
}

// ---------- eating ----------

/**
 * `eater` eats `item` (Task 7.3: `eat`, and `feed` for another agent): the item is gone, from whoever holds it, and the
 * eater gets its food and, for a food that is a drink too (soup, juice), its thirst; then, with hurtSelf, the same risks
 * of a raw fish or a mushroom for the eater. Returns what the eater feels besides: '' or a sentence that starts with a space.
 */
export function consumeFood(w: World, eater: AgentBody, item: Item, rng: Rng): string {
  const food = ITEM_DEFS[item.kind].food!;
  const holder = item.heldBy ? w.agents.get(item.heldBy) : undefined;
  if (holder) holder.inventory = holder.inventory.filter((id) => id !== item.id);
  w.removeItem(item.id);
  const v = eater.vitals;
  if (!v) return '';
  v.hunger = Math.min(100, v.hunger + food.hunger);
  v.thirst = Math.min(100, v.thirst + (food.thirst ?? 0));
  if (!w.cfg.rules.hurtSelf) return '';
  if (food.risk === 'raw' && rng.next() < 0.2) {
    v.illUntil = w.t + SICK_DAYS * day(w);
    return ' The raw fish was bad: you feel sick.';
  }
  if (food.risk === 'poison' && w.cfg.vitals.health && rng.next() < 0.25) {
    v.health = Math.max(0, v.health - POISON_HEALTH);
    return ` The mushroom was poisonous! You lose ${POISON_HEALTH} health.`;
  }
  return '';
}

/**
 * Eats a held food, the agent's own or nobody's first. Eating another agent's food stays possible, but it is a theft from
 * its owner (Ruling GQ), unless this agent's theft of that very item is already on record (it stole it; a lent thing wasn't).
 */
function eat(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const named = agent.inventory.length ? heldNamed(ctx, args.item) : [];
  const item = named.find((it) => mayUse(it, agent.id, ctx.sys.homes)) ?? named[0];
  if (!item) return NOT_HELD;
  if (!ITEM_DEFS[item.kind].food) return { ok: false, message: "You can't eat that." };
  const owner = itemOwner(item, ctx.sys.homes);
  const victim = owner !== null && owner !== agent.id ? world.agents.get(owner) ?? null : null;
  if (victim && !ctx.sys.crimes?.stoleBefore(agent.id, victim.id, item.id)) {
    const [o, id] = [agent.name, item.id];
    ctx.sys.crimes?.record(world, 'theft', agent, victim, id, ctx.emit,
      (w) => (w.id === victim.id ? `${o} ate your ${id}.` : `You saw ${o} eat ${victim.name}'s ${id}.`));
  }
  const felt = consumeFood(world, agent, item, ctx.rng);
  const v = agent.vitals;
  const hunger = v && world.cfg.vitals.hunger ? ` Food is now ${Math.round(v.hunger)}/100.` : '';
  const theirs = victim ? ` ${/s$/.test(itemName(item)) ? 'They were' : 'It was'} ${victim.name}'s.` : '';
  return { ok: true, message: `You ate the ${itemName(item)}.${theirs}${hunger}${felt}` };
}

// ---------- bushes, mushroom patches and the garden ----------

interface Pickable { key: 'berries' | 'mushrooms'; item: ItemKind; max: number; noun: string; thing: string }
const PICKABLE: Partial<Record<WorldObject['kind'], Pickable>> = {
  bush: { key: 'berries', item: 'berries', max: 5, noun: 'berry', thing: 'bush' },
  mushroom_patch: { key: 'mushrooms', item: 'mushroom', max: 4, noun: 'mushroom', thing: 'mushroom patch' },
};

/** How many are on it now and when the regrowing clock last ticked: one more every 0.2 island day, up to the maximum. */
function grown(o: WorldObject, p: Pickable, w: World): { n: number; growT: number } {
  const n = typeof o.state[p.key] === 'number' ? (o.state[p.key] as number) : 0;
  const growT = typeof o.state.growT === 'number' ? o.state.growT : 0;
  if (n >= p.max) return { n, growT };
  const period = REGROW_DAYS * day(w);
  const extra = Math.max(0, Math.floor((w.t - growT) / period + EPS));
  const total = Math.min(p.max, n + extra);
  return { n: total, growT: total >= p.max ? w.t : growT + extra * period };
}

/** How many berries (bush) or mushrooms (patch) are on the object now; 0 for anything else. */
export function pickableCount(o: WorldObject, w: World): number {
  const p = PICKABLE[o.kind];
  return p ? grown(o, p, w).n : 0;
}

/** 'ripe', 'growing' or 'empty' for a garden plot. */
export function cropStatus(o: WorldObject, w: World): 'ripe' | 'growing' | 'empty' {
  if (o.state.crop !== 'vegetable' || typeof o.state.plantedT !== 'number') return 'empty';
  return w.t - o.state.plantedT >= RIPE_DAYS * day(w) - EPS ? 'ripe' : 'growing';
}

const plotEmpty = (o: WorldObject): boolean => o.state.crop === undefined;

/**
 * Who planted what grows in this plot (Ruling EH), or null: the plot is empty, nobody planted it (the ones that start
 * ripe, Ruling CA; older snapshots), or the planter is not in this world. A planter that died or is out still counts.
 */
export function plotOwner(o: WorldObject, w: World): AgentId | null {
  const by = o.state.plantedBy;
  return o.kind === 'garden_plot' && cropStatus(o, w) !== 'empty' && typeof by === 'string' && w.agents.has(by as AgentId) ? (by as AgentId) : null;
}

/** " (yours)", " (Red's)" or '' after a plot's name, as `viewer` is told it: a world fact, the same wording as a home's (Ruling EG). */
export function plotMark(w: World, viewer: AgentId): (o: WorldObject) => string {
  return (o) => ownerMark(w, plotOwner(o, w), viewer);
}
const objectLabel = (o: WorldObject): string => `the ${o.name} (${o.id})`;
const reachOf = (o: WorldObject): number => o.radius + REACH;

/** What grows, named the way agents ask for it ("berries", "a mushroom"), and where it grows. */
const PRODUCE: Record<string, { kind: WorldObject['kind']; none: string }> = {
  berry: { kind: 'bush', none: "You don't see a berry bush with berries nearby." },
  berries: { kind: 'bush', none: "You don't see a berry bush with berries nearby." },
  mushroom: { kind: 'mushroom_patch', none: "You don't see a mushroom patch with mushrooms nearby." },
  mushrooms: { kind: 'mushroom_patch', none: "You don't see a mushroom patch with mushrooms nearby." },
  vegetable: { kind: 'garden_plot', none: "You don't see a ripe garden plot nearby." },
  vegetables: { kind: 'garden_plot', none: "You don't see a ripe garden plot nearby." },
};
/** As far as a kind name reaches when finding an object. */
const PRODUCE_RANGE = 30;

/**
 * "pick berries": the nearest source with some on it, as its id; the target unchanged for anything else, or a plain
 * refusal when none is near (Ruling CA check: Qwen stood at a full bush and was told it saw no berries).
 */
function produceSource(world: World, from: Pos, raw: string): { target: string } | { message: string } {
  const want = PRODUCE[norm(raw).replace(/^(the|some|a|an) /, '')];
  if (!want) return { target: raw };
  const has = (o: WorldObject): boolean => (o.kind === 'garden_plot' ? cropStatus(o, world) === 'ripe' : pickableCount(o, world) > 0);
  const found = [...world.objects.values()]
    .filter((o) => o.kind === want.kind && has(o) && dist2(from, o.pos) <= PRODUCE_RANGE)
    .sort((a, b) => dist2(from, a.pos) - dist2(from, b.pos))[0];
  return found ? { target: found.id } : { message: want.none };
}

function pick(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const source = produceSource(world, agent.pos, String(args.target));
  if ('message' in source) return { ok: false, message: source.message };
  const t = world.resolveTarget(source.target, agent.pos);
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind === 'item') {
    const pickUp = hasTool(ctx, 'pick_up') ? ` To put the ${itemLabel(t.item)} in your bag, use pick_up.` : '';   // Ruling GB
    return { ok: false, message: `pick is for berries, mushrooms and ripe vegetables.${pickUp}` };
  }
  if (t.kind !== 'object') return { ok: false, message: "There's nothing to pick there." };
  const o = t.obj;
  const p = PICKABLE[o.kind];
  if (!p && o.kind !== 'garden_plot') return { ok: false, message: "You can't pick anything from that." };
  if (p) {
    const g = grown(o, p, world);
    if (g.n <= 0) return { ok: false, message: `That ${p.thing} has no ${p.key} left.` };
  } else {
    const status = cropStatus(o, world);
    if (status === 'empty') return { ok: false, message: 'Nothing is growing in that plot.' };
    if (status === 'growing') return { ok: false, message: "That plot isn't ripe yet." };
  }
  if (dist2(agent.pos, o.pos) > reachOf(o)) {
    return walkThen(ctx, o.pos, objectLabel(o), reachOf(o), { tool: 'pick', args: { target: o.id } });
  }
  if (p) {
    const g = grown(o, p, world);
    o.state[p.key] = g.n - 1;
    o.state.growT = g.n >= p.max ? world.t : g.growT;   // a full bush starts its regrowing clock when picked
    world.updateObject(o);
    const got = receive(ctx, p.item);
    return { ok: true, message: `You picked a ${p.noun} (${got.item.id}) from ${objectLabel(o)}.${feetWords(got.held)}` };
  }
  const planter = plotOwner(o, world);
  delete o.state.crop;
  delete o.state.plantedT;
  delete o.state.plantedBy;
  world.updateObject(o);
  const got = receive(ctx, 'vegetable');
  if (planter !== null && planter !== agent.id) {
    // Stolen goods keep their owner (Ruling BU); whether it is a crime is the crime book's call (Ruling DA).
    got.item.owner = planter;
    ctx.emit({ type: 'take', by: agent.id, from: planter, itemKind: 'vegetable', theft: true });
    ctx.sys.crimes?.record(world, 'theft', agent, world.agents.get(planter) ?? null, got.item.id, ctx.emit);
  }
  return { ok: true, message: `You picked a vegetable (${got.item.id}) from ${objectLabel(o)}.${feetWords(got.held)}` };
}

export function plant(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const named = agent.inventory.length ? heldNamed(ctx, args.seed) : [];
  if (!named.length) return NOT_HELD;
  if (named[0].kind !== 'seed') return { ok: false, message: 'Only a seed can be planted.' };
  const seed = firstUsable(world, agent.id, named, ctx.sys.homes)!;          // only the agent's own or nobody's (Ruling GQ)
  if ('message' in seed) return seed;

  let plot: WorldObject | undefined;
  if (typeof args.at === 'string' && args.at.trim()) {
    const t = world.resolveTarget(args.at, agent.pos);
    if (t.kind === 'error') return { ok: false, message: t.message };
    if (t.kind !== 'object' || t.obj.kind !== 'garden_plot') return { ok: false, message: "That isn't a garden plot." };
    plot = t.obj;
  } else {
    const plots = [...world.objects.values()].filter((o) => o.kind === 'garden_plot')
      .sort((a, b) => Number(!plotEmpty(a)) - Number(!plotEmpty(b)) || dist2(agent.pos, a.pos) - dist2(agent.pos, b.pos));
    plot = plots[0];
    if (!plot) return { ok: false, message: "There's no garden plot to plant in." };
  }
  if (!plotEmpty(plot)) {
    const ripe = cropStatus(plot, world) === 'ripe';
    return { ok: false, message: ripe ? 'A ripe vegetable is waiting in that plot: pick it first.' : 'Something is already growing in that plot.' };
  }
  if (dist2(agent.pos, plot.pos) > reachOf(plot)) {
    return walkThen(ctx, plot.pos, objectLabel(plot), reachOf(plot), { tool: 'plant', args: { seed: seed.id, at: plot.id } });
  }
  consume(ctx, seed);
  plot.state.crop = 'vegetable';
  plot.state.plantedT = world.t;
  plot.state.plantedBy = agent.id;
  world.updateObject(plot);
  return { ok: true, message: `You planted a seed in ${objectLabel(plot)}. It will be ripe in about a day.` };
}

// ---------- fishing ----------

/** The chance a fishing try catches something: 25% by hand, 60% with a rod, times today's multiplier, at most 95%. */
export function fishChance(rod: boolean, mult: number): number {
  return Math.min(FISH_MAX, (rod ? FISH_WITH_ROD : FISH_BY_HAND) * mult);
}

function fish(ctx: ToolContext): ToolResult {
  const { world, agent } = ctx;
  const water = waterNear(world, agent.pos, WATER_REACH, true);
  if (!water.fresh && !water.salt) return { ok: false, message: "There's no water close enough to fish." };
  const rod = ctx.agent.inventory.some((id) => world.items.get(id)?.kind === 'fishing_rod');
  const chance = fishChance(rod, ctx.sys.mods?.fishMult ?? 1);
  const activity: Activity = {
    kind: 'timed', untilT: world.t + FISH_SECONDS, label: 'fishing', anim: 'idle', work: 'fish',
    finish: () => {
      if (ctx.rng.next() >= chance) return 'You waited, but nothing bit.';
      const got = receive(ctx, 'fish');
      return `${CAUGHT_A_FISH} (${got.item.id}).${feetWords(got.held)}`;
    },
  };
  return {
    ok: true, message: `You cast your ${rod ? 'rod' : 'line by hand'} and wait.`, activity,
    finish: (outcome) => ({ ok: true, message: outcome ?? '' }),
  };
}

// ---------- fire ----------

const isFire = (o: WorldObject): boolean => o.kind === 'campfire' || o.kind === 'fireplace';
/** A lit campfire or fireplace within 2 m of its edge, if there is one. */
export const litFireNear = (w: World, pos: Pos): WorldObject | undefined =>
  [...w.objects.values()].find((o) => isFire(o) && o.state.lit === true && dist2(pos, o.pos) <= o.radius + WATER_REACH);

function cook(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const named = agent.inventory.length ? heldNamed(ctx, args.item) : [];
  if (!named.length) return NOT_HELD;
  if (named[0].kind !== 'fish') return { ok: false, message: 'Only a raw fish can be cooked.' };
  const item = firstUsable(world, agent.id, named, ctx.sys.homes)!;          // the cooked fish is the cook's: so must the fish be (Ruling GQ)
  if ('message' in item) return item;
  if (!litFireNear(world, agent.pos)) return { ok: false, message: 'You need a lit fire to cook.' };
  const activity: Activity = {
    kind: 'timed', untilT: world.t + COOK_SECONDS, label: 'cooking', anim: 'idle', work: 'cook',
    finish: () => {
      if (!agent.inventory.includes(item.id)) return `You no longer have the fish, so nothing was cooked.`;
      consume(ctx, item);
      const got = receive(ctx, 'cooked_fish');
      return `You cooked the fish (${got.item.id}).${feetWords(got.held)}`;
    },
  };
  return { ok: true, message: 'You hold the fish over the fire.', activity, finish: (outcome) => ({ ok: true, message: outcome ?? '' }) };
}

function lightFire(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const stick = agent.inventory.length ? firstUsable(world, agent.id, heldNamed(ctx, 'stick'), ctx.sys.homes) : undefined;
  if (!stick) return { ok: false, message: 'You need a stick to light a fire.' };
  if ('message' in stick) return stick;                                     // it would burn up another's stick (Ruling GQ)
  const t = world.resolveTarget(String(args.target), agent.pos);
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind !== 'object' || !isFire(t.obj)) return { ok: false, message: "That isn't something you can light." };
  const fire = t.obj;
  if (fire.state.lit === true) return { ok: false, message: 'It is already burning.' };
  if (dist2(agent.pos, fire.pos) > reachOf(fire)) {
    return walkThen(ctx, fire.pos, objectLabel(fire), reachOf(fire), { tool: 'light_fire', args: { target: fire.id } });
  }
  consume(ctx, stick);
  fire.state.lit = true;
  world.updateObject(fire);
  return { ok: true, message: `You lit the ${fire.name} (${fire.id}) with the stick.` };
}

export const SURVIVAL_TOOLS: ToolDef[] = [
  {
    name: 'eat', stage: 3, kind: 'instant', category: 'eating', available,
    params: { item: { type: 'string', required: true, description: 'A food you hold: an id or kind.' } },
    description: 'It fills your food: berries, vegetables, fish (raw or cooked) and mushrooms count, cooked fish most.',
    run: eat,
  },
  {
    name: 'drink', stage: 3, kind: 'activity', category: 'eating', available,
    params: { source: { type: 'string', description: 'Pond, stream, well, spring (fresh) or sea (salty, bad for you). Default: water within 2 m.' } },
    description: 'Walks to the water you name first.',
    run: drink,
  },
  {
    name: 'sleep', stage: 3, kind: 'activity', category: 'resting', available,
    params: {},
    description: 'Go to your bed and sleep; with no bed free, where you are, resting more slowly. At night (from 19:00) until 06:00; by day only '
      + 'when tired, until rested. Getting hurt, an attack close by or someone shouting your name next to you wakes you.',
    run: sleep,
  },
  {
    name: 'pick', stage: 3, kind: 'activity', category: 'working', available,
    params: { target: { type: 'string', required: true, description: 'A berry bush, mushroom patch or garden plot (an id or name), or berries, mushrooms or a vegetable: the nearest that has some.' } },
    description: 'A vegetable must be ripe. Bushes grow berries back slowly.',
    run: pick,
  },
  {
    name: 'fish', stage: 3, kind: 'activity', category: 'working', available, params: {},
    description: '20 s, with water within 2 m (pond, stream or sea). A held fishing rod makes a catch much likelier; you may catch nothing.',
    run: fish,
  },
  {
    name: 'plant', stage: 3, kind: 'activity', category: 'working', available,
    params: {
      seed: { type: 'string', required: true, description: 'A seed you hold: an id or "seed".' },
      at: { type: 'string', description: "An empty garden plot's id. Default: the nearest empty one." },
    },
    description: 'The vegetable is ripe after one island day.',
    run: plant,
  },
  {
    name: 'cook', stage: 3, kind: 'activity', category: 'working', available,
    params: { item: { type: 'string', required: true, description: 'A raw fish you hold.' } },
    description: '10 s; needs a lit campfire or fireplace within 2 m.',
    run: cook,
  },
  {
    name: 'light_fire', stage: 3, kind: 'activity', category: 'working', available,
    params: { target: { type: 'string', required: true, description: 'A campfire or fireplace: an id or its name.' } },
    description: 'Light an unlit one; uses up a stick you hold.',
    run: lightFire,
  },
];
