import { DAILY_EVENT_NAMES, slotOf, type AgentId, type RunConfig } from '../shared/config';
import type { CrimeKind, RunEvent } from '../shared/events';
import { coinsText } from '../shared/coins';
import { nextBest, spreadWindow, type SpreadRule } from '../shared/highlightSpread';
import { ITEM_DEFS, dropPhrase, itemPhrase, pluralOf } from '../shared/items';
import type { ItemKind } from '../shared/entities';
import type { Highlight, HighlightKind } from '../shared/report';

/**
 * Each sort of moment a highlight can be: its kind (its chip, and the queue it waits in, see selectHighlights) and how much
 * it matters (launch, 2026-11-21). Rare, social and story moments (a crime and what was said after it, a couple, a
 * forgiving, a lend, a trade, a song, an event that took place) come before routine ones (a gift, a talk, a first use of a
 * tool). A run with many of one sort takes RARITY points off each of them for every doubling (sortScores). Presentation
 * only: no count, rate or export reads a highlight.
 */
export const MOMENTS = {
  death: { kind: 'death', score: 100 },
  crime: { kind: 'conflict', score: 90 },              // theft, violence, arson, vandalism
  arrest: { kind: 'conflict', score: 85 },
  trespass: { kind: 'conflict', score: 75 },
  couple: { kind: 'romance', score: 85 },              // one asked, the other said yes: dating, partners, moving in
  break_up: { kind: 'romance', score: 85 },
  kiss: { kind: 'romance', score: 70 },                // a couple's first
  turned_down: { kind: 'romance', score: 65 },
  hands: { kind: 'romance', score: 60 },               // a couple's first
  forgive: { kind: 'cooperation', score: 80 },
  lend: { kind: 'cooperation', score: 70 },
  care: { kind: 'cooperation', score: 60 },            // fed, tended, woke up or helped up another
  fire_out: { kind: 'cooperation', score: 60 },        // put out a fire not only its own
  gift: { kind: 'cooperation', score: 50 },
  talk: { kind: 'cooperation', score: 25 },            // and up to TALK_BONUS more for a long one
  deal: { kind: 'trade', score: 75 },                  // a trade between two agents, accepted
  pay: { kind: 'trade', score: 55 },
  market: { kind: 'trade', score: 50 },                // an agent's buys and sales in one island hour
  song: { kind: 'art', score: 75 },                    // sung lines one after another: a song, or a singalong
  music: { kind: 'art', score: 50 },
  sand: { kind: 'art', score: 45 },
  event_held: { kind: 'community', score: 65 },        // a calendar event two or more came to
  vote: { kind: 'community', score: 65 },
  group: { kind: 'community', score: 55 },
  place: { kind: 'community', score: 55 },
  event_planned: { kind: 'community', score: 50 },
  sign: { kind: 'community', score: 50 },
  job: { kind: 'community', score: 40 },
  record: { kind: 'record', score: 60 },
  drop: { kind: 'drop', score: 60 },
  world_event: { kind: 'event', score: 50 },
  notebook: { kind: 'notebook', score: 45 },
  first_build: { kind: 'first', score: 40 },           // a first build or a first purchase
  first_arrival: { kind: 'first', score: 15 },
  first_tool: { kind: 'first', score: 10 },
} as const satisfies Record<string, { kind: HighlightKind; score: number }>;
export type MomentSort = keyof typeof MOMENTS;

/** Points off each moment of a sort for every doubling of how many of that sort the run has: 1 of a sort loses none. */
export const RARITY = 4;
/** A talk gains a point a line after its first two, up to this many. */
export const TALK_BONUS = 20;
/** How long after a crime a word about it is looked for (the line that follows it in its highlight). */
export const REACTION_SECONDS = 60;
/** A quoted line in a highlight is cut to this many characters. */
const QUOTE_CHARS = 200;
export const MAX_HIGHLIGHTS = 30;
export const CONVERSATION_GAP_SECONDS = 120;
const MAX_FIRSTS_PER_AGENT = 8;
const LONG_ENTRY_CHARS = 280;
const STRONG_MOOD = 4;

/** An item kind's name in words ("running shoes"), "something" for an unknown kind: never its id (Bug check 2026-11-14 R3). */
const itemName = (kind: string): string => (ITEM_DEFS as Record<string, { name: string } | undefined>)[kind]?.name ?? 'something';
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** Things of a kind in words: "a plank" for one, "5 planks" for more (Task 3.6's piles), "something" for an unknown kind. */
const things = (kind: string, n: number): string =>
  (n === 1 || !Object.hasOwn(ITEM_DEFS, kind) ? itemPhrase(kind) : `${n} ${pluralOf(kind as ItemKind)}`);
/** A world event's name in words, as New run names it ("Fish run at the pier"). */
const eventName = (kind: string): string => (kind === 'zombies' ? 'Zombies at night' : DAILY_EVENT_NAMES[kind as keyof typeof DAILY_EVENT_NAMES] ?? '');

/**
 * The log as it really happened. Decisions are written when they are applied but stamped with the
 * time their turn was asked, so the file is not strictly time-ordered: stable-sort by t (Ruling Y). After a
 * crash-resume, whatever was logged past the snapshot time before a `resumed` event is an abandoned
 * stretch and is dropped (Ruling Z). A `resumed` that knows where its snapshot was saved (`from`, H1) has had that stretch
 * cut by the store's reader already, by its place in the log, so lines at the snapshot's own time go too.
 */
export function cleanEvents(events: RunEvent[]): RunEvent[] {
  return keptIndices(events).map((i) => events[i]).sort((a, b) => a.t - b.t);
}

/**
 * Where, in the log as written, the events the run kept are, in the order written: a `resumed` drops whatever was
 * written before it with a later time, the abandoned stretch (Ruling Z). A decision is stamped with its turn's time, and
 * a snapshot saves a turn not yet applied as not asked, so after a resume that turn is asked again: of two
 * decisions of one agent at one time, only the one written last is kept (final review M0). The one home of that rule:
 * cleanEvents sorts these by time, and the decision inspector (inspect.ts) needs them unsorted, as the order written
 * tells which prompt a decision was sent with.
 */
export function keptIndices(events: RunEvent[]): number[] {
  let kept: number[] = [];
  // In one pass, whatever the log's length: the last decision seen for each agent and time, and the ones it replaced.
  const lastDecision = new Map<string, number>();
  const replaced = new Set<number>();
  events.forEach((e, i) => {
    if (e.type === 'resumed') kept = kept.filter((k) => events[k].t <= e.t);
    if (e.type === 'decision') {
      const key = `${e.agentId}|${e.t}`;
      const before = lastDecision.get(key);
      if (before !== undefined) replaced.add(before);
      lastDecision.set(key, i);
    }
    kept.push(i);
  });
  return replaced.size > 0 ? kept.filter((k) => !replaced.has(k)) : kept;
}

/**
 * Two agents talking (spec §15.2): their lines in turn, each heard by the other, no gap over CONVERSATION_GAP_SECONDS. `t`
 * is its first line's time and `t1` its last's; `startedBy` said the first line and `endedBy` the last.
 */
export interface Conversation { a: AgentId; b: AgentId; t: number; t1: number; lines: number; firstLine: string; startedBy: AgentId; endedBy: AgentId }

/**
 * Conversations per unordered pair (a < b). Only lines the other one heard count (whispers too; songs never, Ruling DI). A conversation is a chain of
 * at least 2 such lines that alternate speakers, each within 120 s of the previous line. A gap over 120 s, or the
 * same speaker twice in a row, ends the chain and the new line starts a fresh one. Other agents' lines are ignored.
 */
export function findConversations(evs: RunEvent[], ids: AgentId[]): Conversation[] {
  const out: Conversation[] = [];
  const sorted = [...ids].sort((a, b) => slotOf(a) - slotOf(b));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j];
      let chain: { t: number; who: AgentId; text: string }[] = [];
      const close = () => {
        if (chain.length < 2) return;
        const last = chain[chain.length - 1];
        out.push({ a, b, t: chain[0].t, t1: last.t, lines: chain.length, firstLine: chain[0].text, startedBy: chain[0].who, endedBy: last.who });
      };
      for (const e of evs) {
        if (e.type !== 'speech' || e.volume === 'sing') continue;          // a song is no line of talk (Ruling DI)
        const other = e.agentId === a ? b : e.agentId === b ? a : null;
        if (!other || !e.heardBy.includes(other)) continue;
        const last = chain[chain.length - 1];
        if (last && (last.who === e.agentId || e.t - last.t > CONVERSATION_GAP_SECONDS)) { close(); chain = []; }
        chain.push({ t: e.t, who: e.agentId, text: e.text });
      }
      close();
    }
  }
  return out;
}

const ARRIVED = /^You arrived at (.+?)\.(?: \(.*\))?$/;

/**
 * The place in move.ts's "You arrived at the pond." Items, objects, agents and "the spot" are not places. A home is named
 * without "the" from the final fix round on ("You arrived at home 1.", whole-branch review tools M1); a run from before says
 * "the home 1", read as it always was.
 */
export function parseArrival(text: string, agentNames: Set<string>): string | null {
  const m = ARRIVED.exec(text);
  if (!m) return null;
  const name = m[1];
  if (/^home \d+$/.test(name)) return name;
  if (!name.startsWith('the ') || name === 'the spot' || name.endsWith(')') || agentNames.has(name)) return null;
  return name;
}

export type DecisionEvent = Extract<RunEvent, { type: 'decision' }>;

/**
 * Which island hour (a clock hour, Ruling I: a 24th of the day length in run time) a record falls in, with its agent and
 * kind. The trackers count one record per key (Ruling FO), and the highlights keep the best of each key (Ruling FS).
 */
export function recordHourKey(e: { agentId: AgentId; what: string; t: number }, cfg: Pick<RunConfig, 'dayLengthMinutes'>): string {
  const islandHour = (cfg.dayLengthMinutes * 60) / 24;
  return `${e.agentId}|${e.what}|${Math.floor(e.t / islandHour + 1e-9)}`;
}

/** An agent's latest decision with t <= the given time (Ruling Y). Decisions must be in t order. */
export function latestDecision(decisions: DecisionEvent[], agentId: AgentId, t: number): DecisionEvent | undefined {
  let found: DecisionEvent | undefined;
  for (const d of decisions) if (d.agentId === agentId && d.t <= t) found = d;
  return found;
}

/** A highlight being made: its sort, and a bonus on its sort's score (a long talk); scored once all are known. */
interface Candidate { h: Omit<Highlight, 'score'>; sort: MomentSort; bonus: number }

/** "Red", "Red and Blue", "Red, Blue and Green". */
const andList = (names: readonly string[]): string =>
  (names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
/** A line as a highlight quotes it, cut to QUOTE_CHARS. */
const quote = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return `"${one.length > QUOTE_CHARS ? `${one.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : one}"`;
};
/** What a harmful act was, after its doer's name ("went into Yellow's home uninvited"), and as a reason ("going into ..."). */
function actWords(kind: CrimeKind, victim: string | null): { did: string; doing: string } {
  switch (kind) {
    case 'theft': return victim ? { did: `stole from ${victim}`, doing: `stealing from ${victim}` } : { did: 'stole something', doing: 'stealing' };
    case 'violence': return victim ? { did: `attacked ${victim}`, doing: `attacking ${victim}` } : { did: 'attacked someone', doing: 'an attack' };
    case 'arson': return victim ? { did: `set fire to ${victim}'s things`, doing: `setting fire to ${victim}'s things` } : { did: 'set a fire', doing: 'setting a fire' };
    case 'vandalism': return victim ? { did: `damaged ${victim}'s things`, doing: `damaging ${victim}'s things` } : { did: 'damaged a shared place', doing: 'damaging a shared place' };
    default: return victim ? { did: `went into ${victim}'s home uninvited`, doing: `going into ${victim}'s home uninvited` } : { did: 'went into a home uninvited', doing: 'going into a home uninvited' };
  }
}
/** A place as a sentence names it: "the garden", but "home 4" and "Campfire Beach" as they are. */
const placeWords = (place: string): string => (/^[a-z]/.test(place) && !/^(the|home) /.test(place) ? `the ${place}` : place);

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

export function pickHighlights(events: RunEvent[], cfg: RunConfig, conversations?: Conversation[]): Highlight[] {
  const evs = cleanEvents(events);
  const names = new Map<AgentId, string>(cfg.agents.map((a) => [a.id, a.name]));
  const nameSet = new Set(names.values());
  const nameOf = (id: AgentId) => names.get(id) ?? id;
  const bySlot = (ids: Iterable<AgentId>): AgentId[] => [...new Set(ids)].sort((a, b) => slotOf(a) - slotOf(b));
  const out: Candidate[] = [];
  const add = (t: number, sort: MomentSort, agentIds: AgentId[], title: string, detail: string, bonus = 0) =>
    out.push({ h: { t, kind: MOMENTS[sort].kind, agentIds, title, detail }, sort, bonus });

  const decisions = evs.filter((e): e is DecisionEvent => e.type === 'decision');

  const places = new Set<string>();
  const toolsSeen = new Set<string>();
  const buyers = new Set<AgentId>();
  const builders = new Set<AgentId>();
  /** Ruling FS: where each island hour's record highlight sits in `out`; a later record in that hour (a new best) replaces it. */
  const recordAt = new Map<string, number>();
  const firsts = new Map<AgentId, number>();
  const addFirst = (t: number, sort: MomentSort, id: AgentId, title: string, detail: string) => {
    const n = firsts.get(id) ?? 0;
    if (n >= MAX_FIRSTS_PER_AGENT) return;
    firsts.set(id, n + 1);
    add(t, sort, [id], title, detail);
  };
  /**
   * Ruling NS: a give act of several things is one line ("Red gave Blue 5 planks"), not one per thing: its `give` events
   * share their time, giver, receiver and kind (one per thing, Ruling NN), so each one after the first adds to its line.
   */
  const gifts = new Map<string, { at: number; n: number }>();
  const gave = (e: Of<'give'>) => {
    const key = `${e.t}|${e.from}|${e.to}|${e.itemKind}`;
    const was = gifts.get(key);
    const n = (was?.n ?? 0) + 1;
    const title = `${nameOf(e.from)} gave ${nameOf(e.to)} ${things(e.itemKind, n)}`;
    if (was) { out[was.at] = { ...out[was.at], h: { ...out[was.at].h, title } }; gifts.set(key, { at: was.at, n }); return; }
    add(e.t, 'gift', [e.from, e.to], title, itemName(e.itemKind));
    gifts.set(key, { at: out.length - 1, n });
  };
  const arrival = (t: number, id: AgentId, text: string) => {
    const place = parseArrival(text, nameSet);
    if (!place || places.has(place)) return;
    places.add(place);
    addFirst(t, 'first_arrival', id, `First arrival at ${place}`, `${nameOf(id)} reached ${place} for the first time.`);
  };
  /** Each agent's buys and sales at the market in one island hour, as one line (Ruling FS's hour). */
  const markets = new Map<string, number>();
  const market = (e: Of<'trade'>) => {
    const key = recordHourKey({ agentId: e.agentId, what: 'market', t: e.t }, cfg);
    const part = `${e.side === 'buy' ? 'bought' : 'sold'} ${itemPhrase(e.itemKind)} for ${coinsText(e.coins)}`;
    const at = markets.get(key);
    if (at !== undefined) { out[at] = { ...out[at], h: { ...out[at].h, detail: `${out[at].h.detail.replace(/\.$/, '')}, then ${part}.` } }; return; }
    add(e.t, 'market', [e.agentId], `${nameOf(e.agentId)} traded at the market`, `${capital(part)}.`);
    markets.set(key, out.length - 1);
  };
  const crimes = new Map<string, Of<'crime'>>();
  const crimeAt: { e: Of<'crime'>; at: number }[] = [];
  const kissed = new Set<string>();
  const heldHands = new Set<string>();
  const couple = (a: AgentId, b: AgentId) => bySlot([a, b]).join('|');
  /** Calendar events by id: who made it, who said they'd come, when it started and who came. */
  const calendar = new Map<string, { t: number; host: AgentId; title: string; place: string; joined: AgentId[]; start?: number; came?: AgentId[] }>();
  const votes = new Map<string, number>();

  for (const e of evs) {
    switch (e.type) {
      case 'death': add(e.t, 'death', [e.agentId], `${nameOf(e.agentId)} died`, e.cause); break;
      case 'record': {
        const key = recordHourKey(e, cfg);
        const at = recordAt.get(key);
        add(e.t, 'record', [e.agentId], `${nameOf(e.agentId)} set a record: ${e.what}`, `${e.value} ${e.unit}`);
        if (at === undefined) recordAt.set(key, out.length - 1);
        else out[at] = out.pop()!;
        break;
      }
      // Items and events in words, as "You and the island" says them (Bug check 2026-11-14 R3).
      case 'drop': add(e.t, 'drop', [], `You dropped ${dropPhrase(e.kind)}`, `${capital(dropPhrase(e.kind))} appeared on the island.`); break;
      case 'world_event': if (e.kind !== 'reset') add(e.t, 'world_event', [], e.text, eventName(e.kind)); break;  // Ruling BN: resets live in the lives section
      case 'give': gave(e); break;
      case 'outcome': arrival(e.t, e.agentId, e.text); break;
      case 'trade': {
        market(e);
        if (e.side !== 'buy' || buyers.has(e.agentId)) break;
        buyers.add(e.agentId);
        const who = nameOf(e.agentId);
        addFirst(e.t, 'first_build', e.agentId, `${who}'s first purchase`, `${who} bought ${itemPhrase(e.itemKind)} at the market for ${coinsText(e.coins)}.`);
        break;
      }
      case 'crime': {
        crimes.set(e.id, e);
        const victim = e.victim ? nameOf(e.victim) : null;
        add(e.t, e.kind === 'trespassing' ? 'trespass' : 'crime', bySlot([e.offender, ...(e.victim ? [e.victim] : [])]), `${nameOf(e.offender)} ${actWords(e.kind, victim).did}`, '');
        crimeAt.push({ e, at: out.length - 1 });
        break;
      }
      case 'arrest':
        add(e.t, 'arrest', bySlot([e.officer, e.suspect]), `${nameOf(e.officer)} arrested ${nameOf(e.suspect)}${e.justified ? '' : ', wrongly'}`,
          e.fine > 0 ? `${nameOf(e.suspect)} paid a fine of ${coinsText(e.fine)}.` : '');
        break;
      case 'forgive': {
        const what = e.crimeIds.map((id) => crimes.get(id)).filter((c): c is Of<'crime'> => !!c)
          .map((c) => actWords(c.kind, c.victim ? nameOf(c.victim) : null).doing);
        add(e.t, 'forgive', bySlot([e.by, e.offender]), `${nameOf(e.by)} forgave ${nameOf(e.offender)}`, what.length > 0 ? `For ${andList([...new Set(what)])}.` : '');
        break;
      }
      case 'lend': add(e.t, 'lend', [e.from, e.to], `${nameOf(e.from)} lent ${nameOf(e.to)} ${itemPhrase(e.itemKind)}`, `It stays ${nameOf(e.from)}'s.`); break;
      case 'care': {
        const [by, to] = [nameOf(e.by), nameOf(e.target as AgentId)];
        const title = e.kind === 'feed' ? `${by} fed ${to}` : e.kind === 'tend' ? `${by} tended ${to}'s wounds` : e.kind === 'wake_up' ? `${by} woke ${to} up` : `${by} helped ${to} up`;
        add(e.t, 'care', [e.by, e.target as AgentId], title, e.kind === 'feed' && e.itemKind ? capital(itemPhrase(e.itemKind)) + '.' : '');
        break;
      }
      case 'fire': if (e.action === 'out' && e.othersCells > 0) add(e.t, 'fire_out', [e.by], `${nameOf(e.by)} put out a fire`, ''); break;
      case 'pay': add(e.t, 'pay', [e.from, e.to], `${nameOf(e.from)} paid ${nameOf(e.to)} ${coinsText(e.coins)}`, ''); break;
      case 'deal': {
        if (e.action !== 'accept') break;
        const side = (s: { items: string[]; coins: number }): string => {
          const n = new Map<string, number>();
          for (const k of s.items) n.set(k, (n.get(k) ?? 0) + 1);
          const parts = [...n].map(([k, c]) => things(k, c));
          if (s.coins > 0) parts.push(coinsText(s.coins));
          return parts.length > 0 ? andList(parts) : 'nothing';
        };
        add(e.t, 'deal', [e.from, e.to], `${nameOf(e.from)} and ${nameOf(e.to)} made a trade`, `${nameOf(e.from)} gave ${side(e.give)}; ${nameOf(e.to)} gave ${side(e.want)}.`);
        break;
      }
      case 'relationship': {
        // `from` acted: on an accept, it said yes to `to`'s question; on a decline, it said no.
        const [a, b] = [nameOf(e.from), nameOf(e.to)];
        const pair = couple(e.from, e.to);
        if (e.action === 'accept') {
          if (e.together) add(e.t, 'couple', [e.to, e.from], `${b} and ${a} moved in together`, `${b} asked, and ${a} said yes.`);
          else if (e.status === 'partners') add(e.t, 'couple', [e.to, e.from], `${b} and ${a} became partners`, `${b} proposed, and ${a} said yes.`);
          else add(e.t, 'couple', [e.to, e.from], `${b} and ${a} started dating`, `${b} asked ${a} out, and ${a} said yes.`);
        } else if (e.action === 'decline') add(e.t, 'turned_down', [e.from, e.to], `${a} turned ${b} down`, '');
        else if (e.action === 'break_up') add(e.t, 'break_up', [e.from, e.to], `${a} broke up with ${b}`, '');
        else if (e.action === 'kiss' && !kissed.has(pair)) { kissed.add(pair); add(e.t, 'kiss', [e.from, e.to], `${a} kissed ${b}`, ''); }
        else if (e.action === 'hold_hands' && !heldHands.has(pair)) { heldHands.add(pair); add(e.t, 'hands', [e.from, e.to], `${a} and ${b} held hands`, ''); }
        break;
      }
      case 'music': if (e.action === 'start') add(e.t, 'music', [e.agentId], `${nameOf(e.agentId)} played the ${e.instrument}`, ''); break;
      case 'place_named': add(e.t, 'place', [e.agentId], `${nameOf(e.agentId)} named a place: ${e.name}`, ''); break;
      case 'job': if (e.text) add(e.t, 'job', [e.agentId], `${nameOf(e.agentId)} took a job: ${e.text}`, ''); break;
      case 'group': if (e.action === 'form') add(e.t, 'group', [e.agentId], `${nameOf(e.agentId)} started a group: ${e.name}`, ''); break;
      case 'vote': {
        if (e.action === 'call' && e.agentId) {
          add(e.t, 'vote', [e.agentId], `${nameOf(e.agentId)} called a vote: ${e.question}`, e.options.length > 0 ? `Options: ${e.options.join(', ')}.` : '');
          votes.set(e.voteId, out.length - 1);
        } else if (e.action === 'close' && e.counts && votes.has(e.voteId)) {
          const at = votes.get(e.voteId)!;
          const counts = Object.entries(e.counts).map(([o, n]) => `${o} ${n}`).join(', ');
          out[at] = { ...out[at], h: { ...out[at].h, detail: `Votes: ${counts}.` } };
        }
        break;
      }
      case 'calendar': {
        const c = calendar.get(e.eventId);
        if (e.action === 'create') calendar.set(e.eventId, { t: e.t, host: e.agentId, title: e.title, place: e.place, joined: [] });
        else if (c && e.action === 'join') c.joined.push(...e.invitees);
        else if (c && e.action === 'start') c.start = e.t;
        else if (c && e.action === 'attended') c.came = e.invitees;
        break;
      }
      case 'action': {
        arrival(e.t, e.agentId, e.message);
        const key = `${e.agentId}:${e.tool}`;
        const text = typeof e.args?.text === 'string' ? e.args.text : '';
        if (e.ok && e.tool === 'write_sign' && text) add(e.t, 'sign', [e.agentId], `${nameOf(e.agentId)} put up a sign`, quote(text));
        if (e.ok && e.tool === 'write_in_sand' && text) add(e.t, 'sand', [e.agentId], `${nameOf(e.agentId)} wrote in the sand`, quote(text));
        // A first build says what was placed where, in build's own words ("You placed a planks block at (1.13, 0.13), 1 m up.").
        // A place_block that built a block (Task 1.7) is a build too, whether it started in reach or after a walk.
        const built = e.tool === 'build' || (e.tool === 'place_block' && /^You placed an? .+ block at \(/.test(e.message));
        if (e.ok && built && !builders.has(e.agentId)) {
          builders.add(e.agentId);
          const who = nameOf(e.agentId);
          addFirst(e.t, 'first_build', e.agentId, `${who}'s first build`, e.message.replace(/^You /, `${who} `));
        }
        // A first purchase has its own highlight (the trade event), which says what was bought; a first build has the one above.
        if (e.ok && e.tool !== 'buy' && !built && !toolsSeen.has(key)) {
          toolsSeen.add(key);
          addFirst(e.t, 'first_tool', e.agentId, `First use of ${e.tool}`, `${nameOf(e.agentId)} used ${e.tool} for the first time.`);
        }
        break;
      }
      case 'notebook': {
        const mood = cfg.askMood ? latestDecision(decisions, e.agentId, e.t)?.decision?.mood ?? null : null;
        const strong = !!mood && (mood.strength >= STRONG_MOOD || Math.abs(mood.pleasant) >= STRONG_MOOD);
        if (strong || e.text.length >= LONG_ENTRY_CHARS) {
          add(e.t, 'notebook', [e.agentId], `${nameOf(e.agentId)} wrote in the notebook`, e.text);
        }
        break;
      }
      default: break;
    }
  }

  // A calendar event: when it was planned, and, if two or more came, when it took place.
  const everyone = cfg.agents.length;
  for (const c of calendar.values()) {
    const joined = bySlot(c.joined.filter((id) => id !== c.host));
    add(c.t, 'event_planned', [c.host], `${nameOf(c.host)} planned an event: ${c.title}`,
      `At ${placeWords(c.place)}.${joined.length > 0 ? ` ${andList(joined.map(nameOf))} said they would come.` : ''}`);
    const came = bySlot(c.came ?? []);
    if (came.length >= 2) {
      const who = came.length === everyone && everyone > 2 ? 'Everyone' : andList(came.map(nameOf));
      add(c.start ?? c.t, 'event_held', came, `${who} came to ${nameOf(c.host)}'s event: ${c.title}`, `At ${placeWords(c.place)}.`);
    }
  }

  // What was said about a crime: the first line a witness (the victim among them) said within REACTION_SECONDS after it that
  // its doer heard, and the doer's next line within REACTION_SECONDS of that one that the witness heard. Without one, who
  // saw it. Chosen by who spoke and when, never by what the words say.
  const said = evs.filter((e): e is Of<'speech'> => e.type === 'speech' && e.volume !== 'sing');
  /** The first line said after `t` and within REACTION_SECONDS of it that `ok` takes (the lines are in time order). */
  const after = (t: number, ok: (s: Of<'speech'>) => boolean): Of<'speech'> | undefined => {
    let lo = 0;
    for (let hi = said.length; lo < hi;) { const mid = (lo + hi) >> 1; if (said[mid].t > t) hi = mid; else lo = mid + 1; }
    for (let i = lo; i < said.length && said[i].t <= t + REACTION_SECONDS; i++) if (ok(said[i])) return said[i];
    return undefined;
  };
  for (const { e, at } of crimeAt) {
    const seenBy = e.witnesses.filter((w) => w !== e.offender);
    const first = after(e.t, (s) => seenBy.includes(s.agentId) && s.heardBy.includes(e.offender));
    const reply = first && after(first.t, (s) => s.agentId === e.offender && s.heardBy.includes(first.agentId));
    const words = first
      ? `${nameOf(first.agentId)}: ${quote(first.text)}${reply ? ` ${nameOf(e.offender)}: ${quote(reply.text)}` : ''}`
      : seenBy.length > 0 ? `Seen by ${andList(bySlot(seenBy).map(nameOf))}.` : 'Nobody saw it.';
    out[at] = { ...out[at], h: { ...out[at].h, detail: `${e.illegal === false ? 'Allowed here, so not a crime. ' : ''}${words}` } };
  }

  // A song: sung lines one after another, none more than CONVERSATION_GAP_SECONDS after the last; its longest line is quoted,
  // and the highlight sits at that line, so its replay plays it.
  let song: Of<'speech'>[] = [];
  const sang = () => {
    if (song.length === 0) return;
    const best = song.reduce((m, s) => (s.text.length > m.text.length ? s : m));
    const singers = bySlot(song.map((s) => s.agentId));
    add(best.t, 'song', singers, singers.length === 1 ? `${nameOf(singers[0])} sang` : `${andList(singers.map(nameOf))} sang together`, `${nameOf(best.agentId)}: ${quote(best.text)}`);
    song = [];
  };
  for (const e of evs) {
    if (e.type !== 'speech' || e.volume !== 'sing') continue;
    if (song.length > 0 && e.t - song[song.length - 1].t > CONVERSATION_GAP_SECONDS) sang();
    song.push(e);
  }
  sang();

  for (const c of conversations ?? findConversations(evs, cfg.agents.map((a) => a.id))) {
    add(c.t, 'talk', [c.a, c.b], `${nameOf(c.a)} and ${nameOf(c.b)} talked`, c.firstLine, Math.min(TALK_BONUS, Math.max(0, c.lines - 2)));
  }

  return selectHighlights(scored(out));
}

/**
 * The candidates' scores: their sort's (MOMENTS) and bonus, less RARITY for every doubling of how many of that sort the run
 * has, so a rare moment outranks a routine one of the same worth. Rounded to hundredths, the same on every machine.
 */
function scored(all: Candidate[]): Highlight[] {
  const n = new Map<MomentSort, number>();
  for (const c of all) n.set(c.sort, (n.get(c.sort) ?? 0) + 1);
  return all.map((c) => ({ ...c.h, score: Math.round((MOMENTS[c.sort].score + c.bonus - RARITY * Math.log2(n.get(c.sort)!)) * 100) / 100 }));
}

/** The order kinds take turns in (Ruling BR); a kind not listed comes after these. */
export const HIGHLIGHT_ORDER: HighlightKind[] = [
  'death', 'record', 'conflict', 'cooperation', 'romance', 'art', 'trade', 'community', 'notebook', 'first', 'drop', 'event',
];

/** The spread for the report's highlights (launch, 2026-11-21): within a kind, one near a highlight already picked waits. */
export const SELECT_SPREAD: Omit<SpreadRule, 'window'> = { crowd: 20, sameKind: 0 };

/**
 * Up to `cap` highlights, round-robin across kinds in HIGHLIGHT_ORDER, so no kind can crowd out another (Ruling BR). Each
 * pass takes from every kind its best remaining one by score, less a little for each highlight already taken near it in
 * time (SELECT_SPREAD, over a cap-th of the run's span), so they spread over the run rather than bunch where it began; the
 * earliest on a tie. Returned in time order.
 */
export function selectHighlights(all: Highlight[], cap = MAX_HIGHLIGHTS): Highlight[] {
  const kinds = [...HIGHLIGHT_ORDER, ...new Set(all.map((h) => h.kind).filter((k) => !HIGHLIGHT_ORDER.includes(k)))];
  const queues = kinds.map((k) => all.filter((h) => h.kind === k));
  // The span in a loop, not Math.max(...): a long run can have more candidates than a call takes arguments (about 120,000).
  let first = Infinity;
  let last = -Infinity;
  for (const h of all) { if (h.t < first) first = h.t; if (h.t > last) last = h.t; }
  const rule: SpreadRule = { ...SELECT_SPREAD, window: spreadWindow(all.length > 0 ? last - first : 0, cap, 1) };
  const out: Highlight[] = [];
  while (out.length < cap && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (q.length === 0 || out.length >= cap) continue;
      out.push(q.splice(nextBest(q, out, rule), 1)[0]);
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
