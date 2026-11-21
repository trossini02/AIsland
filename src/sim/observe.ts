import { NOTEBOOK_MAX } from '../agents/notebook';
import type { AgentId, Sex } from '../shared/config';
import type { AgentBody, Item, ItemKind, WorldObject } from '../shared/entities';
import { describeOffset, dist2 } from '../shared/geometry';
import { toolOn } from '../shared/toolCatalogue';
import type { XY } from '../shared/geometry';
import { busyWords, type Busy } from './actionQueue';
import { chestWords, holdingWords } from './bag';
import { MAX_BUILD_LINES, builtClusters } from './builds';
import { doingPhrase, looksAfter } from './doing';
import { nearestFlower } from './flowers';
import type { Fire } from './law/fire';
import type { Groups } from './groups';
import type { Music } from './music';
import { chestMark, homeInside, homeMark, inRect, itemOwner, type Homes } from './law/homes';
import { speakerOf } from './hearing';
import type { NoticeBoard } from './noticeBoard';
import { nearPlace, type People } from './people';
import type { Relationships } from './relationships';
import { homeOfDoor } from './doors';
import { roomDoorAt } from './shelter';
import type { Tag } from './tag';
import { oneLine, ownerMark, placeWords } from './text';
import type { Zombie } from './zombies';
import { PATHS_SINCE_RULES, pathLines, trailHere } from './paths';
import { inSight, sightOf } from './sight';
import { arrangementWords, inPlace } from './tools/art';
import { groupLine } from './tools/community';
import { canReach } from './reach';
import { groundUnder } from './tools/look';
import { cropStatus, plotMark } from './tools/survival';
import type { World } from './world';
import type { Rect } from './worldgen/terrain';

export const IDLE_NUDGE = "Please don't stop. Keep doing whatever you like.";

export interface ObservationInput {
  world: World;
  agent: AgentBody;
  results: string[];
  heard: string[];
  events: string[];
  nudge: boolean;
  /** Only the length: the observation never contains notebook text. */
  notebookLength: number;
  /** Extra lines straight after YOU (Stage 3 vitals). */
  extraYou?: string[];
  /** The island's notice board; its unread count shows when the agent stands near a board. */
  board?: NoticeBoard;
  /** The agent's own open to-dos (private); the first few show under TO-DO. */
  todos?: string[];
  /** The zombies out now; those within sight range are listed. */
  zombies?: Zombie[];
  /** The island's homes (Big island): whose home the agent is standing in shows straight after YOU. */
  homes?: Homes;
  /** The island's fires (Task 4.5): the nearest one within sight shows after YOU SEE. */
  fire?: Fire;
  /** What the agent is busy with (Rulings FT, FW), from its action queue: shown straight after YOU, with how to keep it going. */
  busy?: Busy | null;
  /** The game of tag (Task 7.2): while the agent is "it", its YOU line ends with IT_LINE. */
  tag?: Tag;
  /** The island's groups (Task 7.4): members show as "Red (agent, Fishers)", and a member's YOU line ends with its group. */
  groups?: Groups;
  /** Who is playing music (Task 7.4): each player within earshot is a YOU HEAR line. */
  music?: Music;
  /**
   * Each agent's sex (Task 7.7, in every run: Ruling HI): others show as "Blue (agent, man)" or "Red (agent, woman)";
   * None, or no map, shows "(agent)" as before.
   */
  sexes?: Partial<Record<AgentId, Sex>>;
  /** The run's relationships (Task 7.7): the agent's YOU line ends with its own ("You're dating Blue."). */
  love?: Relationships;
  /** What each other agent is in the middle of, from its action queue (Ruling HY): YOU SEE shows it instead of "standing". */
  activityOf?: (id: AgentId) => string | null;
  /**
   * Smarter agents' remembering (Task 8.0h): the agent's own past lines it is reminded of, shown as YOU REMEMBER after
   * EVENTS. None, or an empty list, shows no block.
   */
  remembered?: string[];
  /** Smarter agents' day plans (Task 8.0h): the line for the block of its plan that is on now ("NOW (your plan): ..."), after TO-DO. */
  planNow?: string | null;
  /**
   * With "Agents notice looks" on (spec §14.2, Task 8.0d, Ruling IV): each agent's look in words (`looksSeen`), which a
   * sighting of it adds in its parentheses after "; " ("Red (agent, woman, Fishers; tall, long brown hair, blue dress)").
   * None, or no map, shows no looks, as before.
   */
  looks?: Partial<Record<AgentId, string>>;
  /**
   * Each agent's own sightings of the others (Task 4.3): the PEOPLE section, one line per other agent of the run, in slot
   * order. None, or a run of one agent, shows no section. Never news, never a memory, never in history (Ruling LI).
   */
  people?: People;
  /**
   * The owner's lines the agent read earlier today, with their island times (Task 4.5): the MESSAGES FROM THE SKY section,
   * right after EVENTS. Never news, never a memory, never in history. None, or an empty list, shows no section.
   */
  sky?: { t: number; line: string }[];
  /**
   * The events the agent knows of that are coming up or on now (Task 4.8, `Plans.upcomingLines`): the UPCOMING section,
   * right after PEOPLE. Never news, never a memory, never in history. None, or an empty list, shows no section.
   */
  upcoming?: string[];
  /**
   * The run's rules version (R-OF8). From PATHS_SINCE_RULES on (Task PV), YOU SEE shows the paths in sight and which side
   * a building's door is on, and YOU says how high the agent stands and when it is on the mountain trail. None shows the
   * observation as before.
   */
  rulesVersion?: number;
}

/** How others see an agent's sex (Task 7.7), after "agent". */
const SEX_WORD: Record<Sex, string> = { none: '', male: ', man', female: ', woman' };

/** How the YOU line of the agent who is "it" ends (Task 7.2). */
export const IT_LINE = `You're "it" in a game of tag.`;

/** What follows the busy line, word for word the same for every model (Ruling FT). */
export const KEEP_GOING = 'To keep going, use only quick actions or wait; a new lasting action stops it.';

const MAX_SEEN = 15;
/** The most owner lines MESSAGES FROM THE SKY shows: the newest (Task 4.5 review). */
const SKY_SHOWN = 5;
const READ_RANGE = 8;
/** Ruling MU: a nameplate, or a door, shows only from this near (metres). */
const NEAR_ONLY_M = 3;
const NEAR_ONLY = new Set<WorldObject['kind']>(['nameplate', 'door']);
/** Ruling MU: the things inside a home that show only to an agent inside it (a common chest is not a home's). */
const HOME_THINGS = new Set<WorldObject['kind']>(['bed', 'table', 'chest', 'home']);

/**
 * What YOU SEE leaves out (Ruling MU), so other houses' furniture never crowds out the island's things: what stands inside
 * a home the viewer isn't in (its bed, table, private chest and the home itself), and any nameplate or door more than 3 m
 * away (a building's place says where it is; a walk there goes in through its door), but the door of the room the viewer
 * is in, which shows from anywhere inside it: whether it is shut is what keeps zombies out.
 */
function outOfView(world: World, viewer: AgentBody): (o: WorldObject) => boolean {
  const insides = [...world.objects.values()].filter((o) => o.kind === 'home').map(homeInside);
  const own = insides.find((r) => inRect(viewer.pos, r)) ?? null;
  const ownDoor = roomDoorAt(world, viewer.pos);
  return (o) => {
    if (NEAR_ONLY.has(o.kind)) return o !== ownDoor && dist2(viewer.pos, o.pos) > NEAR_ONLY_M;
    if (!HOME_THINGS.has(o.kind) || (o.kind === 'chest' && o.state.common === true)) return false;
    const r = insides.find((x) => inRect(o.pos, x));
    return r !== undefined && r !== own;
  };
}

/**
 * How a door shows (Task 3.5): ", shut" or ", open" in its parentheses, then whose home's door it is, as homes show it
 * (" (yours)", " (Blue's)"; a public building's door, or a home nobody owns, shows nothing).
 */
function doorWords(world: World, door: WorldObject, viewer: AgentBody): [kind: string, whose: string] {
  const owner = homeOfDoor(world, door)?.state.owner;
  return [door.state.open === true ? ', open' : ', shut', ownerMark(world, typeof owner === 'string' ? (owner as AgentId) : null, viewer.id)];
}

/**
 * ", standing" (or what it is in the middle of, Ruling HY: ", searching the ground"), or for an agent up a tree (Task 7.3)
 * ", up in tree#12", with what else it is doing there (", up in tree#12, sitting").
 */
function doingWords(world: World, a: AgentBody, activityOf?: (id: AgentId) => string | null): string {
  const doing = doingPhrase(world, a, activityOf);
  if (!a.upIn) return `, ${doing}`;
  return `, up in ${a.upIn}${doing === 'standing' ? '' : `, ${doing}`}`;
}

/**
 * " (Red's)" or " (yours)" after a sapling or a sandcastle: its planter's (Task 7.3, Ruling GD) or its maker's (Task 7.4),
 * a world fact as for any owned thing (Ruling EG).
 */
function makerMark(world: World, o: WorldObject, viewer: AgentBody): string {
  const who = o.kind === 'sapling' ? o.state.planter : o.kind === 'sandcastle' ? o.state.maker : undefined;
  return typeof who === 'string' ? ownerMark(world, who as AgentBody['id'], viewer.id) : '';
}

/**
 * What a chest holds, after its line, only to an agent next to it (Task 3.7, spec §3.4): ": holds 6 planks (1 of 10 slots)"
 * or ": empty". Farther off, or through a wall, nothing.
 */
function chestSeen(o: ObservationInput, ob: WorldObject): string {
  if (ob.kind !== 'chest' || !Array.isArray(ob.state.items) || !canReach(o.world, o.agent.pos, ob)) return '';
  return `: ${chestWords(o.world, ob, o.agent.id, o.homes)}`;
}

/** A garden plot says whether it is ripe or growing, so the ripe beds by the house can be found (Ruling CA). */
const cropWord = (world: World, o: WorldObject): string => {
  if (o.kind !== 'garden_plot') return '';
  const crop = cropStatus(o, world);
  return crop === 'empty' ? '' : `, ${crop}`;
};

/** Its old home: the observation's importers still take oneLine from here (it lives in text.ts with ownerMark). */
export { oneLine };

const bullets = (title: string, lines: string[]): string[] => (lines.length ? [title, ...lines.map((l) => `- ${oneLine(l)}`)] : []);

/** Whoever this observation's YOU HEAR has a line from: PEOPLE doesn't quote their last words again (Ruling MX). */
const heardFrom = (world: World, heard: readonly string[]): Set<AgentId> =>
  new Set(heard.map((l) => speakerOf(world, l)).filter((id): id is AgentId => id !== null));

/** Whether the observation shows what Task PV added: the paths, the agent's height and doors' sides (R-OF8). */
const seesPaths = (o: ObservationInput): boolean => (o.rulesVersion ?? 0) >= PATHS_SINCE_RULES;

/** ", door on the south side" after the line of a building whose door is there (Task PV); nothing for another place. */
function doorSide(world: World, at: XY): string {
  const door = world.doors().find((d) => { const r = d.state.area as Rect | undefined; return r !== undefined && inRect(at, r); });
  return door ? `, door on the ${String(door.state.side)} side` : '';
}

/** ", 14 m up" after where the agent is, when it stands more than 2 m above the sea (Task PV); nothing up a tree. */
const heightWords = (a: AgentBody): string => (!a.upIn && Math.round(a.pos.h) > 2 ? `, ${Math.round(a.pos.h)} m up` : '');

const wornKinds = (world: World, a: AgentBody): string[] => a.wearing.map((id) => world.items.get(id)?.kind).filter((k): k is ItemKind => !!k);
/** What another agent wears is public: ", wearing running_shoes". */
const wearing = (world: World, a: AgentBody): string => (a.wearing.length ? `, wearing ${wornKinds(world, a).join(', ')}` : '');

export function buildObservation(o: ObservationInput): string {
  const { world, agent } = o;
  const range = sightOf(world, agent);                     // farther up a tree (Task 7.3)
  const near = world.nearby(agent.pos, range);
  // Spec §11.3: whose a thing is shows, so nobody takes another's by accident (Ruling CH: nobody's thing in an owned home
  // is the home owner's).
  const whose = (it: Item): string => ownerMark(world, itemOwner(it, o.homes), agent.id);
  const homeOf = homeMark(world, o.homes, agent.id);
  const plotOf = plotMark(world, agent.id);

  // `keep` (Task PV): a place's or a path's line, which people in sight never push out.
  const seen: { d: number; agent: boolean; text: string; keep?: boolean }[] = [];
  const add = (at: XY, label: string, isAgent = false, suffix = '', keep = false) =>
    seen.push({ d: dist2(agent.pos, at), agent: isAgent, text: `${label} ${describeOffset(agent.pos, at)}${suffix}`, keep });
  // The paths in sight (Task PV), from the island's layout: the trail's line stands for its place's.
  const paths = seesPaths(o) ? pathLines(world, agent.pos, range) : [];
  for (const p of paths) seen.push({ d: p.d, agent: false, text: p.text, keep: true });
  const trailShown = paths.some((p) => p.trail);
  for (const p of near.places) {
    if (trailShown && p.name === 'mountain trail') continue;
    add(p.center, `${p.name} (place)${homeOf(p.center)}`, false, seesPaths(o) ? doorSide(world, p.center) : '', seesPaths(o));
  }
  const hidden = outOfView(world, agent);
  for (const ob of near.objects) {
    if (hidden(ob)) continue;
    const said = ob.state.text;
    const quote = typeof said === 'string' && dist2(agent.pos, ob.pos) <= READ_RANGE ? `: "${oneLine(said).replace(/"/g, "'")}"` : '';
    const shape = ob.kind === 'arrangement' ? `: ${arrangementWords(world, ob, agent.id)}` : '';      // Task 7.4
    const [state, whose] = ob.kind === 'door' ? doorWords(world, ob, agent) : ['', ob.kind === 'home' ? homeOf(ob.pos) : ob.kind === 'chest' ? chestMark(world, ob, agent.id) : ''];
    add(ob.pos, `${ob.id} (${ob.kind}${state})${whose}${plotOf(ob)}${makerMark(world, ob, agent)}`, false, quote + shape + cropWord(world, ob) + chestSeen(o, ob));
  }
  // Things lying in place in an artwork in sight aren't listed one by one: its line names them (Ruling NX), so a 7 × 7
  // pattern never crowds out the rest. One moved off its spot is listed again.
  const inArt = new Set(near.objects.filter((ob) => ob.kind === 'arrangement').flatMap((ob) => inPlace(world, ob).map((it) => it.id)));
  for (const it of near.items) if (!inArt.has(it.id)) add(it.pos, `${it.id} (${it.kind})${whose(it)}`);
  // What agents built, one line per build, the nearest few only so builds never crowd out the rest (Task 1.7, Ruling LT).
  for (const b of builtClusters(world, agent.pos, range).slice(0, MAX_BUILD_LINES)) {
    const builder = b.owner === agent.id ? 'your' : `${oneLine(world.agents.get(b.owner)?.name ?? 'someone')}'s`;
    add(b.nearest, `${builder} build (${b.blocks} ${b.blocks === 1 ? 'block' : 'blocks'})`, false, `, ${b.tallM} m tall`);
  }
  // The nearest flowers, as pick_flowers finds them, only while it is on (Task 1.6).
  const flower = toolOn(world.cfg.toolsOff, 'pick_flowers') ? nearestFlower(world, agent.pos, range) : null;
  if (flower) add(flower.at, 'flowers (growing)');
  // A hider more than HIDE.seenWithin away is out of sight (Task 7.2, Ruling GH); nearer, it shows ", hiding".
  // Who belongs to which group is public (Task 7.4): "Red (agent, Fishers)".
  const groupOf = (a: AgentBody): string => { const g = o.groups?.of(a.id); return g ? `, ${g.name}` : ''; };
  const sexOf = (a: AgentBody): string => SEX_WORD[o.sexes?.[a.id] ?? 'none'];   // "Red (agent, woman, Fishers)" (Task 7.7)
  for (const a of near.agents) {
    if (!(a.id !== agent.id && inSight(world, agent, a))) continue;
    // Its look last, after "; " (Ruling IV): "Red (agent, woman, Fishers; tall, long brown hair, blue dress)".
    add(a.pos, `${a.name} (agent${sexOf(a)}${groupOf(a)}${looksAfter(o.looks?.[a.id])})`, true, `${doingWords(world, a, o.activityOf)}${wearing(world, a)}`);
  }
  for (const z of o.zombies ?? []) {
    if (dist2(agent.pos, z.pos) > range) continue;
    const after = z.targetId ? world.agents.get(z.targetId) : undefined;
    add(z.pos, `${z.id} (zombie)`, true, z.targetId === agent.id ? ', coming closer' : after ? `, going after ${oneLine(after.name)}` : ', wandering');
  }
  seen.sort((a, b) => a.d - b.d);
  const shown = capped(seen);

  const lines = [
    timeLine(o),
    youLine(o),
    ...(o.busy ? [`Busy: ${oneLine(busyWords(o.busy))}. ${KEEP_GOING}`] : []),
    ...homeLine(o),
    ...(o.extraYou ?? []),
    `YOU SEE (within ${range} m):`,
    ...(shown.length ? shown.map((s) => `- ${s.text}`) : ['- nothing']),
    ...fireLine(o, range),
    ...happenedLines(o),
    ...bullets('MESSAGES FROM THE SKY (today):', (o.sky ?? []).slice(-SKY_SHOWN).map((m) => `${world.clock.label(m.t).slice(-5)} ${m.line}`)),
    ...boardLine(o),
    ...bullets('PEOPLE:', o.people?.lines(world, agent.id, heardFrom(world, o.heard)) ?? []),
    ...bullets('UPCOMING:', o.upcoming ?? []),
    ...bullets('YOU REMEMBER:', o.remembered ?? []),
    ...todoLines(o.todos ?? [], toolOn(world.cfg.toolsOff, 'list_todos')),
    ...(o.planNow ? [oneLine(o.planNow)] : []),
    `NOTEBOOK: ${o.notebookLength}/${NOTEBOOK_MAX} characters used.`,
  ];
  if (o.nudge) lines.push(IDLE_NUDGE);
  return lines.join('\n');
}

/**
 * YOU SEE's lines within MAX_SEEN, nearest first: every agent and zombie, and the nearest other lines in what is left. The
 * people make room by pushing out the farthest things, never a `keep` line (Task PV: a place or a path), so a place or
 * path that shows to an agent alone still shows among ten.
 */
function capped<T extends { agent: boolean; keep?: boolean }>(seen: T[]): T[] {
  const others = seen.filter((s) => !s.agent).slice(0, MAX_SEEN);
  let over = seen.filter((s) => s.agent).length + others.length - MAX_SEEN;
  for (let k = others.length - 1; k >= 0 && over > 0; k--) {
    if (others[k].keep) continue;
    others.splice(k, 1);
    over--;
  }
  return seen.filter((s) => s.agent || others.includes(s));
}

/** "TIME: Day 1, 08:30 (morning)." */
const timeLine = (o: ObservationInput): string => `TIME: ${o.world.clock.label()} (${o.world.clock.partOfDay()}).`;

/** Where the agent is and what it holds, wears and has; ends with its game of tag, its group and its partner. */
function youLine(o: ObservationInput): string {
  const { world, agent } = o;
  const here = nearPlace(world, agent.pos);
  const homeOf = homeMark(world, o.homes, agent.id);
  const it = o.tag?.it(world.t, world.clock.dayLengthSec / 24) === agent.id ? ` ${IT_LINE}` : '';   // an island hour: a 24th of a day
  // In your bag, only other agents' things are marked (spec §11.3), and things of a kind show as a pile (Task 3.6).
  // Task PV: how high it stands, and the mountain trail named when it is on it. "near <place>" always stays: the
  // report reads where an agent was from it (nearPlaceIn).
  const sees = seesPaths(o);
  const onTrail = sees && !agent.upIn && trailHere(world, agent.pos) !== null;
  const ground = agent.upIn ? `up in ${agent.upIn}` : onTrail ? 'standing on the mountain trail' : `standing on ${groundUnder(world, agent.pos)}`;
  return `YOU: at (${agent.pos.x.toFixed(1)}, ${agent.pos.y.toFixed(1)})${sees ? heightWords(agent) : ''}, ${ground}${here ? ` near ${placeWords(here.name)}${homeOf(here.center)}` : ''}. Holding: ${holdingWords(world, agent, o.homes)}.${agent.wearing.length ? ` Wearing: ${wornKinds(world, agent).join(', ')}.` : ''}${world.cfg.money ? ` Coins: ${agent.coins}.` : ''}${it}${groupLine(world, o.groups?.of(agent.id), agent.id)}${loveLine(o)}`;
}

/** What happened since the last turn: what the agent heard (music within earshot too), its results, and events. */
const happenedLines = (o: ObservationInput): string[] => [
  ...bullets('YOU HEAR:', [...o.heard, ...(o.music?.heardBy(o.world, o.agent) ?? [])]),
  ...bullets('RESULTS OF YOUR LAST ACTIONS:', o.results),
  ...bullets('EVENTS:', o.events),
];

/** The most characters a line of a turn's short form keeps, its "…" included (Task 4.6): a long result is cut. */
export const LINE_KEPT_MAX = 300;

/** The line cut to LINE_KEPT_MAX with "…", never between the two halves of a character such as an emoji. */
function keptLine(line: string): string {
  if (line.length <= LINE_KEPT_MAX) return line;
  let end = LINE_KEPT_MAX - 1;
  if (/[\uD800-\uDBFF]/.test(line[end - 1])) end--;
  return `${line.slice(0, end)}…`;
}

/**
 * A text as a past turn keeps it (Ruling LI P2): each of its lines cut to LINE_KEPT_MAX, its line breaks kept. For a new
 * life's opening (Task 4.7), whose notebook may hold a line of thousands of characters.
 */
export const keptText = (text: string): string => text.split('\n').map(keptLine).join('\n');

/**
 * The short form of a turn's observation that its history keeps (Task 4.6, Ruling LI P2), from the same input as
 * buildObservation and in its words: the TIME and YOU lines, then YOU HEAR, RESULTS OF YOUR LAST ACTIONS and EVENTS, each
 * line cut to LINE_KEPT_MAX. Nothing else: what the agent saw, its vitals and every standing section (MESSAGES FROM THE
 * SKY, PEOPLE, UPCOMING, YOU REMEMBER, TO-DO, its plan, NOTEBOOK) show only in the newest observation.
 */
export function historyForm(o: ObservationInput): string {
  return [timeLine(o), youLine(o), ...happenedLines(o)].map(keptLine).join('\n');
}

/** How the YOU line of an agent in a couple ends (Task 7.7): " You're dating Blue.", " Blue is your partner; you live together.". */
function loveLine(o: ObservationInput): string {
  const love = o.love;
  const partner = love?.partnerOf(o.agent.id);
  if (!love || !partner) return '';
  const name = oneLine(o.world.agents.get(partner)?.name ?? 'someone');
  if (love.status(o.agent.id, partner) === 'dating') return ` You're dating ${name}.`;
  return love.livesWith(o.agent.id) ? ` ${name} is your partner; you live together.` : ` ${name} is your partner.`;
}

/**
 * Whose home the agent is in, in the same words for every model: "You're in your home.", "You're in the home you share
 * with Blue." for a partner who moved in (Task 7.7), or "You're in Blue's home (…)." with how the visitor stands there by
 * the trespass rule (Task 3.8, P9): asked to leave, invited, a guest (it came in with its host home), or not invited.
 */
function homeLine(o: ObservationInput): string[] {
  const homes = o.homes;
  const home = homes?.homeAt(o.agent.pos);
  if (!homes || !home?.owner) return [];
  if (home.owner === o.agent.id) return ["You're in your home."];
  const ownerName = oneLine(o.world.agents.get(home.owner)?.name ?? 'someone');
  if (homes.residentOf(home.owner) === o.agent.id) return [`You're in the home you share with ${ownerName}.`];
  const me = o.agent.id;
  const how = homes.askedToLeave(home.id, me) ? 'asked to leave'
    : homes.isInvited(home.id, me, o.world.t) ? 'invited'
      : homes.isGuest(home.id, me) ? 'a guest' : 'not invited';
  return [`You're in ${ownerName}'s home (${how}).`];
}

/** "FIRE: 12 m north-east, spreading." for the nearest burning cell in sight; "dying down" once its fire no longer spreads. */
function fireLine(o: ObservationInput, range: number): string[] {
  const near = o.fire?.nearest(o.world, o.agent.pos, range);
  return near ? [`FIRE: ${describeOffset(o.agent.pos, near.at)}, ${near.spreading ? 'spreading' : 'dying down'}.`] : [];
}

/** "NOTICE BOARD: 2 unread notices." when the agent is within reading range of a board and has unread ones. */
function boardLine(o: ObservationInput): string[] {
  if (!o.board) return [];
  const near = [...o.world.objects.values()].some((ob) => ob.kind === 'notice_board' && dist2(o.agent.pos, ob.pos) <= READ_RANGE);
  const n = o.board.unreadFor(o.agent.id);
  return near && n > 0 ? [`NOTICE BOARD: ${n} unread ${n === 1 ? 'notice' : 'notices'}.`] : [];
}

const TODO_SHOWN = 5;

/** "TO-DO:" with the agent's open to-dos, numbered as done_todo expects. It points at list_todos only while that is on (Ruling GB). */
function todoLines(todos: string[], listOn: boolean): string[] {
  if (!todos.length) return [];
  const more = todos.length - TODO_SHOWN;
  return [
    'TO-DO:',
    ...todos.slice(0, TODO_SHOWN).map((t, i) => `- ${i + 1}. ${oneLine(t)}`),
    ...(more > 0 ? [listOn ? `- (${more} more; list_todos shows them all)` : `- (${more} more)`] : []),
  ];
}
