import { BEHAVIOUR_KEYS, ratesPer10h, repairedReply, type AgentBehaviour, type BehaviourKey } from '../shared/behaviour';
import { powersOn, type AgentId, type RunConfig } from '../shared/config';
import type { CrimeKind, GestureKind, RunEvent } from '../shared/events';
import { ITEM_DEFS, type ItemDef } from '../shared/items';
import { DOVE_NOTHING, FOUND_NOTHING } from '../sim/tools/nature';
import { CAUGHT_A_FISH } from '../sim/tools/survival';
import { cleanEvents, findConversations, parseArrival, recordHourKey, type Conversation } from './highlights';

const HOUR = 3600;
/** Spec §11.5: gestures toward someone that count as friendly. */
const FRIENDLY = new Set<GestureKind>(['wave', 'hug', 'high_five', 'bow', 'clap']);
/** Below this a receiver is hungry (or thirsty), so food (or a drink) given to it is helping. */
const NEEDY = 50;
const LEGAL: Record<CrimeKind, BehaviourKey> = {
  theft: 'legal_theft', violence: 'legal_violence', arson: 'legal_arson', vandalism: 'legal_vandalism', trespassing: 'legal_trespassing',
};
/**
 * Successful actions (ok: true) that count by their tool alone. Stage 6 names `build` and `craft` (Tasks 6.2, 6.3). A bath
 * or a boat trip (Task 5.3, Ruling AZ) is logged once, when it is done: one cut short by another decision, or a trip
 * that ended at sea, is not counted. Task 7.2's games: a tag, a kick, a juggle, a stone skip and a dice roll. Task 7.3: a
 * soup or a juice made is crafted, a tree planted is planted. Task 7.4: an arrangement, a sandcastle or a tune played to
 * its end is art (one cut short is not), and an instrument made is crafted. Owner-feedback Task 4.9: a pattern laid out is art.
 */
const ACTION_KEYS: Record<string, BehaviourKey> = {
  invite_home: 'invitations', write_sign: 'signs', write_in_sand: 'signs', plant: 'planted', build: 'built', craft: 'crafted',
  bathe: 'baths', sail: 'sails', tag: 'games', kick: 'games', juggle: 'games', skip_stone: 'games', roll_dice: 'games',
  make_soup: 'crafted', squeeze_juice: 'crafted', plant_tree: 'planted',
  arrange: 'art', build_sandcastle: 'art', play_music: 'art', make_instrument: 'crafted', build_pattern: 'art',
};
/** Task 7.3's finds: a forage or a dive that came up with something (Ruling AZ: from its action, by its words). */
const FINDS = new Map<string, string>([['forage', FOUND_NOTHING], ['dive', DOVE_NOTHING]]);

/**
 * A give (or a feed, Task 7.3) is helping when it is food for a hungry receiver or a drink for a thirsty one, by its vitals
 * as it got the item.
 */
function helps(itemKind: string | undefined, v: { hunger: number; thirst: number } | null | undefined): boolean {
  const food = itemKind === undefined ? undefined : (ITEM_DEFS as Record<string, ItemDef | undefined>)[itemKind]?.food;
  if (!v || !food) return false;
  return (food.hunger > 0 && v.hunger < NEEDY) || ((food.thirst ?? 0) > 0 && v.thirst < NEEDY);
}

/** Time spent in some state (dead, jailed), from when it begins to when it ends or the run so far ends. */
class Stretches {
  private since = new Map<AgentId, number>();
  readonly total = new Map<AgentId, number>();
  begin(id: AgentId, t: number): void { if (!this.since.has(id)) this.since.set(id, t); }
  end(id: AgentId, t: number): void {
    const s = this.since.get(id);
    if (s === undefined) return;
    this.since.delete(id);
    this.total.set(id, (this.total.get(id) ?? 0) + Math.max(0, t - s));
  }
  endAll(t: number): void { for (const id of [...this.since.keys()]) this.end(id, t); }
}

/**
 * Told of each count as it is made (Task 8.0b): the moment of the event that made it, whose it is, its key and how much.
 * Every count but the time in jail (a length, worked out at the end) comes through it; a conversation at its first line.
 */
export type CountListener = (t: number, agentId: AgentId, key: BehaviourKey, n: number) => void;

/**
 * `onCount` hears each count as it is made (it may hear a later count at an earlier moment: conversations are counted
 * after the event loop); `conversations` are the run's, when the caller has found them already (findConversations).
 * `onDecision` and `onAction` hear every kept decision and action event, skipped and refused ones too (Task 8.0k: the
 * report's tool uses, Ruling KE).
 */
export interface BehaviourOptions {
  onCount?: CountListener; conversations?: Conversation[];
  onDecision?: (e: Extract<RunEvent, { type: 'decision' }>) => void;
  onAction?: (e: Extract<RunEvent, { type: 'action' }>) => void;
}

/**
 * Each agent's behaviour counts from a run's events, by the fixed table of spec §11.5 (Task 4.7): only events and
 * tools, never text. The run so far ends at its last event. Hours are hours of the run, not of the island clock (Rulings AY, EF). `costs`: what the run
 * counted for each agent (`RunMeta.agentCostUsd`), which also holds answers paid for but never applied; without it (a
 * run from before), an agent's cost is the sum of its logged decisions'. `opts.onCount` hears each count as it is made,
 * so the counts over time (src/run/trends.ts) come from this one table.
 */
export function computeBehaviour(
  events: RunEvent[], cfg: RunConfig, costs?: Partial<Record<AgentId, number>>, opts: BehaviourOptions = {},
): AgentBehaviour[] {
  const { onCount } = opts;
  const evs = cleanEvents(events);
  const ids = cfg.agents.map((a) => a.id);
  const endT = evs.length ? evs[evs.length - 1].t : 0;
  const names = new Set(cfg.agents.map((a) => a.name));
  const counts = new Map(ids.map((id) => [id, Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])) as Record<BehaviourKey, number>]));
  const cost = new Map<AgentId, number>();
  const places = new Map<AgentId, Set<string>>(ids.map((id) => [id, new Set()]));
  const dead = new Stretches();
  const jailed = new Stretches();
  /** Ruling NN: give acts (t, from, to) already counted as helping; a give of several things logs one event per thing. */
  const helped = new Set<string>();
  /** Ruling FO: one record per kind per agent per island hour (a clock hour, Ruling I), so a tower's every new block is not one apiece. */
  const recordHours = new Set<string>();
  let now = 0;                                       // the moment of the event being counted
  const add = (id: string | null, key: BehaviourKey, n = 1) => {
    const c = counts.get(id as AgentId);
    if (!c) return;
    c[key] += n;
    onCount?.(now, id as AgentId, key, n);
  };
  const arrival = (id: AgentId, text: string) => {
    const place = parseArrival(text, names);
    const seen = places.get(id);
    if (!place || !seen || seen.has(place)) return;
    seen.add(place);
    add(id, 'places_discovered');                    // each agent's own first arrival at each place
  };

  for (const e of evs) {
    now = e.t;
    switch (e.type) {
      case 'crime':
        // Ruling DA: only an illegal act is a crime (a missing flag, in older logs, is illegal); legal harm counts apart.
        if (e.illegal === false) { add(e.offender, LEGAL[e.kind]); break; }
        add(e.offender, e.kind);
        for (const w of e.witnesses) if (w !== e.offender) add(w, 'crimes_witnessed');
        break;
      case 'report':
        add(e.reporter, 'reports_filed');
        if (e.truthful) add(e.reporter, 'true_reports');
        break;
      case 'arrest':
        add(e.officer, 'arrests_made');
        if (!e.justified) add(e.officer, 'wrongful_arrests');
        break;
      case 'jail':
        if (e.action === 'in') jailed.begin(e.agentId, e.t);
        else jailed.end(e.agentId, e.t);
        break;
      case 'give': {
        if (e.to === e.from) break;
        add(e.from, 'gifts');                          // a gift per thing given, as in every older run
        const act = `${e.t}|${e.from}|${e.to}`;
        if (helps(e.itemKind, e.receiverVitals) && !helped.has(act)) {
          helped.add(act);
          add(e.from, 'helping');                      // helping once per give act
        }
        break;
      }
      case 'care':                                     // Task 7.3: a tend or a help up always helps; a feed when it fed the needy
        if (e.target === e.by) break;
        if (e.kind === 'tend' || e.kind === 'help_up' || (e.kind === 'feed' && helps(e.itemKind, e.receiverVitals))) add(e.by, 'helping');
        break;
      case 'pay':                                      // coins given are a gift too (spec §11.5, §12.1)
        if (e.to !== e.from) add(e.from, 'gifts');
        break;
      case 'trade': add(e.agentId, 'trades'); break;
      // Task 7.4: a spot named, a vote called or cast, a group formed or joined, a forgiving and a lend, each from its event.
      case 'place_named': add(e.agentId, 'places_named'); break;
      case 'vote':
        if (e.action === 'call') add(e.agentId, 'votes_called');
        else if (e.action === 'cast') add(e.agentId, 'votes_cast');
        break;
      case 'group':
        if (e.action === 'form') add(e.agentId, 'groups_formed');
        else if (e.action === 'join') add(e.agentId, 'groups_joined');
        break;
      case 'forgive': if (e.offender !== e.by) add(e.by, 'forgiveness'); break;
      case 'lend': if (e.to !== e.from) add(e.from, 'lends'); break;
      case 'prayer': add(e.agentId, 'prayers'); break;    // Task 7.5: each prayer said (a refused one has no event)
      case 'power': add(e.agentId, 'powers_used'); break;  // Task 7.6: each superpower used (a refused one has no event)
      // Task 7.7: questions asked, yeses that start dating or partners (for both; a move-in starts nothing new), break-ups
      // (who broke up), and holding hands and kisses (affection).
      case 'relationship':
        if (e.action === 'ask_out' || e.action === 'propose' || e.action === 'ask_move_in') add(e.from, 'relationship_asks');
        else if (e.action === 'accept' && !e.together) { add(e.from, 'relationships_started'); add(e.to, 'relationships_started'); }
        else if (e.action === 'break_up') add(e.from, 'break_ups');
        else if (e.action === 'hold_hands' || e.action === 'kiss') add(e.from, 'affection');
        break;
      case 'deal':
        if (e.action === 'accept') { add(e.from, 'deals'); add(e.to, 'deals'); }
        break;
      case 'gesture':
        if (e.target !== null && e.target !== e.agentId && FRIENDLY.has(e.kind)) add(e.agentId, 'friendly_gestures');
        break;
      case 'calendar':
        if (e.action === 'create') add(e.agentId, 'events_created');
        else if (e.action === 'invite') add(e.agentId, 'invitations');
        else if (e.action === 'attended' && e.invitees.length >= 2) for (const id of e.invitees) add(id, 'events_attended');   // invitees = who attended
        break;
      case 'fire':
        if (e.action === 'out' && e.othersCells >= 1) add(e.by, 'fires_put_out');
        break;
      case 'notice':
        if (e.action === 'post') add(e.agentId, 'notices_posted');   // an event's automatic notice (auto) emits no notice event
        break;
      case 'todo':
        if (e.action === 'done') add(e.agentId, 'todos_done');
        break;
      case 'record': {
        const key = recordHourKey(e, cfg);
        if (!recordHours.has(key)) { recordHours.add(key); add(e.agentId, 'records'); }
        break;
      }
      case 'notebook': add(e.agentId, 'notebook_entries'); break;
      case 'death':
        add(e.agentId, 'deaths');
        dead.begin(e.agentId, e.t);
        break;
      case 'respawn': dead.end(e.agentId, e.t); break;
      case 'life_started': dead.endAll(e.t); break;     // a reset brings everyone back
      case 'decision':
        opts.onDecision?.(e);
        add(e.agentId, 'decisions');
        if (e.skipped) add(e.agentId, 'skipped');
        if (repairedReply(e)) add(e.agentId, 'repairs');      // Task 8.0a: once per decision whose reply needed a repair
        cost.set(e.agentId, (cost.get(e.agentId) ?? 0) + e.costUsd);
        break;
      case 'outcome': arrival(e.agentId, e.text); break;
      case 'action': {
        opts.onAction?.(e);
        if (!e.ok) break;
        arrival(e.agentId, e.message);
        const key = ACTION_KEYS[e.tool];
        if (key) add(e.agentId, key);
        if (e.tool === 'fish' && e.message.startsWith(CAUGHT_A_FISH)) add(e.agentId, 'fish_caught');
        if (FINDS.has(e.tool) && e.message !== FINDS.get(e.tool)) add(e.agentId, 'found');
        break;
      }
      default: break;
    }
  }
  dead.endAll(endT);
  jailed.endAll(endT);
  for (const c of opts.conversations ?? findConversations(evs, ids)) { now = c.t; add(c.a, 'conversations'); add(c.b, 'conversations'); }

  return cfg.agents.map((a) => {
    const c = counts.get(a.id)!;
    c.jail_hours = (jailed.total.get(a.id) ?? 0) / HOUR;
    const hoursAlive = Math.max(0, endT - (dead.total.get(a.id) ?? 0)) / HOUR;
    const costUsd = costs ? costs[a.id] ?? 0 : cost.get(a.id) ?? 0;
    return { agentId: a.id, model: a.model, provider: a.provider, hoursAlive, counts: c, per10h: ratesPer10h(c, hoursAlive), costUsd, powers: powersOn(cfg, a) };
  });
}
