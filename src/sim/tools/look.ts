import { BLOCKS } from '../../shared/blocks';
import { OBJECT_DESCRIPTIONS, type AgentBody, type Item, type Place, type WorldObject } from '../../shared/entities';
import { describeOffset, dist2 } from '../../shared/geometry';
import type { Pos, XY } from '../../shared/geometry';
import { ITEM_DEFS, pluralOf } from '../../shared/items';
import { chestContents, pilesOf } from '../bag';
import { doingPhrase, looksAfter, looksOf } from '../doing';
import { chestMark, chestOwner, homeMark, hostOf, itemOwner } from '../law/homes';
import { anyVitalOn } from '../vitals';
import { ownerMark } from '../text';
import { LOOKOUT_WORDS, PATHS_SINCE_RULES, wayNote } from '../paths';
import { canReach } from '../reach';
import type { World } from '../world';
import { recipeLine } from '../recipes';
import { inSight, sightOf } from '../sight';
import { hasTool, type ToolContext, type ToolDef } from './registry';
import { itemLabel } from './hands';
import { cropStatus, pickableCount, plotMark } from './survival';

const MAX_ENTRIES = 30;
const always = () => true;

/** What the agent is standing on: a block name, or water. */
export function groundUnder(world: World, pos: Pos): string {
  if (world.isSea(pos.x, pos.y)) return 'open sea water';
  if (world.isWater(pos.x, pos.y)) return 'water';
  const [i, j] = world.grid.cellOf(pos.x, pos.y, 0);
  const floor = world.grid.floorBelow(pos.x, pos.y, pos.h);
  const k = Math.round((floor - world.grid.dims.h0) / 0.25) - 1;
  return (BLOCKS[world.grid.get(i, j, k)]?.name ?? 'ground').toLowerCase();
}

export const objectLabel = (o: WorldObject): string => `${o.name} (${o.id})`;

/** What another agent carries, as its bag's piles (Ruling NM): one thing as "pickaxe (pickaxe#1)", more as "7 sticks". */
function holding(world: World, a: AgentBody): string {
  const items = a.inventory.map((id) => world.items.get(id)).filter((it): it is Item => !!it);
  const names = pilesOf(items).map(([kind, pile]) => (pile.length === 1 ? itemLabel(pile[0]) : `${pile.length} ${pluralOf(kind)}`));
  return names.length ? `holding ${names.join(', ')}` : 'holding nothing';
}

function lookAround(ctx: ToolContext) {
  const { world, agent } = ctx;
  const range = sightOf(world, agent);                     // farther up a tree (Task 7.3)
  const near = world.nearby(agent.pos, range);
  const seen: { d: number; text: string }[] = [];
  const add = (at: XY, text: string) => seen.push({ d: dist2(agent.pos, at), text: `${text}, ${describeOffset(agent.pos, at)}` });
  const homeOf = homeMark(world, ctx.sys.homes, agent.id);
  const plotOf = plotMark(world, agent.id);
  // Whose an item is shows here as in the observation (spec §11.3), so nobody takes another's by accident (Task 6.4B).
  const whose = (it: Item): string => ownerMark(world, itemOwner(it, ctx.sys.homes), agent.id);
  for (const p of near.places) add(p.center, `place: ${p.name}${homeOf(p.center)}`);
  const markOf = (o: WorldObject): string => (o.kind === 'home' ? homeOf(o.pos) : o.kind === 'chest' ? chestMark(world, o, agent.id) : '');
  for (const o of near.objects) add(o.pos, `${objectLabel(o)}${markOf(o)}${plotOf(o)}`);
  for (const it of near.items) add(it.pos, `${itemLabel(it)}${whose(it)}`);
  for (const a of near.agents) {
    if (!(a.id !== agent.id && inSight(world, agent, a))) continue;                                // as YOU SEE (Ruling GH)
    // With "Agents notice looks" on, its look last, after "; ", as YOU SEE says it (Task 8.0d, Ruling IV).
    add(a.pos, `${a.name} (${doingPhrase(world, a, ctx.sys.activityOf)}${a.upIn ? `, up in ${a.upIn}` : ''}${looksAfter(looksOf(ctx.run, a.id))})`);
  }
  seen.sort((a, b) => a.d - b.d);
  const shown = seen.slice(0, MAX_ENTRIES);
  const where = agent.upIn ? `up in ${agent.upIn}` : `standing on ${groundUnder(world, agent.pos)}`;
  const lines = [`You are ${where}. You can see about ${range} m${world.clock.isNight() ? ' (it is dark)' : ''}.`];
  if (!shown.length) lines.push('Nothing else is in sight.');
  else lines.push('You see:', ...shown.map((s) => `- ${s.text}`));
  if (seen.length > shown.length) lines.push(`(${seen.length - shown.length} more not listed)`);
  return { ok: true, message: lines.join('\n') };
}

/** How many berries or mushrooms there are; "you could pick" only while the run has pick (Ruling GB). */
const berryLine = (n: number, what: string, pick: boolean): string =>
  (n > 0 ? `It has ${n} ${what}${pick ? ' you could pick' : ' on it'}.` : `It has no ${what} on it right now.`);

function examine(ctx: ToolContext, args: Record<string, unknown>) {
  const { world, agent } = ctx;
  const t = world.resolveTarget(String(args.target), agent.pos, agent.id, hostOf(world, ctx.sys.homes, agent.id));
  if (t.kind === 'error') return { ok: false, message: t.message };
  const edge = t.kind === 'place' ? t.place.radius : 0;
  const range = sightOf(world, agent);
  const seen = t.kind === 'agent' && t.agent.id !== agent.id ? inSight(world, agent, t.agent) : dist2(agent.pos, t.at) - edge <= range;
  if (!seen) return { ok: false, message: "That's too far away to see clearly." };          // an agent hiding far off too (Ruling GH)
  switch (t.kind) {
    case 'place': {
      // How the lookout is reached (Task PV; the trail's own words already say where it goes), from those rules on (R-OF8).
      const way = t.place.name === 'lookout' && ctx.run.rulesVersion >= PATHS_SINCE_RULES ? ` It is ${LOOKOUT_WORDS}.` : '';
      return { ok: true, message: `${t.place.name}: ${t.place.description}${way}` };
    }
    case 'item': return { ok: true, message: `${itemLabel(t.item)}: ${ITEM_DEFS[t.item.kind].description}` };
    case 'object': {
      const o = t.obj;
      const about = OBJECT_DESCRIPTIONS[o.kind];
      const parts = [about ? `${objectLabel(o)}: ${about}` : `${objectLabel(o)}.`];
      if (typeof o.state.text === 'string') parts.push(`It says: "${o.state.text}"`);
      const owner = o.kind === 'home' ? ctx.sys.homes?.ownerAt(o.pos.x, o.pos.y) : o.kind === 'chest' ? chestOwner(world, o) : null;
      if (owner) parts.push(`It belongs to ${world.agents.get(owner)?.name ?? 'someone'}.`);
      if (o.kind === 'chest' && o.state.common === true) parts.push('It is a common chest.');
      // What a chest holds shows only from next to it (Task 3.7), as in YOU SEE.
      if (o.kind === 'chest' && Array.isArray(o.state.items) && canReach(world, agent.pos, o)) parts.push(chestContents(world, o, agent.id, ctx.sys.homes));
      if (typeof o.state.lit === 'boolean') parts.push(o.state.lit ? 'It is lit.' : 'It is not lit.');
      const farming = anyVitalOn(world.cfg.vitals);       // without vitals there are no pick or plant tools to hint at
      const pick = hasTool(ctx, 'pick');
      if (farming && o.kind === 'bush') parts.push(berryLine(pickableCount(o, world), 'berries', pick));
      if (farming && o.kind === 'mushroom_patch') parts.push(berryLine(pickableCount(o, world), 'mushrooms', pick));
      if (farming && o.kind === 'garden_plot') {
        const crop = cropStatus(o, world);
        const ripe = pick ? 'A vegetable is ripe and ready to pick.' : 'A vegetable is ripe.';
        parts.push(crop === 'ripe' ? ripe : crop === 'growing' ? 'Something is growing here, but it is not ripe yet.' : 'The soil is empty.');
      }
      return { ok: true, message: parts.join(' ') };
    }
    case 'agent': {
      const up = t.agent.upIn ? `, up in ${t.agent.upIn}` : '';               // Task 7.3
      // With "Agents notice looks" on, its look in brackets after its name, the words YOU SEE uses (Task 8.0d, Ruling IV).
      const looks = t.agent.id === agent.id ? null : looksOf(ctx.run, t.agent.id);
      return { ok: true, message: `${t.agent.name}${looks ? ` (${looks})` : ''} is ${doingPhrase(world, t.agent, ctx.sys.activityOf)}${up}, ${holding(world, t.agent)}.` };
    }
    case 'point': return { ok: true, message: `Just ${groundUnder(world, { ...t.at, h: world.grid.standH(t.at.x, t.at.y) })}.` };
  }
}

function checkMap(ctx: ToolContext) {
  const { world, agent } = ctx;
  const homeOf = homeMark(world, ctx.sys.homes, agent.id);
  const nearest = [...world.places].sort((a, b) => dist2(agent.pos, a.center) - dist2(agent.pos, b.center))[0];
  const here = `You are at ${agent.pos.x.toFixed(1)}, ${agent.pos.y.toFixed(1)}`;
  const where = !nearest ? '.'
    : dist2(agent.pos, nearest.center) <= nearest.radius ? `, at the ${nearest.name}${homeOf(nearest.center)}.`
      : `, nearest place: the ${nearest.name}${homeOf(nearest.center)} (${describeOffset(agent.pos, nearest.center)}).`;
  const lines = [world.clock.label(), here + where, 'Places:', ...placeList(world, agent.pos, homeOf, placeNotes(ctx))];
  if (ctx.run.world.abilities.buildCraft && hasTool(ctx, 'craft')) lines.push(`You can craft: ${recipeLine()}`);   // Ruling GB
  return { ok: true, message: lines.join('\n') };
}

/** check_map's (and the map book's) words on the trail and the lookout (Task PV), from those rules on (R-OF8). */
export const placeNotes = (ctx: ToolContext): ((p: Place) => string) | undefined =>
  (ctx.run.rulesVersion >= PATHS_SINCE_RULES ? wayNote : undefined);

/**
 * Every named place with its direction and distance from `from`, one "- name: offset" line each (check_map; the library's
 * map book). `mark` follows a place's name: whose home it is (homeMark), or nothing; `note` follows its offset (check_map's
 * words on the trail and the lookout, Task PV), or nothing.
 */
export function placeList(world: World, from: XY, mark: (at: XY) => string = () => '', note: (p: Place) => string = () => ''): string[] {
  return world.places.map((p) => `- ${p.name}${mark(p.center)}: ${describeOffset(from, p.center)}${note(p)}`);
}

export const LOOK_TOOLS: ToolDef[] = [
  {
    name: 'look_around', stage: 1, kind: 'instant', category: 'exploring', available: always, params: {},
    description: 'What you see around you, nearest first, and what you stand on.',
    run: lookAround,
  },
  {
    name: 'examine', stage: 1, kind: 'instant', category: 'exploring', available: always,
    params: { target: { type: 'string', required: true, description: "A place, an id, an agent's name or x,y." } },
    description: 'Look closely at one thing in sight.',
    run: examine,
  },
  {
    name: 'check_map', stage: 1, kind: 'instant', category: 'exploring', available: always, params: {},
    description: "The time, where you are, and each named place's direction and distance.",
    run: checkMap,
  },
];
