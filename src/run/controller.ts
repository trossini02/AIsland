import { AgentMind, nextMessages, type MindState } from '../agents/mind';
import { Notebook } from '../agents/notebook';
import { decisionSchema, noteKey } from '../agents/decision';
import { endOfDayRefusal, endOfDayTools } from '../agents/endOfDay';
import { newLifeOpening } from '../agents/lifeText';
import { systemPromptFor } from '../agents/prompt';
import type { Provider } from '../agents/providers/types';
import { runSeedOf, type AgentConfig, type AgentId, type RunConfig } from '../shared/config';
import { goalDef, goalText } from '../shared/goals';
import type { AgentBody, ItemKind } from '../shared/entities';
import type { EndReason, Frame, FrameAct, PauseReason, RunEvent, RunEventBody, RunMeta } from '../shared/events';
import { FX_EVENTS, fxFrom } from '../shared/fx';
import type { CallPurpose, CallRecord } from '../shared/calls';
import { agentTools, noteTools } from './toolsFile';
import { dist2, type Pos } from '../shared/geometry';
import type { InboxItem } from '../shared/ipc';
import type { FeedItem, LiveAgent, LiveBodyState, LiveNotice, LiveState } from '../shared/live';
import { ActionQueue, isCutShort, isStunned } from '../sim/actionQueue';
import { stepBoats } from '../sim/boats';
import { crossed } from '../sim/clock';
import { Cooldowns } from '../sim/cooldowns';
import { FlightTracker, type FlightState } from '../sim/flights';
import { frameAct } from '../sim/frameAnim';
import { FlowerRegrowth } from '../sim/flowers';
import { stepGrowth } from '../sim/growth';
import { Hearing } from '../sim/hearing';
import { Deals } from '../sim/deals';
import { Groups } from '../sim/groups';
import { Music } from '../sim/music';
import { NamedPlaces } from '../sim/namedPlaces';
import { Votes } from '../sim/votes';
import { CrimeBook } from '../sim/law/crimes';
import { FIRE, Fire, TOO_HOT, burnAgents, burnedLine } from '../sim/law/fire';
import { Homes } from '../sim/law/homes';
import { Police, inJail, policeRun } from '../sim/law/police';
import { NoticeBoard } from '../sim/noticeBoard';
import { OwnerChannel, PRIVATE_LINE, SKY_LINE, cleanOwnerText } from '../sim/owner';
import { GoalTracker, type GoalTrackerState } from '../sim/goals';
import { Plans } from '../sim/plans';
import { Powers } from '../sim/powers';
import { radioLinked } from '../sim/radio';
import { Relationships } from '../sim/relationships';
import { dropPhrase } from '../shared/items';
import { Sightings } from '../sim/sightings';
import { People, PEOPLE_SWEEP_S } from '../sim/people';
import { Tag, type TagState } from '../sim/tag';
import { NavGrid } from '../sim/nav';
import { Rng } from '../sim/rng';
import { samplingFor } from '../shared/sampling';
import { separateAgents } from '../sim/separation';
import { toolsFor } from '../sim/tools';
import { mineAt } from '../sim/tools/craft';
import { blockWords } from '../sim/tools/dayPlan';
import { resumeMusic, stepArt } from '../sim/tools/art';
import { settleClimbers } from '../sim/tools/nature';
import { moneyRun } from '../sim/tools/money';
import { resumeSail } from '../sim/tools/places';
import { RecordBook } from '../sim/tools/registry';
import { World, withoutDerived, type WorldDelta } from '../sim/world';
import { generateWorld } from '../sim/worldgen';
import { DT, type Driver } from './drivers';
import { RESPAWN_DELAY, killAgent, stepDeaths } from '../sim/death';
import { nearOthers, needsOn, noteNeeds, stepNeeds } from '../sim/needs';
import { isEmptyNotice, stepVitals, vitalBands, vitalNumbers } from '../sim/vitals';
import { sightOf } from '../sim/sight';
import { zombieHit } from '../sim/tools/combat';
import { ZombieDirector } from '../sim/zombies';
import { comebackPlace } from '../sim/shelter';
import { DailyEvents } from '../sim/dailyEvents';
import { refreshRooms, stepDoors } from '../sim/doors';
import { dropItem } from '../sim/drops';
import { stepTorches } from '../sim/tools/fire';
import { fallLine } from '../sim/movement';
import { resumeSleep, sleepPlaceWords, stepSleep, vitalMods, wake, wakeIfWeak } from '../sim/tools/survival';
import { cleanEvents } from './highlights';
import { NOT_READY, PRICE_UNKNOWN_NOT_ASKED, nextTurn, runInterviews, unaskedEvents, type InterviewSubject } from './interview';
import { FailStreaks } from './failStreaks';
import { StuckWatch } from '../sim/rescue';
import { islandSwap, performReset, resetDue } from './lives';
import { type AgentRun, type RoundEntry, FATAL_PAUSE, ask, dayStartOf, fatalOfEntries, feedOf, observationOf, startTurn } from './rounds';
import { SmarterRun, smarterRun, type SmarterState } from './smarter';
import { type Snapshot, restoreWorld, takeSnapshot } from './snapshot';
import { testRunsEpoch } from './testRuns';
import { TICK_FAILED, type RunStore } from './store';
import { REACTION_DELAY, TurnSchedule, hasNews, inEarshot, isDormant, toApply, type AskMark, type TurnsState } from './turns';

export { DT, type Driver, FastDriver, RealtimeDriver } from './drivers';
export { REACTION_DELAY };
export const EVERYONE_GONE = 'Everyone is gone.';
export const SNAPSHOT_EVERY = 300, FRAME_PERSIST_EVERY = 0.5, FRAME_PUSH_EVERY = 0.2;
/**
 * The night skip (Task 2.7): a tick runs at most this many steps and this much real time (ms) while the night passes, so a
 * 1440-minute day's night never freezes the app; frames are stored every FRAME_PERSIST_SKIP island seconds meanwhile.
 */
export const SKIP_STEPS_MAX = 3000, SKIP_BUDGET_MS = 40, FRAME_PERSIST_SKIP = 5;

const FLUSH_EVERY = 1;
const LIVE_MIN_MS = 500;            // live pushes at most 2 per real second, unless something changed
const EPS = 1e-6;
const LIMIT_EPS = 1e-9;             // sums of cents drift: ten $0.10 calls add up to 0.9999999999999999
/** Said after a drop or a message while paused that couldn't be saved (review M1): plain words, never the raw error. */
const UNSAVED = ", but the run couldn't be saved: if AIsland closes now, it may be gone (details are in the log).";
const DIED_BEFORE_ANSWER = 'The agent died before its answer could be used.';
/** What the interview's true answers are read from (Task 8.0f): `resumed` too, so an abandoned stretch is left out (Ruling Z). */
const INTERVIEW_READS = ['life_started', 'resumed', 'decision', 'action', 'give', 'pay', 'deal', 'crime', 'care', 'calendar'] as const;

/** What a pause says when the caller gives no message. */
export const PAUSE_MESSAGES: Record<PauseReason, string> = {
  user: 'You paused the run.',
  spending_limit: 'The spending limit was reached.',
  credits: FATAL_PAUSE.credits,
  auth: FATAL_PAUSE.auth,
  crash_resume: 'AIsland closed while this run was going. Resume it to continue.',
  provider_down: "The AI service isn't reachable. Check the connection, then resume.",
  cost_unknown: 'The cost of the last answer is unknown, so the run paused to protect your spending limit.',
};

export type ControllerEvent =
  | { type: 'live'; state: LiveState } | { type: 'frame'; frame: Frame } | { type: 'delta'; delta: WorldDelta } | { type: 'feed'; item: FeedItem };

export interface ControllerDeps {
  store: RunStore; providerFor: (a: AgentConfig) => Provider; driver: Driver; snapshot?: Snapshot | null;
  sleep?: (ms: number) => Promise<void>; lengthSecondsOverride?: number; estimateMidUsd?: number | null; realNow?: () => number;
  /** Called with the agent's name each time one prays (Task 7.5): the main process may show a system notification. */
  onPrayer?: (agentName: string) => void;
  /** Whether a paid model's price is unknown now (Ruling KM): under a limit, such an agent is never asked at the end. */
  priceUnknown?: (agent: AgentConfig) => boolean;
}

/** What a snapshot's `extra` holds for the controller. */
interface ControllerExtra {
  flights: FlightState; records: Record<string, Record<string, number>>; results: Record<string, string[]>;
  hearing: Record<string, string[]>; sightings: Record<string, string[]>;
  board: unknown; plans: unknown; lastResetT: number;
  /**
   * Each agent's next turn (Task 2.3); a decision not applied yet is saved as its own turn's time, so a resume asks it
   * again. With them, each agent's last applied ask, who was told something and whose call failed since its turn (Task
   * 2.4, Ruling LZ), and the night of each agent's last end-of-day turn (Task 2.6). A snapshot from before has none: its
   * turns start afresh at its time.
   */
  turns?: TurnsState;
  /** The crime book (Task 3.4); a snapshot from before it has none. */
  crimes: unknown;
  /** Who is dead, since when (island seconds) and why: a resumed run respawns them on schedule. */
  deaths: Record<string, { since: number; cause: string }>;
  /** The night's zombies (Task 3.5); a snapshot from before them has none. */
  zombies: unknown;
  /** Today's events, the active ones and the next schedule (Task 3.6); a snapshot from before them has none. */
  events: unknown;
  /** The homes: owners, invitations, who is inside and the trespass cooldowns (Task 4.3); a snapshot from before them has none. */
  homes: unknown;
  /** The burning cells and their fires (Task 4.5); a snapshot from before fire has none. */
  fire: unknown;
  /** Health each agent lost to fire since its last decision, not yet told; a snapshot from before has none. */
  burns?: Record<string, number>;
  /** The police's reports and prisoners (Task 4.6), in police runs; a snapshot from before has none. */
  police?: unknown;
  /** The open trade offers (Task 5.2a), in runs with money between agents; a snapshot from before has none. */
  deals?: unknown;
  /** Who is "it" in a game of tag (Task 7.2), or null; a snapshot from before has none. */
  tag?: TagState | null;
  /** Tend's and forage's limits (Task 7.3); a snapshot from before has none. */
  cooldowns?: unknown;
  /** When each agent last spoke out loud, for listen (Task 7.3); a snapshot from before has none. */
  spoke?: Record<string, number>;
  /** The votes, the groups, the spots agents named (Ruling DJ) and who is playing music (Task 7.4); a snapshot from before has none. */
  votes?: unknown;
  groups?: unknown;
  namedPlaces?: unknown;
  music?: unknown;
  /** The prayers, the prayer limits and the owner's lines not yet delivered (Task 7.5); a snapshot from before has none. */
  owner?: unknown;
  /** The superpowers' rests and the sways on agents' moods (Task 7.6); a snapshot from before has none. */
  powers?: unknown;
  /** The thought of each agent's latest decision, which read_mind hears (Task 7.6); a snapshot from before has none. */
  thoughts?: Record<string, string>;
  /** The couples, who lives with whom, and the open questions (Task 7.7); a snapshot from before has none. */
  relationships?: unknown;
  /** Smarter agents (Task 8.0h): memories, Thoughts pages and the day plans; only with it on. */
  smarter?: SmarterState;
  /** The shared goal's try in this life (Task 8.0i, Ruling IO): its counts and whether it is reached; only with a goal. */
  goal?: GoalTrackerState;
  /** The flowers picked, waiting to grow back (Task 1.6); a snapshot from before has none. */
  flowers?: unknown;
  /** Where and when each agent last saw each other one (Task 4.3); a snapshot from before has none: nobody seen yet. */
  people?: unknown;
}


const usd = (n: number): string =>
  `$${Math.abs(n * 100 - Math.round(n * 100)) < EPS ? n.toFixed(2) : String(Number(n.toFixed(4)))}`;

/** A live card's `holding`, only while the agent holds someone's hand (Task 8.0c): absent otherwise, as older cards had it. */
const holdingOf = (id: AgentId | null): { holding?: AgentId } => (id ? { holding: id } : {});
const fireChanged = (d: WorldDelta): boolean => d.fires.started.length > 0 || d.fires.ended.length > 0;
const isEmpty = (d: WorldDelta): boolean =>
  !d.blocks.length && !d.itemsAdded.length && !d.itemsRemoved.length && !d.objectsChanged.length && !d.objectsRemoved.length && !fireChanged(d);

/**
 * Builds frames that carry only the items that moved since this builder's previous frame. One built `withHeld` (the saved
 * frames', Task 5.3) also says what agents hold: every agent in its first frame and its first after `listAllHeld`, then
 * only those whose things (ids, in order) changed since its previous frame.
 */
class FrameBuilder {
  private last = new Map<string, string>();
  /** What each agent held at this builder's previous frame (item ids, in order); empty: its next frame lists everyone. */
  private lastHeld = new Map<AgentId, string>();

  constructor(private readonly withHeld = false) {}

  /** The next frame lists every agent's hands, empty ones too (after a snapshot, so each replay window starts full). */
  listAllHeld(): void { this.lastHeld.clear(); }

  make(w: World, zombies: ZombieDirector, act: (a: AgentBody) => FrameAct | null): Frame {
    const r = (n: number) => Math.round(n * 100) / 100;
    const items: Frame['items'] = [];
    for (const it of w.items.values()) {
      const at: Frame['items'][number] = [it.id, r(it.pos.x), r(it.pos.y), r(it.pos.h)];
      const key = at.slice(1).join(',');
      if (this.last.get(it.id) === key) continue;
      this.last.set(it.id, key);
      items.push(at);
    }
    for (const id of this.last.keys()) if (!w.items.has(id)) this.last.delete(id);
    const agents = [...w.agents.values()].map((a): Frame['agents'][number] => {
      const row: Frame['agents'][number] = [a.id, r(a.pos.x), r(a.pos.y), r(a.pos.h), r(a.facing), a.anim];
      const what = act(a);
      if (what) row.push(what);                         // the 7th element is left out when null (Task 5.2)
      return row;
    });
    const out: Frame = { t: w.t, agents, items };
    if (zombies.zombies.size) out.zombies = zombies.list().map((z): [string, number, number, number] => [z.id, r(z.pos.x), r(z.pos.y), r(z.pos.h)]);
    if (this.withHeld) {
      const held = this.heldChanges(w);
      if (held.length) out.held = held;
    }
    return out;
  }

  private heldChanges(w: World): NonNullable<Frame['held']> {
    const out: NonNullable<Frame['held']> = [];
    for (const a of w.agents.values()) {
      const key = a.inventory.join(',');
      if (this.lastHeld.get(a.id) === key) continue;
      this.lastHeld.set(a.id, key);
      out.push([a.id, a.inventory.flatMap((id): [string, string][] => { const it = w.items.get(id); return it ? [[id, it.kind]] : []; })]);
    }
    return out;
  }
}

/**
 * Runs one island, where every model gets the same turns: each agent thinks every pace seconds at its own phase (R-OF7,
 * Task 2.3). Its decision applies 5 s after it was asked, or earlier, just before an agent within earshot looks, so a
 * reply never crosses a question. Island time stops whenever a decision that must apply has no answer yet.
 */
export class RunController {
  readonly notebooks = new Map<AgentId, Notebook>();
  /** The island now: a reset to a new island replaces it, and the walk map with it. */
  private island: World;
  private nav: NavGrid;
  private readonly agents: AgentRun[] = [];
  private readonly rng: Rng;
  private readonly records = new RecordBook();
  private readonly flights = new FlightTracker();
  private readonly hearing = new Hearing();
  private readonly sightings = new Sightings();
  /** Each agent's own sightings of the others (Task 4.3), swept every island second. A snapshot keeps them; a reset forgets them. */
  private readonly people = new People();
  private readonly board = new NoticeBoard();
  private readonly plans = new Plans();
  /** Kept for the whole run: a reset does not wipe it, and crime ids keep counting (the law remembers). */
  private readonly crimes: CrimeBook;
  /**
   * The Big island's homes. Owners come from the agents' slots; a reset withdraws the invitations (Ruling AI). Who lives in
   * whose home besides its owner comes from the relationships (Task 7.7).
   */
  private readonly homes = new Homes(this.sightings, (owner) => this.relationships.residentOf(owner));
  /** The night's zombies. A reset clears them; a snapshot keeps them. */
  private readonly zombies: ZombieDirector;
  /** One random event per island day. A reset to a new island clears the active ones; a kept island keeps them. */
  private readonly daily: DailyEvents;
  /** The island's fires (Task 4.5). Rain and a reset put them all out; a snapshot keeps them. */
  private readonly fire: Fire;
  /** Health each agent lost to fire since its last decision: told as one summed line when it next decides. */
  private readonly burns = new Map<AgentId, number>();
  /** The police (Task 4.6), only in a police run with more than one agent. Reports are kept for the run; a reset frees everyone. */
  private readonly police: Police | null;
  /** The open trade offers (Task 5.2a), only with Money on and more than one agent. A snapshot keeps them; a reset clears them. */
  private readonly deals: Deals | null;
  /** The game of tag (Task 7.2): who is "it". A snapshot keeps it; a reset ends the game (Ruling AI). */
  private readonly tag = new Tag();
  /** What may be done only so often (Task 7.3): tending each other agent, forage finds. A snapshot keeps it; a reset clears it. */
  private readonly cooldowns = new Cooldowns();
  /** The flowers picked, waiting to grow back a day later (Task 1.6). A snapshot keeps them; a reset to a new island drops them. */
  private readonly flowers = new FlowerRegrowth();
  /** The votes (Task 7.4), closed by the run on time. A snapshot keeps them; a reset drops them (Ruling AI). */
  private readonly votes = new Votes();
  /** The groups (Task 7.4). A snapshot keeps them; a reset ends them (Ruling AI). */
  private readonly groups = new Groups();
  /** The spots agents named (Task 7.4): saved apart from the island's places (Ruling DJ); kept by a reset only with the island. */
  private readonly namedPlaces = new NamedPlaces();
  /** Who is playing music (Task 7.4). A snapshot keeps it, and a resumed run plays on; a reset stops it. */
  private readonly music = new Music();
  /**
   * The owner's channel (Task 7.5): every prayer (kept for the run), the prayer limits and the owner's lines not yet
   * delivered. A snapshot keeps it all; a reset clears the limits and the lines (Rulings AI, GX), never the prayers.
   */
  private readonly owner = new OwnerChannel();
  /** The superpowers (Task 7.6): each agent's rests and the sways on moods. A snapshot keeps them; a reset clears them (Ruling AI). */
  private readonly powers: Powers;
  /**
   * The couples and the questions between agents (Task 7.7): stepped for lapses. A snapshot keeps them; a reset clears
   * them, living together with them (Ruling AI). They outlast death and respawn (Ruling HF).
   */
  private readonly relationships: Relationships;
  /**
   * The latest shot of fire (Task 7.9): its `power` event comes just before its action line, which then carries where it
   * went (`FeedItem.bolt`) so the island can draw the bolt. Nothing to save: the line follows at once.
   */
  private lastShot: { by: AgentId; at: Pos | null } | null = null;
  /** Each agent's system prompt and tools' names, exactly as its mind sends them: what a `prompt` event logs (Ruling HV). */
  private readonly prompts = new Map<AgentId, { system: string; toolNames: string[] }>();
  /** Each agent's provider, which its mind asks: the end-of-run interview asks it too (Task 8.0f). */
  private readonly providers = new Map<AgentId, Provider>();
  /** The run has ended and its agents are answering the memory check's questions (Task 8.0f). */
  private interviewing = false;
  private interviewJob: Promise<void> | null = null;
  /** Ends the interview at once when the owner skips the questions (Ruling IZ). */
  private interviewAbort: AbortController | null = null;
  /**
   * Smarter agents (Task 8.0h): the memories and the day plans; null with it off, when nothing of it is in the run (Ruling
   * IL). Thinking back is retired (Task 2.6): the end-of-day turn, in every run, took its place.
   */
  private readonly smarter: SmarterRun | null;
  /**
   * The shared goal (Task 8.0i): this life's try at it, its counts and whether it is reached. Null with no goal, so nothing
   * of it is counted, logged or saved (Ruling IN).
   */
  private readonly goal: GoalTracker | null;
  /** Dead agents: when they died (island seconds) and what from. */
  private readonly deadSince = new Map<AgentId, number>();
  private readonly causes = new Map<AgentId, string>();
  private readonly store: RunStore;
  private readonly driver: Driver;
  private readonly realNow: () => number;
  private readonly lengthSeconds: number;
  private readonly fromSnapshot: boolean;
  /** How long the log was when the snapshot this run goes on from was saved (H1): its `resumed` event cuts the log there. */
  private readonly resumeFrom: number | undefined;
  private readonly listeners = new Set<(e: ControllerEvent) => void>();
  /** What a frame says about an agent besides its place: the work kind of its timed job, or knocked (Task 5.2). */
  private readonly actOf = (a: AgentBody): FrameAct | null => frameAct(this.island, a, this.agents.find((r) => r.cfg.id === a.id)?.queue.work() ?? null);
  private readonly pushFrames = new FrameBuilder();
  private readonly saveFrames = new FrameBuilder(true);
  /** The events with effects (FX_EVENTS) logged since the last pushed frame, which carries their effects (Task 5.3). */
  private fxEvents: RunEvent[] = [];

  private runStatus: RunMeta['status'];
  private pauseReason: PauseReason | null;
  private pauseMessage: string | null;
  private started = false;
  /** Each agent's decision asked and not applied yet: at most one each (Task 2.3). */
  private readonly pending = new Map<AgentId, TurnEntry>();
  /** When each agent thinks next (R-OF7): its own phase in each pace, the phases shuffled again at each dawn. */
  private readonly schedule: TurnSchedule;
  /** When the night began to pass (Task 2.7), while it is passing; null otherwise. Not saved: a resume checks again. */
  private skipFrom: number | null = null;
  private lastNightSkip: LiveState['lastNightSkip'];
  private limit: number | null;
  private costUsd: number;
  /** Each agent's share of costUsd, kept with it (Task 4.7); null for a run started before, which never had it. */
  private agentCostUsd: Partial<Record<AgentId, number>> | null;
  /** The agents with an answer whose cost is unknown (final review C1): their cost, and the run's, is shown as unknown. */
  private readonly costUnknown: Set<AgentId>;
  /**
   * An answer whose cost is unknown came in since the run last resumed (final review C1, Ruling KM): with a spending limit
   * set, the run pauses before its next turn and stays held: at Stop no memory-check call for an agent whose cost is
   * unknown. Cleared on resume, which checks the prices first; a run paused for it says so in its meta.
   */
  private unpricedAnswer: boolean;
  private life: number;
  /** The run time of the last reset (0 before the first); resets stay on their grid even when one had to wait. */
  private lastResetT: number;
  private realBase: number;
  private runningSince: number | null = null;
  private lastLive = -Infinity;
  /** Why the run ends, given by its caller (Line A1); otherwise the store reads it from the meta's status. */
  private endReason: EndReason | null = null;

  constructor(private readonly cfg: RunConfig, private readonly deps: ControllerDeps) {
    const snap = deps.snapshot ?? null;
    const meta = deps.store.meta;
    this.store = deps.store;
    this.driver = deps.driver;
    this.realNow = deps.realNow ?? Date.now;
    this.fromSnapshot = snap !== null;
    this.resumeFrom = snap?.logBytes;
    this.lengthSeconds = deps.lengthSecondsOverride ?? (cfg.lengthHours === null ? Infinity : cfg.lengthHours * 3600);
    // Nothing runs before start(), even if the meta still says 'running' after a crash.
    this.runStatus = meta.status === 'running' ? 'paused' : meta.status;
    [this.pauseReason, this.pauseMessage] = [meta.pauseReason, meta.pauseMessage];
    [this.costUsd, this.realBase] = [meta.costUsd, meta.realSeconds];
    // A new run counts each agent's share from 0; one resumed from before Task 4.7 can't, as earlier costs went unsplit.
    this.agentCostUsd = meta.agentCostUsd ? { ...meta.agentCostUsd } : snap ? null : {};
    this.costUnknown = new Set(meta.costUnknown ?? []);
    this.unpricedAnswer = meta.pauseReason === 'cost_unknown';     // so a Stop after a restart knows too (Ruling KM)
    this.life = snap?.life ?? meta.life;

    this.island = snap ? restoreWorld(cfg, snap) : new World(cfg.world, generateWorld(cfg.world), cfg.dayLengthMinutes * 60);
    if (!snap) cfg.agents.forEach((a, i) => this.world.addAgent(a, i % this.world.spawns.length));
    this.nav = new NavGrid(this.world);
    this.rng = new Rng(runSeedOf(cfg));                    // the run seed draws the run's chance; the island seed built the island
    this.zombies = new ZombieDirector(this.rng);
    this.daily = new DailyEvents(this.rng);
    this.powers = new Powers(this.world.clock.dayLengthSec / 24);          // an island hour (Ruling I)
    this.relationships = new Relationships((id) => cfg.agents.find((a) => a.id === id)?.name ?? id);
    this.crimes = new CrimeBook(this.sightings, cfg.world.law.illegal);
    this.fire = new Fire(this.crimes);
    this.police = policeRun(cfg) ? new Police(cfg.world.law.officer!, this.sightings) : null;
    this.deals = moneyRun(cfg) ? new Deals((id) => cfg.agents.find((a) => a.id === id)?.name ?? id) : null;

    const extra = (snap?.extra ?? {}) as Partial<ControllerExtra>;
    if (snap) this.rng.state = snap.rngState;
    if (extra.flights) this.flights.restore(extra.flights);
    if (extra.records) this.records.best = extra.records;
    if (extra.hearing) this.hearing.restore(extra.hearing);
    if (extra.sightings) this.sightings.restore(extra.sightings);
    this.sightings.restoreTold((extra.turns?.told ?? []) as AgentId[]);
    for (const id of extra.turns?.failed ?? []) this.failedSince.add(id as AgentId);
    for (const [id, night] of Object.entries(extra.turns?.endOfDayNight ?? {})) this.endOfDayNight.set(id as AgentId, night);
    if (extra.board) this.board.restore(extra.board);
    if (extra.plans) this.plans.restore(extra.plans);
    if (extra.crimes) this.crimes.restore(extra.crimes);
    if (extra.zombies) this.zombies.restore(extra.zombies);
    if (extra.events) this.daily.restore(extra.events);
    if (extra.fire) this.fire.restore(extra.fire);
    if (extra.police) this.police?.restore(extra.police);
    if (extra.deals) this.deals?.restore(extra.deals);
    if (extra.tag) this.tag.restore(extra.tag);
    if (extra.cooldowns) this.cooldowns.restore(extra.cooldowns);
    this.flowers.restore(extra.flowers, this.world);
    this.people.restore(extra.people);
    this.votes.restore(extra.votes);
    this.groups.restore(extra.groups);
    this.music.restore(extra.music);
    this.owner.restore(extra.owner);
    this.powers.restore(extra.powers);
    this.relationships.restore(extra.relationships);         // before the homes, whose nameplates name who lives there
    this.namedPlaces.restore(extra.namedPlaces);
    this.namedPlaces.applyTo(this.world);                    // the island's places come fresh from the generator (Ruling DJ)
    this.hearing.restoreSpoken(extra.spoke);
    for (const [id, n] of Object.entries(extra.burns ?? {})) this.burns.set(id as AgentId, n);
    this.homes.assign(this.world, cfg.agents);               // also on a resumed island: its places come fresh from the generator
    if (extra.homes) this.homes.restore(extra.homes);
    this.world.clock.eventSight = this.daily.mods().sightRange;
    for (const [id, d] of Object.entries(extra.deaths ?? {})) {
      this.deadSince.set(id as AgentId, d.since);
      this.causes.set(id as AgentId, d.cause);
    }
    this.lastResetT = extra.lastResetT ?? 0;
    // The agents in the run's own order, started or resumed, so each dawn's shuffle comes out the same (Ruling LU).
    this.schedule = new TurnSchedule(
      cfg.agents.map((a) => a.id), cfg.paceSeconds, runSeedOf(cfg), (t) => this.world.clock.dawnDay(t), extra.turns, snap?.t ?? 0,
    );
    // The limit the user set last is in the meta; it wins over the config (older metas lack it).
    this.limit = meta.spendingLimitUsd !== undefined ? meta.spendingLimitUsd : cfg.spendingLimitUsd;
    this.smarter = smarterRun(cfg) ? new SmarterRun(cfg, { notebookOf: (id) => this.notebooks.get(id)! }, extra.smarter) : null;
    this.goal = cfg.goal ? new GoalTracker(cfg.goal, this.life) : null;
    this.goal?.restore(extra.goal);                          // a resumed life keeps its counts and its result (Ruling IO)

    for (const a of cfg.agents) {
      const body = this.world.agents.get(a.id);
      if (!body) throw new Error(`The snapshot has no body for ${a.name}.`);
      const notebook = new Notebook(snap?.notebooks[a.id] ?? '', extra.smarter?.thoughts?.[a.id] ?? []);
      // Each agent's own tools, schema and prompt: they differ only by its superpowers (Task 7.6, spec §12.11). The prompt
      // names the life the run is in (Task 4.7), so one resumed in life 2 says life 2.
      const tools = toolsFor(cfg, a.id);
      const system = systemPromptFor(cfg, a, tools, this.life);
      this.prompts.set(a.id, { system, toolNames: tools.map((t) => t.name) });
      const provider = deps.providerFor(a);
      this.providers.set(a.id, provider);
      const mind = new AgentMind({
        agent: a, provider, schema: decisionSchema(tools, cfg.askMood, noteKey(a.model)), thinking: cfg.thinking, askMood: cfg.askMood,
        system, sleep: deps.sleep,                           // its notebook is read with read_notebook, never sent (Task 4.6)
        ...(cfg.research ? { sampling: samplingFor(cfg, a.id), formatTrial: cfg.research.formatTrial } : {}),   // the run's research settings (R-C1, R-I1), if any
        // A decision's calls are filed under its turn's time, which its decision event has too (Line A1); an end-of-day
        // turn's as such (Task 2.6).
        onCall: (c) => {
          const turn = this.pending.get(a.id);
          this.recordCall(a.id, turn?.endOfDay ? 'end_of_day' : 'decision', c, turn?.t ?? this.world.t);
        },
      });
      const mindState = snap?.minds[a.id];
      if (mindState) mind.restore(mindState);
      this.notebooks.set(a.id, notebook);
      this.agents.push({
        cfg: a, body, notebook, mind, tools, queue: new ActionQueue(), results: [...(extra.results?.[a.id] ?? [])],
        thought: extra.thoughts?.[a.id] ?? '', mood: null, waiting: false, memory: this.smarter?.memoryOf(a.id) ?? null,
        ctx: {
          world: this.world, agent: body, run: cfg, nav: this.nav, notebook, rng: this.rng,
          emit: (e) => this.log(e), records: this.records, flights: this.flights,
          sys: {
            hearing: this.hearing, sightings: this.sightings, board: this.board, plans: this.plans, crimes: this.crimes, homes: this.homes,
            kill: this.killBody, zombies: this.zombies, mods: this.modsFor(body), fire: this.fire,
            police: this.police ?? undefined, jailed: (id) => this.police?.isJailed(id) ?? false, interrupt: this.interrupt,
            deals: this.deals ?? undefined, mine: mineAt, tag: this.tag, cooldowns: this.cooldowns,
            votes: this.votes, groups: this.groups, namedPlaces: this.namedPlaces, music: this.music, owner: this.owner,
            powers: this.powers, thoughtOf: this.thoughtOf, relationships: this.relationships, activityOf: this.activityOf,
            dayPlans: this.smarter?.dayPlans ?? undefined, stuck: this.stuck, flowers: this.flowers, people: this.people,
            ...(this.goal ? { built: (cell: number) => this.goal!.noteBuilt(cell, this.world, this.goalEmit) } : {}),
          },
        },
      });
    }
    // The action queue is not saved, so a sleeper's sleep is put back: it sleeps on until its night is over, its nap is done or it is woken.
    // A rider's trip is put back too: its boat (a world object) carries on, and the trip is reported when it comes in.
    if (snap) for (const a of this.agents) {
      const sleeping = resumeSleep(a.ctx);
      if (sleeping) a.queue.adopt(a.ctx, { tool: 'sleep', args: {} }, sleeping, a.tools);
      const sailing = resumeSail(a.ctx);
      if (sailing) a.queue.adopt(a.ctx, sailing.call, sailing.result, a.tools);
      // So is a tune (Task 7.4): the music is saved, and it plays on until its time is up.
      const tune = sailing || sleeping ? null : resumeMusic(a.ctx);
      if (tune) a.queue.adopt(a.ctx, { tool: 'play_music', args: {} }, tune, a.tools);
      // Sitting and hiding (Task 7.2) are activities, which are not saved: their pose goes with them.
      if (a.body.anim === 'sit' || a.body.anim === 'crouch') a.body.anim = 'idle';
      // So is a climb (Task 7.3): one on its way up is back on the ground; one on its way down stays in its tree where it got to.
      if (a.body.anim === 'climb') {
        a.body.anim = 'idle';
        if (!a.body.upIn) a.body.pos.h = this.world.grid.standH(a.body.pos.x, a.body.pos.y);
      }
    }
    for (const a of this.agents) if (a.body.sleep) this.sleepsShown.set(a.cfg.id, a.body.sleep);   // the feed said it before
  }

  get world(): World { return this.island; }

  /** The cells burning now, oldest first: what the live view draws flames on when it loads the island. */
  burningCells(): number[] { return this.fire.burningCells(); }

  get status(): RunMeta['status'] { return this.runStatus; }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unpricedAnswer = false;                       // resumed from disk: its caller has checked the prices (Ruling KM)
    this.setRunning();
    this.saveMeta();                                   // first: a run whose files can't be saved logs no start (review M8)
    // Resumed from a snapshot, the log is cut where it was saved (H1): what a crash left after it is no longer read.
    const from = this.resumeFrom === undefined ? {} : { from: this.resumeFrom };
    this.log(this.fromSnapshot ? { type: 'resumed', ...from } : { type: 'run_started', config: this.cfg });
    this.flush();
    if (this.fromSnapshot) this.goalAlreadySaid();      // read from the log as cut
    this.logPrompts();
    this.noteProvenance();
    this.flush();
    if (!this.fromSnapshot) this.saveSnapshot();            // the island as it began: the base for replaying early moments
    this.driver.start(this.driverTick);
    this.pushLive(true);
  }

  /**
   * A resumed life whose `goal` event the log kept, though its snapshot was saved just before it at the same moment (review
   * M3): the tracker hears it, so it is never said twice (Ruling IO). The log is read as the run kept it (Ruling Z): once
   * its `resumed` is written, one written after a snapshot that knows its place in the log is gone (H1), and said again.
   */
  private goalAlreadySaid(): void {
    const g = this.goal;
    if (!g || g.reached) return;
    const kept = cleanEvents(this.store.readEvents(['goal', 'resumed']));
    if (kept.some((e) => e.type === 'goal' && e.action === 'reached' && e.life === g.life && e.t <= this.world.t + EPS)) g.markReached();
  }

  /**
   * Ruling HV: each agent's system prompt and tools' names as its mind sends them, logged when the run starts or resumes
   * from its log, and only when they differ from that agent's last logged ones. A resumed run reads its log's own
   * `prompt` events for those, so an older app's words are kept and a newer app's are added; the log stays append-only.
   */
  private logPrompts(): void {
    const last = new Map<AgentId, { system: string; toolNames: string[] }>();
    if (this.fromSnapshot) for (const e of this.store.readEvents(['prompt'])) if (e.type === 'prompt') last.set(e.agentId, e);
    for (const [agentId, now] of this.prompts) {
      const before = last.get(agentId);
      if (before && before.system === now.system && before.toolNames.join('\n') === now.toolNames.join('\n')) continue;
      this.log({ type: 'prompt', agentId, system: now.system, toolNames: [...now.toolNames] });
    }
  }

  /**
   * Line A1: the start or resume is noted in provenance.json with the app and computer it runs on, and each agent's tools
   * as its model gets them in tools.json (a new version only when they changed). Only a record: a failure is logged.
   */
  private noteProvenance(): void {
    try {
      this.store.noteSession(this.fromSnapshot ? 'resume' : 'start');
      noteTools(this.store.dir, new Map(this.agents.map((a) => [a.cfg.id, agentTools(a.tools, this.cfg.askMood)])), this.world.t, new Date(this.store.now()));
    } catch (error) {
      console.error('Saving the run provenance failed:', error instanceof Error ? error.message : error);
    }
  }

  pause(reason: PauseReason, message: string = PAUSE_MESSAGES[reason]): void {
    if (this.runStatus !== 'running') return;
    this.driver.stop();
    this.setStopped('paused', reason, message);
    this.closeSkip();                                  // a pause ends the night's passing; a resume checks again
    this.log({ type: 'paused', reason, message });
    this.flush();
    this.saveSnapshot();
    this.pushLive(true);
  }

  resume(): void {
    if (!this.started) return this.start();
    if (this.runStatus !== 'paused') return;
    // A credits or auth failure is asked again, on the same observation; the other pending answers stand.
    for (const e of this.pending.values()) if (e.rec?.fatal) ask(e, this.addCost);
    this.unpricedAnswer = false;                       // its caller has checked the prices: one unknown answer pauses once
    const [reason, message] = [this.pauseReason, this.pauseMessage];
    this.setRunning();
    try {
      this.saveMeta();                                 // first: a resume that can't be saved logs no "resumed" (review M8)
      this.log({ type: 'resumed' });
      this.flush();
    } catch (error) {
      // Its files can't be saved (final review M7): nothing runs, and it stays paused as the screen shows it.
      this.setStopped('paused', reason, message);
      throw error;
    }
    this.driver.start(this.driverTick);
    this.pushLive(true);
  }

  /**
   * Ends the run for good. With "Memory check at the end" on, every agent is then interviewed (Task 8.0f): the run is
   * stopped first, and the promise resolves once the interview is over. `interview: false` (quitting the app, Ruling IB)
   * stops without asking anything, so nothing waits on it.
   */
  async stop(opts: { interview?: boolean; reason?: EndReason } = {}): Promise<void> {
    if (opts.reason) this.endReason = opts.reason;     // why it ends, when the meta can't tell (the app closing, Line A1)
    if (this.runStatus !== 'stopped' && this.runStatus !== 'finished') this.end('stopped', undefined, opts.interview !== false);
    await this.whenInterviewed();
  }

  /** Resolves once the end-of-run interview is over (Task 8.0f); at once when there is none, or none yet. */
  whenInterviewed(): Promise<void> {
    return this.interviewJob ?? Promise.resolve();
  }

  /**
   * The owner skips the questions (Ruling IZ): the interview ends at once. What was answered stays, with its cost; what
   * wasn't is "No answer". Nothing happens when no interview is going on.
   */
  skipInterview(): void {
    if (this.interviewing) this.interviewAbort?.abort();
  }

  setSpendingLimit(usd: number | null): void {
    this.limit = usd;
    this.store.updateMeta({ spendingLimitUsd: usd });   // at once, so a crash can't bring back a looser limit
    this.pushLive(true);
  }

  /**
   * The owner drops an item at a spot (Task 3.7). Allowed while the run is going or paused (the item then waits in the
   * air until it resumes); refused once it has ended. The result's message is for the live screen.
   */
  dropItem(kind: string, x: number, y: number): { ok: boolean; message: string } {
    if (this.runStatus !== 'running' && this.runStatus !== 'paused') return { ok: false, message: 'This run is over.' };
    const res = dropItem(this.world, kind, { x, y }, this.flights, (e) => this.log(e), this.sightings);
    if (!res.ok) return res;
    const delta = this.world.takeDelta();                  // shows now, even while paused
    if (!isEmpty(delta)) this.publish(delta);
    const dropped = `You dropped ${dropPhrase(res.item.kind)} onto the island`;   // "a pickaxe", "a walkie-talkie pair" (Ruling OO)
    return { ok: true, message: this.savedWhilePaused() ? `${dropped}.` : `${dropped}${UNSAVED}` };
  }

  /**
   * The owner's words to one agent or to everyone (spec §12.4, Task 7.5), while the run is going or paused. Each agent
   * gets them under EVENTS at its next observation, however long it sleeps or stays dead meanwhile (Ruling GU); a reset
   * before then drops them (Ruling AI). `to` is checked against the run's agents alone, never by sight (Ruling GV).
   * `replyTo` must name one of this run's prayers, which is then marked answered (Ruling GW). The result is for the live screen.
   */
  sendMessage(to: AgentId | 'all', text: string, replyTo: string | null = null): { ok: boolean; message: string } {
    if (this.runStatus !== 'running' && this.runStatus !== 'paused') return { ok: false, message: 'This run is over.' };
    const words = cleanOwnerText(text);
    if (!words) return { ok: false, message: 'Write something first.' };
    const target = to === 'all' ? null : this.agents.find((a) => a.cfg.id === to);
    if (target === undefined) return { ok: false, message: "That agent isn't in this run." };
    if (replyTo !== null && !this.owner.find(replyTo)) return { ok: false, message: "That prayer isn't in this run." };
    const line = target ? PRIVATE_LINE(words) : SKY_LINE(words);
    for (const a of target ? [target] : this.agents) this.owner.tell(a.cfg.id, line);
    if (replyTo !== null) this.owner.markAnswered(replyTo);
    this.log({ type: 'owner_message', to, text: words, replyTo });
    const sent = target ? `Sent to ${target.cfg.name}` : 'Sent to everyone';
    return { ok: true, message: this.savedWhilePaused() ? `${sent}.` : `${sent}${UNSAVED}` };
  }

  /**
   * Saves what the owner did while the run isn't going, as nothing else saves then, so a closed app keeps it (final
   * review M1). False, with the cause in the log, when the run's files can't be saved (review M1): the screen says so in
   * plain words. Always true while the run goes, which saves on its own.
   */
  private savedWhilePaused(): boolean {
    if (this.runStatus === 'running') return true;
    try {
      this.flush();
      this.saveSnapshot();
      return true;
    } catch (error) {
      console.error('Saving the paused run failed:', error);
      return false;
    }
  }

  /** Every prayer, newest first, with the island clock it came at and whether the owner has answered it (`runs.inbox`). */
  inbox(): InboxItem[] {
    return this.owner.inbox((t) => this.world.clock.label(t));
  }

  on(cb: (e: ControllerEvent) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  async tick(dt: number): Promise<void> {
    if (this.runStatus !== 'running') return;
    const due = this.applyingNow(dt);
    if (due.length) {
      if (due.some((e) => e.rec === null)) {
        for (const e of this.pending.values()) e.agent.waiting = e.rec === null && due.includes(e);
        this.pushLive();
        return;                                  // island time waits for the slow model
      }
      const fatal = fatalOfEntries(due);
      if (fatal) return this.pause(fatal.reason, fatal.message);
      for (const e of due) this.applyTurn(e);
      this.feedSleeps();
      this.takeFailing();
      this.pushLive(true);
    }
    if (this.world.t >= this.lengthSeconds - EPS) return this.end('finished');
    if (this.skipNow()) return this.passNight(dt);
    this.closeSkip();                                  // whatever ended it between bursts: closed on its time

    const prevT = this.world.t;
    this.step(dt);
    this.persist(prevT);
    // Only once no decision is pending: each is applied first, so none lands in the wrong life (Ruling BM). While a
    // reset is due nobody is asked, so they drain.
    if (!this.pending.size && this.resetIsDue()) this.reset();
    if (!this.pending.size && this.everyoneGone()) return this.end('finished', EVERYONE_GONE);
    if (!this.resetIsDue()) this.askDue();
    this.pushLive();
  }

  /**
   * The night can pass now (Task 2.7, R-OF5): the run goes, it is bedtime before the run's end, every living agent (one at
   * least) sleeps, and nothing waits: no decision pending, nobody's end-of-day turn due, no reset due.
   */
  private skipNow(): boolean {
    const t = this.world.t;
    if (this.runStatus !== 'running' || this.interviewing || this.pending.size || t >= this.lengthSeconds - EPS) return false;
    if (!this.world.clock.inBedtime(t) || this.resetIsDue()) return false;
    const living = this.agents.filter((a) => a.body.alive);
    return living.length > 0 && living.every((a) => !!a.body.sleep && !this.endOfDayDue(a, t));
  }

  /**
   * The night passes (Task 2.7): instead of one step, a burst of whole steps (R-OF9: vitals, plants, fires and torches move
   * as if the night had passed), up to SKIP_STEPS_MAX of them or SKIP_BUDGET_MS of real time, while it still may. Each
   * sleeper's turn passes as on any night, so the morning keeps the phases; one woken in the burst is asked at its slot,
   * which ends it. Frames are stored every FRAME_PERSIST_SKIP s, and one is shown at the end with the live state, still
   * passing, so even a one-burst night shows. Once it stops (06:00, someone woke or came back, the run's end, a reset due,
   * the last living agent died), its stretch is logged and the rest of an ordinary tick follows at once: a reset due falls
   * on its time, a run with everyone gone ends on that step, the turns due are asked, the run is saved, and the live
   * screen is told the night has stopped passing.
   */
  private passNight(dt: number): void {
    this.skipFrom ??= this.world.t;
    const began = this.realNow();
    let n = 0;
    do {
      const prevT = this.world.t;
      this.step(dt);
      this.persistSkipping(prevT);
      n++;
      if (this.resetIsDue()) break;
      this.askDue();
    } while (n < SKIP_STEPS_MAX && this.realNow() - began < SKIP_BUDGET_MS && this.skipNow());
    this.flush();
    this.pushFrame();                                    // with the effects logged meanwhile (Task 5.3): a hit that ended the night
    this.pushLive(true);
    if (this.runStatus !== 'running' || this.skipNow()) return;
    this.closeSkip();
    // The rest of an ordinary tick, at the instant the night stopped passing: a reset due, everyone gone, the turns due.
    const resetting = !this.pending.size && this.resetIsDue();
    if (resetting) this.reset();                       // it saves the run itself
    if (!this.pending.size && this.everyoneGone()) return this.end('finished', EVERYONE_GONE);
    if (!resetting) this.saveSnapshot();
    if (!this.resetIsDue()) this.askDue();
    this.pushLive(true);                               // and the live screen hears it has stopped: nothing heads for a dawn that isn't coming
  }

  /** The night stops passing: its stretch is logged at its end, once. */
  private closeSkip(): void {
    if (this.skipFrom === null) return;
    this.log({ type: 'night_skip', from: this.skipFrom, to: this.world.t });
    this.lastNightSkip = {
      seq: (this.lastNightSkip?.seq ?? 0) + 1, from: this.skipFrom, to: this.world.t,
      fromHour: this.world.clock.hourOfDay(this.skipFrom),
    };
    this.skipFrom = null;
  }

  /** A reset is due before the run ends. */
  private resetIsDue(): boolean {
    return this.world.t < this.lengthSeconds - EPS && resetDue(this.world.t, this.cfg.resetEveryHours, this.lastResetT);
  }

  /**
   * The pending decisions to apply at the top of this tick (`toApply`): each 5 s after its ask, or now when a living, awake
   * agent within earshot of it, or its radio partner (Task 3.10), will look at the end of this tick; earlier-asked ones
   * first, so a decision never overtakes one.
   */
  private applyingNow(dt: number): TurnEntry[] {
    if (!this.pending.size) return [];
    const t = this.world.t;
    const lookers = this.schedule.due(t + dt).map((id) => this.agentOf(id)).filter((a) => a.body.alive && !a.body.sleep)
      .map((a) => ({ id: a.cfg.id, pos: a.body.pos }));
    const order = this.schedule.stepOrder(t);
    const entries = [...this.pending.values()].map((e) => ({ agentId: e.agent.cfg.id, t: e.t, e }));
    return toApply(entries, t, lookers, (id) => this.agentOf(id).body.pos, (id) => order.indexOf(id), this.linkedByRadio).map((p) => p.e);
  }

  /** Two agents each hear the other at once on the radio (Task 3.10, P11): for the apply rule, they are in earshot. */
  private readonly linkedByRadio = (a: AgentId, b: AgentId): boolean => radioLinked(this.world, a, b);

  /**
   * Asks each agent whose turn has come (R-OF7): the earliest first, those due together in step order. One whose own
   * decision is still pending stays due, and is asked right after it applies. A turn overdue by more than a pace (a
   * resume after a long pause) is taken now; any other at its own time on the agent's phase. A turn is asked only if its
   * decision can still apply before the run ends.
   */
  private askDue(): void {
    const t = this.world.t;
    const next = this.schedule.serialize().next;
    for (const id of this.schedule.due(t)) {
      if (this.pending.has(id)) continue;
      const slotT = t - next[id] > this.cfg.paceSeconds + EPS ? t : next[id];
      if (slotT + REACTION_DELAY > this.lengthSeconds + EPS) continue;
      this.askSlot(this.agentOf(id), slotT);
      if (this.runStatus !== 'running') return;          // paused for the spending limit
    }
  }

  /**
   * The agent's turn at `slotT`: the one place a turn asks. A dead agent's turn passes, and so does a dormant one's
   * (Task 2.4, `dormant`): asleep (R-OF5), or waiting, walking or busy with a timed job, with nothing new since its last
   * ask; nothing waiting for it is taken. One with another agent's pending decision within earshot (or on its radio,
   * Task 3.10) stays due: that decision applies first, at the next tick, when this agent is about to look (Ruling LU:
   * agents due at the same instant go one after another, in `due()`'s order, the step order of that instant, which turns
   * each pace (R-OF7, Ruling LX)).
   * Then the spending limit: once it is reached, or an answer's cost is unknown under a limit, nobody new is asked, and the
   * run pauses as soon as no decision is pending (each applies within its 5 s), so no answer already paid for is thrown
   * away. Then it is told the burns it got since its last turn, and it is asked; what it is like now is its turn's mark,
   * kept once the turn is applied. A sleeper whose end-of-day turn is due (Task 2.6) is asked that, costed and held by the
   * limit like any turn; the owner's lines wait for its morning (Ruling GU: through sleep), when it can act on them.
   */
  private askSlot(a: AgentRun, slotT: number): void {
    const id = a.cfg.id;
    if (!a.body.alive || this.dormant(a, slotT)) return this.schedule.taken(id, slotT);
    if ([...this.pending.values()].some((e) => e.agent !== a && (inEarshot(e.agent.body.pos, a.body.pos) || this.linkedByRadio(e.agent.cfg.id, id)))) return;
    const held = this.spendingPause();
    if (held) {
      if (!this.pending.size) this.pause(...held);
      return;
    }
    this.tellBurns(id);
    const mark = this.markNow(a, slotT);
    // So a snapshot that gives its lines back gives the flags back too: its plans' lines come back as sightings.
    const told = this.sightings.told(id) || this.plans.has(id);
    const failed = this.failedSince.delete(id);
    const endOfDay = this.endOfDayDue(a, slotT) ? endOfDayTools(a.tools) : undefined;
    const entry = startTurn(a, slotT, this.world, this.hearing, this.sightings, this.addCost, this.plans, this.owner, endOfDay);   // the owner's waiting lines wait for the morning (Ruling GU); what was read today shows (Ruling MZ)
    this.pending.set(id, Object.assign(entry, { mark, told, failed }));   // the same object: its answer is set on it when it comes
    this.schedule.taken(id, slotT);
  }

  /** The agent as it is now, for its turn at `t`: its health (with health on) and its vitals' bands. */
  private markNow(a: AgentRun, t: number): AskMark {
    const v = a.body.vitals;
    return { t, health: v && this.world.cfg.vitals.health ? v.health : null, bands: v ? vitalBands(v, this.world.cfg.vitals) : [] };
  }

  /**
   * Whether the agent's turn at `slotT` passes with no call (Task 2.4): it sleeps (unless its end-of-day turn is due, Task
   * 2.6), or it waits or is on a walk or a timed job and nothing happened to it since its last applied ask: no line waits
   * for it (heard, the owner's, its plans', told), no call of its failed (Ruling LZ), no burns, no hurt (Ruling MC), no
   * vital across a warning line, and no zombie in its sight. Awake, it is asked again DORMANT_MAX_S after its last ask all
   * the same (Ruling MA).
   */
  private dormant(a: AgentRun, slotT: number): boolean {
    const id = a.cfg.id;
    const asleep = !!a.body.sleep;
    if (asleep) return isDormant({ asleep, endOfDayDue: this.endOfDayDue(a, slotT), underWay: null, news: false, sinceAsk: 0 });
    const underWay = a.queue.underWay(a.ctx);
    if (underWay === null) return false;
    const mark = this.schedule.markOf(id);
    const now = this.markNow(a, slotT);
    const sight = sightOf(this.world, a.body);
    const news = hasNews({
      heard: this.hearing.has(id), owner: this.owner.has(id), plans: this.plans.has(id), told: this.sightings.told(id),
      failed: this.failedSince.has(id), burned: this.burns.has(id), health: now.health, bands: now.bands, mark,
      zombieInSight: this.zombies.list().some((z) => dist2(z.pos, a.body.pos) <= sight),
    });
    const sinceAsk = mark ? Math.round((slotT - mark.t) * 1000) / 1000 : Infinity;
    return isDormant({ asleep, endOfDayDue: false, underWay, news, sinceAsk });
  }

  /**
   * The agent's end-of-day turn is due at `t` (Task 2.6, R-OF5): at bedtime it sleeps the night's sleep (a nap at bedtime
   * became one too) and has not had that turn this night (`SimClock.nightOf`, which names bedtime moments), so one per
   * agent per night; a reset clears them. Never with no end-of-day tool to offer, so its answer's form is never empty.
   */
  private endOfDayDue(a: AgentRun, t: number): boolean {
    const clock = this.world.clock;
    return a.body.sleep?.kind === 'night' && clock.inBedtime(t) && this.endOfDayNight.get(a.cfg.id) !== clock.nightOf(t)
      && endOfDayTools(a.tools).length > 0;
  }

  /** Why the spending limit holds the next call, as a pause reason and message (final review C1); null when it doesn't. */
  private spendingPause(): [PauseReason, string] | null {
    if (this.limit !== null && this.unpricedAnswer) return ['cost_unknown', PAUSE_MESSAGES.cost_unknown];   // held until resume
    if (this.overLimit()) return ['spending_limit', `The spending limit of ${usd(this.limit!)} was reached.`];
    return null;
  }

  private agentOf(id: AgentId): AgentRun {
    return this.agents.find((a) => a.cfg.id === id)!;
  }

  liveState(): LiveState {
    const c = this.world.clock;
    const period = (this.cfg.resetEveryHours ?? 0) * 3600;
    const nextResetT = this.lastResetT + period;
    const nextReset = period > 0 && nextResetT < this.lengthSeconds - EPS ? c.label(nextResetT) : null;
    return {
      runId: this.store.meta.id, name: this.cfg.name, status: this.runStatus, pauseReason: this.pauseReason, pauseMessage: this.pauseMessage,
      simSeconds: this.world.t, realSeconds: this.realSeconds(), clockLabel: c.label(), islandDay: c.dayNumber(), phase: c.phase(),
      life: this.life, resets: this.life - 1, events: this.daily.active().map((e) => e.kind), nextReset, costUsd: this.costUsd, estimateMidUsd: this.deps.estimateMidUsd ?? null, spendingLimitUsd: this.limit,
      costUnknown: this.unknownAgents(),
      interviewing: this.interviewing, nightPassing: this.skipFrom !== null,
      ...(this.lastNightSkip ? { lastNightSkip: this.lastNightSkip } : {}),
      agents: this.agents.map((a) => ({
        id: a.cfg.id, name: a.cfg.name, color: a.cfg.color, model: a.cfg.model, alive: a.body.alive, mood: a.mood,
        thought: a.thought, doing: this.doing(a), waiting: a.waiting, extra: vitalNumbers(a.body, this.world.cfg.vitals, needsOn(this.cfg)),
        state: this.bodyState(a), respawnIn: this.respawnIn(a),
        wearing: a.body.wearing.map((id) => this.world.items.get(id)?.kind).filter((k): k is ItemKind => k !== undefined),
        carrying: a.body.inventory.flatMap((id) => { const it = this.world.items.get(id); return it ? [{ id, kind: it.kind }] : []; }),
        officer: this.police?.officer === a.cfg.id, jailedUntil: this.jailedUntil(a.cfg.id),
        coins: this.world.cfg.money ? a.body.coins : null, music: this.music.instrumentOf(a.cfg.id), partner: this.partnerOf(a.cfg.id),
        ...(this.smarter?.dayPlans ? { plan: this.planNow(a.cfg.id) } : {}),
        ...(this.pending.get(a.cfg.id)?.endOfDay ? { thinkingBack: true } : {}),      // its end-of-day turn is out (Task 2.6)
        ...holdingOf(a.queue.holding()),
      })),
      ...(this.goal ? { goal: this.liveGoal(this.goal) } : {}),
    };
  }

  /** The shared goal as the live screen shows it (Task 8.0i). */
  private liveGoal(g: GoalTracker): NonNullable<LiveState['goal']> {
    const def = goalDef(g.goal.id);
    return { text: goalText(g.goal), auto: def.auto, atEnd: def.atEnd, reached: g.reached, missed: g.missed };
  }

  /** Who keeps failing the same action the same way. Not saved: a resume restarts the streaks. */
  private readonly failing = new FailStreaks();
  /** Who is trapped, to be lifted out (Task 1.3): one watch for the run, in every agent's tools. Not saved; cleared at a reset. */
  private readonly stuck = new StuckWatch();
  /**
   * The agents a call of whose failed since their last ask (Ruling LZ): refused, a walk blocked, a rescue lift; not a timed
   * activity their own new actions cut short. News at their next turn; cleared at the ask, given back by a rewound turn.
   */
  private readonly failedSince = new Set<AgentId>();
  /**
   * The night (`SimClock.nightOf`) each agent's last end-of-day turn was applied in (Task 2.6): one per agent per night,
   * however often it wakes and sleeps again. Saved with the turns; a reset clears it (Ruling IM's nightly counter).
   */
  private readonly endOfDayNight = new Map<AgentId, number>();
  /** Each agent's sleep the feed has told the owner of (Ruling MF), so each sleep is told once, as it begins. */
  private readonly sleepsShown = new Map<AgentId, NonNullable<AgentBody['sleep']>>();

  /** What the goal tracker says goes into the log (Task 8.0i), stamped with the island time now. */
  private readonly goalEmit = (e: RunEventBody): void => this.log(e);

  /** The block of the agent's day plan that is on now, in words, for its live card (spec §15.3); null when none is. */
  private planNow(id: AgentId): string | null {
    const block = this.smarter?.dayPlans?.now(id, this.world.t) ?? null;
    return block ? blockWords(block) : null;
  }

  /** The one the agent is dating or partners with, for its live card (Task 7.9); null when it is with nobody. */
  private partnerOf(id: AgentId): LiveAgent['partner'] {
    const other = this.relationships.partnerOf(id);
    const status = other === null ? 'none' : this.relationships.status(id, other);
    return other === null || status === 'none' ? null : { id: other, status, together: this.relationships.together(id, other) };
  }

  /** When the agent's jail term ends, on the island clock; null when it isn't in jail. */
  private jailedUntil(id: AgentId): string | null {
    const until = this.police?.jailedUntil(id) ?? null;
    return until === null ? null : this.world.clock.label(until);
  }

  private bodyState(a: AgentRun): LiveBodyState {
    if (!a.body.alive) return 'dead';
    if (a.body.sleep) return 'asleep';
    return isStunned(this.world, a.body) ? 'knocked_down' : 'awake';
  }

  /** Island seconds until a dead agent comes back (world setting `respawn`); null while alive or out until a reset. */
  private respawnIn(a: AgentRun): number | null {
    const since = this.deadSince.get(a.cfg.id);
    if (a.body.alive || since === undefined || this.world.cfg.death !== 'respawn') return null;
    return Math.max(0, since + RESPAWN_DELAY - this.world.t);
  }

  /** What the agent's live card says it is doing. */
  private doing(a: AgentRun): string {
    if (!a.body.alive) return 'dead';
    return isStunned(this.world, a.body) ? 'knocked down' : a.queue.doing();
  }

  /** The board as the owner reads it: every notice still up, newest first, with the island time it was pinned. */
  notices(): LiveNotice[] {
    const c = this.world.clock;
    return this.board.list().map((n) => ({
      id: n.id, author: n.author, text: n.text, reactions: n.reactions.map((r) => ({ ...r })), when: c.label(n.t), auto: n.auto === true,
    }));
  }

  /**
   * Counts a settled record's cost (Ruling AA), and the agent's share of it, even for a turn that is never applied.
   * While not running nothing else writes the meta, so it is saved here.
   */
  private readonly addCost = (usd: number, agentId: AgentId, unknown = false): void => {
    this.costUsd += usd;
    if (this.agentCostUsd) this.agentCostUsd[agentId] = (this.agentCostUsd[agentId] ?? 0) + usd;
    if (unknown) {
      this.costUnknown.add(agentId);
      this.unpricedAnswer = true;
    }
    if (this.runStatus !== 'running') this.store.updateMeta({ costUsd: this.costUsd, ...this.agentCosts() });
  };

  /**
   * The spending limit stops the next call (final review C1): it is reached, or an answer's cost is unknown so it can't be
   * counted. The rule for the turns and thinking back; the interview uses `spentLimit` alone and leaves out, by name, an
   * agent whose price is unknown (`priceHeld`).
   */
  private overLimit(): boolean {
    return this.limit !== null && (this.unpricedAnswer || this.spentLimit());
  }

  /**
   * The run has spent its limit. Nothing spent never reaches it, so a $0 limit leaves a free run alone and pauses a paid
   * one once it has cost something (final review M5).
   */
  private spentLimit(): boolean {
    return this.limit !== null && this.costUsd > 0 && this.costUsd >= this.limit - LIMIT_EPS;
  }

  /**
   * Whether an agent may not be asked a paid question at the end (Ruling KM): a limit is set and its model's price is
   * unknown now. The run's price source says so when it has one: it is the one the replies are priced from, so a price
   * known again is asked (final re-review 2, M2). Without one (tests), an answer that came back with no cost since the
   * run last resumed holds it.
   */
  private priceHeld(id: AgentId): boolean {
    if (this.limit === null) return false;
    const agent = this.cfg.agents.find((a) => a.id === id);
    if (agent && this.deps.priceUnknown) return this.deps.priceUnknown(agent);
    return this.unpricedAnswer && this.costUnknown.has(id);
  }

  /** The agents whose cost is unknown, in the run's order. */
  private unknownAgents(): AgentId[] {
    return this.cfg.agents.map((a) => a.id).filter((id) => this.costUnknown.has(id));
  }

  /** Each agent's share of the cost, and the agents whose cost is unknown (absent while there are none). */
  private agentCosts(): Pick<RunMeta, 'agentCostUsd' | 'costUnknown'> {
    const unknown = this.unknownAgents();
    return { ...(this.agentCostUsd ? { agentCostUsd: { ...this.agentCostUsd } } : {}), ...(unknown.length ? { costUnknown: unknown } : {}) };
  }

  /** What the drivers call: a tick that fails pauses the run instead of killing the process. */
  private readonly driverTick = async (dt: number): Promise<void> => {
    try {
      await this.tick(dt);
    } catch (error) {
      console.error('Run tick failed:', error);
      this.pause('crash_resume', TICK_FAILED);
    }
  };

  /**
   * Applies one agent's decision, asked at `e.t`: what it saw becomes its memories (Task 8.0h), the decision is logged at
   * that time, its thought shows, and its actions start, logging that time too (Ruling IE). An end-of-day turn (Task 2.6)
   * uses up the agent's one for that night, whatever came back, and runs only the calls of the tools it allowed while the
   * agent still sleeps; the run refuses the others (the answer's form is the agent's own, Ruling MK).
   */
  private applyTurn(e: TurnEntry): void {
    const a = e.agent;
    const rec = e.rec!;
    this.pending.delete(a.cfg.id);
    this.schedule.mark(a.cfg.id, e.mark);              // first: a skipped or unused answer was still an ask (Task 2.4)
    if (e.endOfDay) this.endOfDayNight.set(a.cfg.id, this.world.clock.nightOf(e.t));   // so a failing model isn't asked all night
    a.waiting = false;
    this.smarter?.afterTurn(e, e.t);
    this.owner.markDelivered(a.cfg.id, e.voice, e.t, this.world.clock.dayLengthSec);   // read for good only now: a turn rewound by a snapshot leaves no trace (Task 4.5)
    const died = !a.body.alive;                       // it died while the model was thinking: the answer is logged, not used
    this.log({
      type: 'decision', agentId: a.cfg.id, life: this.life, observation: e.observation, raw: rec.raw, decision: rec.decision,
      error: died ? DIED_BEFORE_ANSWER : rec.error, usage: rec.usage, costUsd: rec.costUsd, latencyMs: rec.latencyMs, attempts: rec.attempts,
      skipped: rec.skipped, format: rec.format, repairs: rec.repairs, ...(rec.costUnknown ? { costUnknown: true as const } : {}),
      ...(e.endOfDay ? { endOfDay: true as const } : {}), ...(rec.opening ? { opening: rec.opening } : {}),
    }, e.t);
    if (died) return;
    // A skipped turn's line and a thought's line are the decision itself: each names its decision's time (logged at the
    // turn's time), so the inspector opens that decision, never a later one (Review Focus 6).
    if (!rec.decision) {
      this.feed({ t: this.world.t, agentId: a.cfg.id, kind: 'event', text: `Skipped a turn: ${rec.error ?? 'no usable reply'}`, decisionT: e.t });
      return;
    }
    [a.thought, a.mood] = [rec.decision.thought, rec.decision.mood];
    if (a.thought) this.feed({ t: this.world.t, agentId: a.cfg.id, kind: 'thought', text: a.thought, decisionT: e.t });
    // An end-of-day answer is held to its few tools while the agent still lies asleep; one woken meanwhile (06:00, a fire,
    // wake_up) is up again, and its answer runs as any decision does. Each call runs with all the agent's own tools, so
    // plan_day knows every activity it has (Task 2.6).
    const restricted = e.endOfDay && !!a.body.sleep;
    const offered = (c: { tool: string }) => !restricted || e.tools.some((t) => t.name === c.tool);
    a.results.push(...rec.warnings, ...a.queue.accept(a.ctx, rec.decision.actions.filter(offered), a.tools, e.t));   // its actions log e.t (Ruling IE)
    for (const c of rec.decision.actions.filter((x) => !offered(x))) this.refuseAtEndOfDay(e, c);
  }

  /**
   * A call in an end-of-day answer to a tool that turn didn't allow (Task 2.6): not done, and so nothing cuts the sleep. It
   * is logged as a refused action of that decision, and its line waits for the agent's next observation, the morning's.
   */
  private refuseAtEndOfDay(e: TurnEntry, c: { tool: string; args: Record<string, unknown> }): void {
    const a = e.agent;
    const message = endOfDayRefusal(e.tools.map((t) => t.name));
    const category = a.tools.find((t) => t.name === c.tool)?.category ?? 'idle';
    this.log({ type: 'action', agentId: a.cfg.id, tool: c.tool, args: c.args, startT: this.world.t, ok: false, message, category, decisionT: e.t });
    a.results.push(`${c.tool}: ${message}`);
  }

  /**
   * Each sleep as it begins is told in the owner's feed (Ruling MF), naps too: where the agent lay down, in plain words
   * with no id ("Red sleeps: in their own bed.", "…: on the sand (rest 70% of a bed)."), so the owner sees who sleeps in
   * a bed and who on the ground.
   */
  private feedSleeps(): void {
    for (const a of this.agents) {
      const s = a.body.sleep;
      if (!s || this.sleepsShown.get(a.cfg.id) === s) continue;
      this.sleepsShown.set(a.cfg.id, s);
      const words = sleepPlaceWords(a.ctx);
      if (words) this.feed({ t: this.world.t, agentId: a.cfg.id, kind: 'action', text: `sleep: ${words}` });
    }
  }

  /**
   * Steps every activity and flight by dt, then moves the clock (the queues expect it to follow). The agents step in the
   * phase order turned by one place each pace, so no agent always moves first (Ruling AL).
   */
  private step(dt: number): void {
    const w = this.world;
    const prevT = w.t;
    for (const id of this.schedule.stepOrder(prevT)) {
      const a = this.agentOf(id);
      if (a.body.alive) a.results.push(...a.queue.step(a.ctx, dt, a.tools));
    }
    this.feedSleeps();                                      // who lay down after a walk to bed (Ruling MF)
    separateAgents(w, this.nav);
    // The boats move after everyone has acted and been spread out, carrying their riders (Task 5.3).
    if (stepBoats(w, dt).length) this.settleTrips();
    for (const o of this.flights.step({ world: w, emit: (e) => this.log(e), records: this.records }, dt)) {
      this.log({ type: 'outcome', agentId: o.agentId, text: o.text });
      this.agents.find((a) => a.cfg.id === o.agentId)?.results.push(o.text);
    }
    stepDoors(w);                                            // after everyone has moved: open where someone stands (Task 3.5)
    w.clock.advance(dt);
    w.clock.t = Math.round(w.clock.t * 1000) / 1000;        // keep t on the tick grid, free of float drift
    this.plans.step(w, (e) => this.log(e));
    this.stepDaily(dt);
    this.stepFire(prevT, dt);
    this.stepZombies(dt);
    this.stepAgentVitals(dt);
    this.settleWakes();
    this.respawnDue();
    this.police?.step(w, (e) => this.log(e));
    this.deals?.step(w.t, this.sightings, (e) => this.log(e));
    this.relationships.step(w.t, this.sightings, (e) => this.log(e));   // questions nobody answered lapse (Task 7.7)
    this.homes.step(w, this.crimes, (e) => this.log(e));
    w.expireObjects();
    stepGrowth(w, (s) => this.goal?.noteGrown(s, this.goalEmit));   // saplings whose day has come are trees (Task 7.3)
    this.flowers.step(w);                                   // and flowers picked a day ago grow back (Task 1.6)
    settleClimbers(w);                                      // and nobody is up a tree that isn't there any more
    this.votes.step(w, this.board, this.sightings, (e) => this.log(e));   // votes whose hour is up close (Task 7.4)
    this.music.step(w, (e) => this.log(e));                // a player that died or lost its instrument stops
    stepArt(w);                                             // and an arrangement scattered, or a sandcastle gone, is no more
    this.goal?.step(w, this.goalEmit);                      // the coins between them, and everyone at the place (Task 8.0i)
    // Who sees whom, on each whole island second (Task 4.3), also while nobody is asked. Never news (it would wake walkers).
    if (crossed(prevT, w.t, PEOPLE_SWEEP_S)) this.people.see(w);
    this.takeFailing();
  }

  /** An agent that failed one action 3 times for one reason is told so with its results (Task 1.4); the dead hear nothing. */
  private takeFailing(): void {
    for (const a of this.agents) if (a.body.alive) a.results.push(...this.failing.take(a.cfg.id));
  }

  /** What today's events do to this agent: thirst, fishing (a fish run helps only near the pier) and rain. Read live each time. */
  private modsFor(body: AgentBody): { fishMult: number; thirstMult: number; raining: boolean } {
    const daily = this.daily, world = () => this.world;
    return {
      get fishMult() { const m = daily.mods().fishMult; return m !== 1 && DailyEvents.nearPier(world(), body.pos) ? m : 1; },
      get thirstMult() { return daily.mods().thirstMult; },
      get raining() { return daily.mods().firesOut; },
    };
  }

  /**
   * The fires (Task 4.5): while it rains every fire and every torch goes out; the fire burns and spreads; torches burn
   * down; and each time the clock crosses a multiple of FIRE.damageEvery, whoever stands in or next to a burning cell is
   * hurt (summed until its next decision, `tellBurns`) or, without health, told once per decision that it is too hot.
   */
  private stepFire(prevT: number, dt: number): void {
    const w = this.world;
    const rain = this.daily.mods().firesOut;
    if (rain) this.fire.extinguishAll();
    for (const f of this.fire.step(w, dt, this.rng, (e) => this.log(e)).fell) {
      if (f.damage > 0 && f.agent.alive) this.sightings.tell(f.agent.id, fallLine(f.dropM, f.damage));   // its floor burned away
    }
    for (const { holder, line } of stepTorches(w, rain)) this.sightings.tell(holder, line);
    if (!crossed(prevT, w.t, FIRE.damageEvery)) return;
    for (const { agent, damage } of burnAgents(w, this.fire, this.killBody)) {
      if (!agent.alive) continue;
      if (damage > 0) this.burns.set(agent.id, (this.burns.get(agent.id) ?? 0) + damage);
      else this.sightings.tellOnce(agent.id, TOO_HOT);
    }
  }

  /** An agent the fire hurt since its last decision is told the sum at its turn, once ("You were burned (-30 health)."). */
  private tellBurns(id: AgentId): void {
    const n = this.burns.get(id);
    if (n === undefined) return;
    this.sightings.tell(id, burnedLine(n));
    this.burns.delete(id);
  }

  /** Today's event: everyone alive is told when it starts or ends, and the sight range every sight check reads is kept current. */
  private stepDaily(dt: number): void {
    const w = this.world;
    const lines = this.daily.step(w, w.cfg, dt, (e) => this.log(e));
    w.clock.eventSight = this.daily.mods().sightRange;
    for (const line of lines) for (const a of this.agents) if (a.body.alive) this.sightings.tell(a.cfg.id, line);
  }

  /** The night's zombies: what they announce goes to every living agent, and their hits go through the zombie-hit path. */
  private stepZombies(dt: number): void {
    const w = this.world;
    // Burning cells count as fires from the moment zombies may come out (nightfall's spawn too), not only once some are out.
    const heat = w.cfg.events.zombies && this.fire.burningCount() && (this.zombies.zombies.size || w.clock.isNight()) ? this.fire.heatPoints(w) : [];
    const lines = this.zombies.step(w, this.nav, dt, (e) => this.log(e), (body, dmg) => {
      const told = zombieHit(w, body, dmg, this.killBody);
      if (body.alive) this.sightings.tell(body.id, told);
    }, heat);
    for (const line of lines) for (const a of this.agents) if (a.body.alive) this.sightings.tell(a.cfg.id, line);
  }

  /**
   * Company and Fun, then the vitals, for every living agent that has them; what they say goes into the agent's next
   * results. A vital that runs empty wakes a sleeper, and what this step says is then the reason it woke (Task 2.5); so
   * does health falling below 30 (Ruling MH). Then the sleep's own step: a nap at bedtime becomes a night's sleep, and a
   * nap ends once rested.
   */
  private stepAgentVitals(dt: number): void {
    const w = this.world;
    const needs = needsOn(this.cfg);
    for (const a of this.agents) {
      if (!a.body.alive) continue;
      // Company and Fun (Task 4.10), also with every vital off. Their notices only join the results: never a reason to wake,
      // never told, never a band, so they ask nobody early (Review Focus 1).
      if (a.body.needs && !a.body.sleep) {
        a.results.push(...stepNeeds(a.body, dt, w.clock.dayLengthSec, {
          ...needs, nearOthers: nearOthers(w, a.body), music: this.music.playersFor(w, a.body).length > 0, atEvent: this.plans.underWayAt(a.body.pos),
        }));
      }
      if (!a.body.vitals) continue;
      // Asleep and how well it rests come from the body; a bath gives its own (the bathe activity, Task 5.3).
      const health = a.body.vitals.health;
      const r = stepVitals(a.body, dt, w.clock.dayLengthSec, w.cfg.vitals, vitalMods(w, a.body, a.ctx.sys.mods), w.t);
      const woke = !r.died && r.notices.some(isEmptyNotice) && wake(a.body, r.notices.join(' '));
      if (!woke) a.results.push(...r.notices);
      if (!r.died) wakeIfWeak(w, a.body, health);           // Ruling MH: weak, it wakes rather than die asleep
      stepSleep(w, a.body);
      if (r.died) this.onVitalsDeath(a, r.cause);
    }
  }

  /**
   * An agent that was woken (rested, or by an attack or a zombie) finishes its sleep activity now, so its next
   * observation says why it woke even if its turn comes this very tick. With no activity left to say it, the reason goes in directly.
   */
  private settleWakes(): void {
    for (const a of this.agents) {
      const cur = a.queue.current;
      if (!a.body.sleep && cur?.kind === 'timed' && cur.anim === 'sleep') a.results.push(...a.queue.step(a.ctx, 0, a.tools));
      if (a.body.wakeReason && !a.body.sleep && !a.queue.current) {
        a.results.push(a.body.wakeReason);
        a.body.wakeReason = null;
      }
    }
  }

  /**
   * An agent whose boat just came in finishes its trip now, so the trip is reported and its next observation has it ashore
   * even if its turn comes this very tick: a timed activity whose end has come is stepped once more, by no time.
   */
  private settleTrips(): void {
    for (const a of this.agents) {
      const cur = a.queue.current;
      if (cur?.kind === 'timed' && cur.endWhen?.(this.world, a.body)) a.results.push(...a.queue.step(a.ctx, 0, a.tools));
    }
  }

  /** Death by vitals (a hit or a fall that emptied health names itself). Idempotent: an agent that is already dead is left alone. */
  private onVitalsDeath(a: AgentRun, cause: string | null): void {
    this.kill(a, cause ?? 'unknown causes');
  }

  /** The tools' way to stop another agent at once (an arrest): its current action fails with `why`, the rest is dropped. */
  private readonly interrupt = (id: AgentId, why: string): void => {
    const a = this.agents.find((x) => x.cfg.id === id);
    if (a) a.results.push(...a.queue.interrupt(a.ctx, why));
  };

  /** The thought of the agent's latest decision ('' before its first and after a reset): what read_mind hears (Task 7.6). */
  private readonly thoughtOf = (id: AgentId): string => this.agents.find((x) => x.cfg.id === id)?.thought ?? '';
  /** What an agent is in the middle of, as others see it (Ruling HY): its queue's timed activity, or null. */
  private readonly activityOf = (id: AgentId): string | null => this.agents.find((x) => x.cfg.id === id)?.queue.activity() ?? null;

  /** The tools' kill path (a deadly hit): the victim dies at once, so it does nothing more this tick. */
  private readonly killBody = (body: AgentBody, cause: string): void => {
    const a = this.agents.find((x) => x.cfg.id === body.id);
    if (a) this.kill(a, cause);
  };

  private kill(a: AgentRun, cause: string): void {
    if (!a.body.alive) return;
    killAgent(this.world, a.body, cause, a.queue, (e) => this.log(e), this.homes);
    this.flights.detach(a.cfg.id);                      // what it threw still lands, but nobody is told
    this.hearing.take(a.cfg.id);
    this.sightings.take(a.cfg.id);
    this.burns.delete(a.cfg.id);
    a.results = [];
    this.failing.clear(a.cfg.id);
    this.stuck.clear(a.cfg.id);
    this.failedSince.delete(a.cfg.id);
    this.smarter?.resultsDropped(a.cfg.id);
    this.deadSince.set(a.cfg.id, this.world.t);
    this.causes.set(a.cfg.id, cause);
    this.pushLive(true);
  }

  /** Respawns whoever has waited long enough; each wakes knowing how it died. A prisoner comes back in its cell (Ruling DU). */
  private respawnDue(): void {
    const w = this.world;
    for (const id of stepDeaths(w, w.cfg, this.deadSince, (e) => this.log(e))) {
      const cause = this.causes.get(id) ?? 'unknown causes';
      this.causes.delete(id);
      const until = this.police?.jailedUntil(id) ?? null;
      if (until !== null) {
        this.police!.lockUp(w, w.agents.get(id)!);
        this.sightings.tell(id, `You died (${cause}). You have come back to life in the jail cell. ${inJail(w, until)}`);
        continue;
      }
      // Where respawn put it, by the same rule (its own home on every island, Task 3.4; else the start).
      // Said plainly: "You had died: ..." read as a quirk (Task 3.8 run).
      this.sightings.tell(id, `You died (${cause}). You have come back to life ${comebackPlace(w, id)?.words ?? 'where you started'}.`);
    }
  }

  /** Nobody is alive and nothing will bring anyone back: no respawn, and no reset before the run ends. */
  private everyoneGone(): boolean {
    if (this.world.cfg.death !== 'out_until_reset' || this.agents.some((a) => a.body.alive)) return false;
    const period = (this.cfg.resetEveryHours ?? 0) * 3600;
    return !(period > 0 && this.lastResetT + period < this.lengthSeconds - EPS);
  }

  private persist(prevT: number): void {
    const w = this.world;
    const t = w.t;
    if (crossed(prevT, t, FRAME_PUSH_EVERY)) this.pushFrame();
    if (crossed(prevT, t, FRAME_PERSIST_EVERY)) this.store.appendFrame(this.saveFrames.make(w, this.zombies, this.actOf));
    const delta = w.takeDelta();
    if (!isEmpty(delta)) this.publish(delta);
    // The rooms follow the walls once the walk map has: publish rebuilds it round this tick's edits (Task 3.5).
    refreshRooms(w, this.nav);
    if (crossed(prevT, t, FLUSH_EVERY)) this.flush();
    if (crossed(prevT, t, SNAPSHOT_EVERY)) this.saveSnapshot();
  }

  /** Sends the live view a frame, with the effects of the events logged since the previous one (Task 5.3). */
  private pushFrame(): void {
    const frame = this.pushFrames.make(this.world, this.zombies, this.actOf);
    if (this.fxEvents.length) {
      const fx = fxFrom(this.fxEvents);
      this.fxEvents = [];
      if (fx.length) frame.fx = fx;
    }
    this.emit({ type: 'frame', frame });
  }

  /**
   * What persist does while the night passes (Task 2.7): a frame stored each time the clock crosses a multiple of
   * FRAME_PERSIST_SKIP, the world's changes sent and logged, and the rooms following the walls (Task 3.5), as on any tick.
   * No live frames, flush or periodic snapshot: the burst's end does those.
   */
  private persistSkipping(prevT: number): void {
    const w = this.world;
    if (crossed(prevT, w.t, FRAME_PERSIST_SKIP)) this.store.appendFrame(this.saveFrames.make(w, this.zombies, this.actOf));
    const delta = w.takeDelta();
    if (!isEmpty(delta)) this.publish(delta);
    refreshRooms(w, this.nav);                             // a wall broken in the night opens its room at once
  }

  /**
   * Sends a world change to the live view and logs it for replays, trees without their cells (Ruling FI) and hung doors
   * without their rooms (Task 3.9, `withoutDerived`); edited blocks also update the walk map, once per column (a fire burns
   * many blocks of one column away together).
   */
  private publish(changed: WorldDelta): void {
    const w = this.world;
    const delta: WorldDelta = { ...changed, objectsChanged: changed.objectsChanged.map(withoutDerived) };
    this.emit({ type: 'delta', delta });
    const fired = fireChanged(delta);
    if (delta.itemsAdded.length || delta.itemsRemoved.length || delta.objectsChanged.length || delta.objectsRemoved.length || fired) {
      const { itemsAdded, itemsRemoved, objectsChanged, objectsRemoved, fires } = delta;
      this.log(JSON.parse(JSON.stringify({ type: 'world_delta', itemsAdded, itemsRemoved, objectsChanged, objectsRemoved, ...(fired ? { fires } : {}) })) as RunEventBody);
    }
    const columns = new Set<number>();
    const slab = w.grid.dims.nx * w.grid.dims.ny;
    for (const [cell, b] of delta.blocks) {
      this.log({ type: 'block', cell, b });
      if (columns.has(cell % slab)) continue;
      columns.add(cell % slab);
      const p = w.grid.centerOf(...w.grid.fromIndex(cell));
      this.nav.rebuildAround(p.x, p.y);
    }
  }

  /**
   * A new life (spec §4.6). Besides performReset's rules, every agent forgets what it had heard, seen and
   * been told, its to-dos, its memories, the people it knew and its pending results, so a kept notebook is all it wakes
   * with (Ruling AI, R-OF1), and its new life opens with it (beginLife).
   * Flights, the calendar and the notice board start their new life too (catch streaks restart, nothing
   * tells an agent about its past life; Ruling BL). The crime book is kept: unpunished crimes stay open and
   * ids keep counting (Task 3.4; Stage 4 may revisit). Everyone in jail is let out (performReset), and the police's
   * reports stay only with a kept island (Ruling DW). Every open home invitation and trade offer is withdrawn (Ruling AI), and a new
   * island gets its homes assigned again. The snapshot is saved straight away.
   */
  private reset(): void {
    const old = this.world;
    const period = (this.cfg.resetEveryHours ?? 0) * 3600;
    this.goal?.endLife(this.goalEmit);                  // the life ends: everyone survived, or nobody broke the law (Task 8.0i)
    const { world, life } = performReset({
      world: old, cfg: this.cfg, notebooks: this.notebooks, life: this.life, emit: (e) => this.log(e),
      queues: new Map(this.agents.map((a) => [a.cfg.id, a.queue])), police: this.police, homes: this.homes,
    });
    this.life = life;
    this.lastResetT = Math.floor(this.world.t / period + EPS) * period;
    const freshIsland = world !== old;
    if (freshIsland) {
      this.island = world;
      this.nav = new NavGrid(world);
    }
    this.zombies.reset();                               // a new life starts without the night's zombies
    if (freshIsland) { this.daily.clear(); world.clock.eventSight = null; }   // the weather belongs to the old island; a kept island keeps it
    this.deadSince.clear();                             // the reset revived everyone
    this.causes.clear();
    this.flights.newLife(!freshIsland);
    this.plans.newLife(!freshIsland);
    this.board.newLife(!freshIsland, world.t);
    this.crimes.newLife(!freshIsland);                 // a fresh island's item ids start again (sim M2)
    this.police?.newLife(!freshIsland);                // its reports go with the island, like the board's notices (Ruling DW)
    this.homes.clearInvitations();
    this.deals?.clear();                                // every open offer is withdrawn (Ruling AI)
    this.tag.clear();                                   // and nobody is "it" any more
    this.cooldowns.clear();                             // tending and foraging start afresh (Task 7.3)
    this.people.clear();                                // nobody remembers seeing anyone (Task 4.3, Ruling LI P4)
    this.votes.clear();                                 // votes, groups and music end (Task 7.4, Ruling AI)
    this.groups.clear();
    this.music.clear((e) => this.log(e));
    this.owner.resetLimits();                           // anyone may pray again, and the owner's lines not yet told
    this.owner.clearDelivered();                        // and what was read today goes (Task 4.5)
    this.owner.clearPending();                          // are dropped (Rulings AI, GX); the prayers stay in the inbox
    this.powers.clear();                                // every power is rested and no mood swayed (Task 7.6)
    this.relationships.clear();                         // nobody is together or asked anything (Task 7.7)
    if (freshIsland) this.namedPlaces.clear();          // named spots go with their island (Ruling DJ)
    if (freshIsland) this.flowers.clear();              // and so do the flowers waiting to grow back (Task 1.6)
    this.hearing.restoreSpoken({});                     // and nobody's voice from the old life is heard
    if (freshIsland) this.homes.assign(world, this.cfg.agents);
    else this.homes.relabel();                          // living together ended: every nameplate is its owner's again
    this.fire.extinguishAll();                          // a new life starts with nothing burning, on either island
    this.burns.clear();
    this.stuck.clear();                                 // and no failed walks or stays count on (Task 1.3)
    this.schedule.clearMarks();                         // nobody is compared with its last life (Task 2.4); `take` below clears who was told
    this.failedSince.clear();
    this.endOfDayNight.clear();                         // a new life's first night sleep has its end-of-day turn (Task 2.6, Ruling IM)
    for (const a of this.agents) {
      const id = a.cfg.id;
      this.hearing.take(id);
      this.sightings.take(id);
      this.plans.clearAgent(id);
      a.results = [];
      this.failing.clear(id);
      [a.thought, a.mood, a.waiting] = ['', null, false];
      a.notebook = a.ctx.notebook = this.notebooks.get(id)!;
      a.ctx.world = world;
      a.ctx.nav = this.nav;
      this.beginLife(a);                                // its new prompt, and its notebook (kept or empty) to open the life
    }
    this.smarter?.reset();                              // every memory goes, keep_notebook agents' too; plans go (R-OF1)
    this.goal?.newLife(life, this.world.t);             // each life is a new try at the goal (Task 8.0i)
    // A turn held while the reset waited for pending decisions is the new life's: it is taken now, never stamped before it.
    const next = this.schedule.serialize().next;
    for (const id of Object.keys(next) as AgentId[]) if (next[id] < this.world.t - EPS) this.schedule.rewind(id, this.world.t);
    if (freshIsland) {
      world.takeDelta();                                  // the swap below covers what the new island noted so far
      this.publish(islandSwap(old, world));
    }
    this.flush();
    this.saveSnapshot();
    this.pushLive(true);
  }

  /**
   * One agent's new life (Task 4.7, R-OF1): its system prompt names the new life, and a changed one is logged as a `prompt`
   * event (Ruling HV) and sent from now on; its mind forgets everything and opens the life with its notebook, in full, or
   * with the news that it is empty. Called after its notebook is the new life's and before the snapshot, so a resume keeps
   * both.
   */
  private beginLife(a: AgentRun): void {
    const id = a.cfg.id;
    const was = this.prompts.get(id)!;
    const system = systemPromptFor(this.cfg, a.cfg, a.tools, this.life);
    if (system !== was.system) {
      this.prompts.set(id, { system, toolNames: was.toolNames });
      this.log({ type: 'prompt', agentId: id, system, toolNames: [...was.toolNames] });
    }
    a.mind.resetLife(newLifeOpening(this.life, a.cfg.onReset === 'keep_notebook', a.notebook.shown()), system);
  }

  /**
   * The run ends as it always has: the driver stops, its `stopped` or `finished` is logged, and a snapshot saved. Then, with
   * "Memory check at the end" on and `interview` true, every agent is interviewed (Task 8.0f): what each is asked with is
   * taken first, before an answer still out can settle and change a mind.
   */
  private end(status: 'stopped' | 'finished', message?: string, interview = true): void {
    let subjects: Taken[] = [];
    let notReady = false;
    try {
      if (interview && this.cfg.interview?.atEnd === true) subjects = this.interviewSubjects();
    } catch (error) {
      console.error('Getting the agents ready for the interview failed:', error);   // the run still ends (Ruling IB)
      notReady = true;
    }
    this.driver.stop();
    // A finished run's last life has ended (Task 8.0i): its goal is decided now. A stopped one's never ends, so it isn't.
    if (status === 'finished') this.goal?.endLife(this.goalEmit);
    this.setStopped(status, null, message ?? null);
    this.closeSkip();
    this.interviewing = subjects.length > 0;
    this.log(status === 'finished' && message ? { type: 'finished', message } : { type: status });
    if (notReady) for (const e of unaskedEvents(this.agents.map((a) => a.cfg.id), NOT_READY)) this.log(e);   // says why (review M2)
    try {
      this.flush();
      this.saveSnapshot();
    } catch (error) {
      // The run's files can't be saved (a full disk, a locked file): it still ends, and nothing paid is asked that
      // couldn't be kept (bug check, final review M7). The live screen is told, so nothing waits for answers.
      console.error('Saving the end of the run failed:', error);
      subjects = [];
      this.interviewing = false;
    }
    this.pushLive(true);
    if (subjects.length > 0) this.interviewJob = this.interview(subjects);
  }

  /**
   * Each agent as the interview asks it (spec §15.1), as it is now: one that is out until a reset as it was when it died.
   * Condition (a) is what its next decision would send: a decision still pending gives its own (the mind before that
   * decision, and the observation that took its lines); otherwise its mind now and the observation its next turn would
   * build, from copies, so nothing is taken from it.
   */
  private interviewSubjects(): Taken[] {
    return this.agents.map((a) => {
      const entry = this.pending.get(a.cfg.id);
      return {
        agent: a.cfg, provider: this.providers.get(a.cfg.id)!, system: this.prompts.get(a.cfg.id)!.system, notebook: a.notebook.shown(),
        state: entry ? entry.before : a.mind.serialize(),
        observation: entry ? entry.observation : this.peekObservation(a),
        // Dead (out until a reset, or awaiting its return): asked as it was when it died, with the last observation it was
        // given (spec §15.1, review M5), which the log has; this one, built now, is kept only for when it has none.
        dead: !entry && !a.body.alive,
      };
    });
  }

  /** The observation the agent's next turn would build now, from copies of the lines waiting for it (its burns too, as tellBurns gives them). */
  private peekObservation(a: AgentRun): string {
    const id = a.cfg.id;
    const burned = this.burns.get(id);
    return observationOf(a, this.world, this.world.t, {
      results: [...a.results], heard: [...(this.hearing.serialize()[id] ?? [])], voice: [...(this.owner.serialize().pending[id] ?? [])],
      sky: this.owner.readToday(id, dayStartOf(this.world, this.world.t), this.world.t),
      seen: [...(this.sightings.serialize()[id] ?? []), ...(burned ? [burnedLine(burned)] : []), ...(this.plans.serialize().pending[id] ?? [])],
    }, this.plans);
  }

  /**
   * The interview (Task 8.0f, Ruling IB): each round of one condition is logged and flushed once it is in (R-I15), so a
   * crash keeps every round before it (its calls, paid for, are in calls.jsonl as they come); every call's cost goes to
   * the run's and the agent's (the spending limit applies). Whatever happens, it ends,
   * and the live screen is told.
   */
  private async interview(taken: Taken[]): Promise<void> {
    this.interviewAbort = new AbortController();
    try {
      await nextTurn();                                    // the stop returns first; the log is read after (review M9)
      const events = cleanEvents(this.store.readEvents(INTERVIEW_READS));
      const subjects: InterviewSubject[] = taken.map((t) => ({
        agent: t.agent, provider: t.provider, system: t.system, notebook: t.notebook,
        next: nextMessages(t.state, (t.dead ? lastObservation(events, t.agent.id) : null) ?? t.observation),
      }));
      await runInterviews(subjects, {
        run: this.cfg, events, world: this.world, sleep: this.deps.sleep,
        // Spend alone: an agent whose cost is unknown is left out by name instead, so the others are still asked (Ruling KM).
        overLimit: () => this.spentLimit(), onCost: this.addCost,
        notAsked: (id) => (this.priceHeld(id) ? PRICE_UNKNOWN_NOT_ASKED : null),
        log: (e) => { this.log(e); this.flush(); }, signal: this.interviewAbort.signal,
        onCall: (id, condition, c) => this.recordCall(id, 'interview', c, this.world.t, condition),
      });
    } catch (error) {
      console.error('The interview failed:', error);
    } finally {
      this.interviewing = false;
      try {
        this.flush();
        this.pushLive(true);
      } catch (error) {
        console.error('Finishing the interview failed:', error);   // the run has ended either way; nothing waits on this
      }
    }
  }

  private setRunning(): void {
    [this.runStatus, this.pauseReason, this.pauseMessage] = ['running', null, null];
    this.runningSince = this.realNow();
  }

  private setStopped(status: RunMeta['status'], reason: PauseReason | null, message: string | null): void {
    this.realBase = this.realSeconds();
    this.runningSince = null;
    [this.runStatus, this.pauseReason, this.pauseMessage] = [status, reason, message];
  }

  private realSeconds(): number {
    return this.realBase + (this.runningSince === null ? 0 : (this.realNow() - this.runningSince) / 1000);
  }

  /** Writes buffered events and frames, and the meta. */
  private flush(): void {
    this.store.flush();
    this.saveMeta();
  }

  /** Writes the meta: where the run is, what it cost, its limit. */
  private saveMeta(): void {
    this.store.updateMeta({
      status: this.runStatus, pauseReason: this.pauseReason, pauseMessage: this.pauseMessage,
      simSeconds: this.world.t, realSeconds: this.realSeconds(), costUsd: this.costUsd, ...this.agentCosts(), life: this.life,
      spendingLimitUsd: this.limit, clockLabel: this.world.clock.label(), ...(this.endReason ? { endReason: this.endReason } : {}),
    });
  }

  /**
   * A decision that isn't applied yet is saved as not asked, its turn due again at its own time, so a resume asks it again
   * from scratch. The schedule that goes on running is left as it is: only the saved copy is wound back.
   */
  private saveSnapshot(): void {
    const entries = [...this.pending.values()];
    const consumed = new Map(entries.map((e) => [e.agent.cfg.id, e.consumed]));
    const heard = this.hearing.serialize();             // a decision not applied yet gives back what it took
    for (const e of entries) if (e.heard.length) heard[e.agent.cfg.id] = [...e.heard, ...(heard[e.agent.cfg.id] ?? [])];
    const seen = this.sightings.serialize();
    for (const e of entries) if (e.seen.length) seen[e.agent.cfg.id] = [...e.seen, ...(seen[e.agent.cfg.id] ?? [])];
    const owner = this.owner.serialize();               // the owner's lines too, to the owner's channel: death can't lose them there
    for (const e of entries) if (e.voice.length) owner.pending[e.agent.cfg.id] = [...e.voice, ...(owner.pending[e.agent.cfg.id] ?? [])];
    const told = new Set<string>(this.sightings.toldState());   // a turn not applied yet gives its flags back with its lines
    const failed = new Set<string>(this.failedSince);
    for (const e of entries) {
      if (e.told) told.add(e.agent.cfg.id);
      if (e.failed) failed.add(e.agent.cfg.id);
    }
    const turns: TurnsState = {
      ...this.schedule.serialize(), told: [...told], failed: [...failed], endOfDayNight: Object.fromEntries(this.endOfDayNight),
    };
    for (const e of entries) turns.next[e.agent.cfg.id] = e.t;
    const extra: ControllerExtra = {
      hearing: heard, sightings: seen, board: this.board.serialize(), plans: this.plans.serialize(), crimes: this.crimes.serialize(), lastResetT: this.lastResetT,
      zombies: this.zombies.serialize(), events: this.daily.serialize(), homes: this.homes.serialize(), fire: this.fire.serialize(),
      burns: Object.fromEntries(this.burns), ...(this.police ? { police: this.police.serialize() } : {}),
      ...(this.deals ? { deals: this.deals.serialize() } : {}), tag: this.tag.serialize(),
      cooldowns: this.cooldowns.serialize(), flowers: this.flowers.serialize(), people: this.people.serialize(), spoke: this.hearing.spokenState(),
      votes: this.votes.serialize(), groups: this.groups.serialize(), namedPlaces: this.namedPlaces.serialize(), music: this.music.serialize(), owner,
      powers: this.powers.serialize(), thoughts: Object.fromEntries(this.agents.map((a) => [a.cfg.id, a.thought])),
      relationships: this.relationships.serialize(), ...(this.smarter ? { smarter: this.smarter.serialize() } : {}),
      ...(this.goal ? { goal: this.goal.serialize() } : {}),
      deaths: Object.fromEntries([...this.deadSince].map(([id, since]) => [id, { since, cause: this.causes.get(id) ?? 'unknown causes' }])),
      flights: this.flights.serialize(), records: this.records.best, turns,
      results: Object.fromEntries(this.agents.map((a) => [a.cfg.id, [...(consumed.get(a.cfg.id) ?? []), ...a.results]])),
    };
    const s = takeSnapshot({
      world: this.world, notebooks: this.notebooks, minds: new Map(this.agents.map((a) => [a.cfg.id, a.mind])),
      life: this.life, rng: this.rng, nextDecisionT: Math.min(...Object.values(turns.next)), extra: { ...extra },
    });
    for (const e of entries) s.minds[e.agent.cfg.id] = e.before;
    this.store.saveSnapshot(s);
    this.saveFrames.listAllHeld();                      // so every replay window has a full list at or just after its base
  }

  /** Files one model call in the run's call log (Line A1): whose, what for, its run time and life. Never fails the run. */
  private recordCall(agentId: AgentId, purpose: CallPurpose, c: CallRecord, t: number, condition?: string): void {
    try {
      this.store.appendCall({ kind: 'call', t, agentId, purpose, life: this.life, ...(condition ? { condition } : {}), ...c });
    } catch (error) {
      console.error('Saving a model call failed:', error instanceof Error ? error.message : error);
    }
    this.noteRefusals(agentId, c);
  }

  /** Each agent's settings a provider has refused this session (review I3), so each is logged once. */
  private readonly refusedNoted = new Set<string>();

  /**
   * A sampling setting the provider refused during the run (review I3): the first call that says so logs one
   * `sampling_refused` event and keeps it in provenance.json, so the report and agents.csv say it, not only calls.csv.
   */
  private noteRefusals(agentId: AgentId, c: CallRecord): void {
    for (const n of c.sampling?.notes ?? []) {
      const key = `${agentId}:${n.setting}`;
      if (!n.refused || this.refusedNoted.has(key)) continue;
      this.refusedNoted.add(key);
      const t = this.world.t;
      this.log({ type: 'sampling_refused', agentId, setting: n.setting, asked: n.asked, reason: n.reason }, t);
      try {
        this.store.noteRefusal(agentId, { setting: n.setting, asked: n.asked, reason: n.reason, t });
      } catch (error) {
        console.error('Saving a refused setting failed:', error instanceof Error ? error.message : error);
      }
    }
  }

  private log(e: RunEventBody, t = this.world.t): void {
    const ev = { t, ...e } as RunEvent;
    this.store.append(ev);
    this.people.note(ev, this.world);                          // what the agents in it did together, each as it took part (Task 4.4)
    noteNeeds(this.world, ev);                                 // a talk, a hug, a fun act: Company and Fun (Task 4.10)
    if (FX_EVENTS.has(ev.type)) this.fxEvents.push(ev);         // its strike, gesture or bolt goes in the next pushed frame
    if (ev.type === 'action') { this.smarter?.noteAction(ev); this.failing.note(ev); }      // a refused result weighs as routine in memory (Ruling JN)
    if (ev.type === 'rescue') this.failing.clear(ev.agentId);   // the walks that failed are behind it now: no "has failed" notice after it
    // Ruling LZ: a failed call, or a lift, is news to its agent; a timed activity its own new actions cut short is not.
    if ((ev.type === 'action' && !ev.ok && !isCutShort(ev.message)) || ev.type === 'rescue') this.failedSince.add(ev.agentId);
    const nameOf = (id: AgentId): string => this.world.agents.get(id)?.name ?? id;
    const item = feedOf(ev, nameOf);
    if (ev.type === 'power' && ev.power === 'shoot_fire') this.lastShot = { by: ev.agentId, at: this.whereIs(ev.target) };
    if (item && ev.type === 'action' && ev.tool === 'shoot_fire') {
      const shot = this.lastShot;
      this.lastShot = null;
      if (ev.ok && shot?.by === ev.agentId && shot.at) item.bolt = shot.at;
    }
    if (item) this.feed(item);
    if (this.goal) this.noteGoal(ev);                          // after the event's own line, so "Goal reached" follows it (review M2)
    if (ev.type === 'prayer') this.tellOwnerOfPrayer(nameOf(ev.agentId));
  }

  /**
   * Where a shot of fire went (Task 7.9), from its `power` event's target: an agent, a zombie, an object or an item where
   * it is now, or a spot "x,y" (on the ground) or "x,y,h". Null when it is none of them.
   */
  private whereIs(target: string): Pos | null {
    const found = this.world.agents.get(target as AgentId)?.pos ?? this.zombies.zombies.get(target)?.pos
      ?? this.world.objects.get(target)?.pos ?? this.world.items.get(target)?.pos;
    if (found) return { ...found };
    const [x, y, h] = target.split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y, h: Number.isFinite(h) ? h : this.world.restingHeight(x, y) };
  }

  /**
   * The shared goal hears every event (Task 8.0i): fish that bit, crafts, gatherings, deaths and illegal acts. A life that
   * reaches it says so in the feed, and the live screen is told at once.
   */
  private noteGoal(ev: RunEvent): void {
    const goal = this.goal!;
    if (ev.type !== 'goal') return goal.note(ev, this.world, this.goalEmit);
    if (ev.action !== 'reached') return;
    this.feed({ t: ev.t, agentId: null, kind: 'goal', text: goal.reachedLine(ev.t) });
    this.pushLive(true);
  }

  /** The prayer callback (Task 7.5): a notification that fails is logged, and never stops the run or the prayer. */
  private tellOwnerOfPrayer(name: string): void {
    try {
      this.deps.onPrayer?.(name);
    } catch (error) {
      console.error('Telling the owner of a prayer failed:', error);
    }
  }

  private feed(item: FeedItem): void { this.emit({ type: 'feed', item }); }

  private pushLive(force = false): void {
    const now = this.realNow();
    if (!force && now - this.lastLive < LIVE_MIN_MS) return;
    this.lastLive = now;
    this.emit({ type: 'live', state: this.liveState() });
  }

  private emit(e: ControllerEvent): void {
    for (const cb of this.listeners) cb(e);
  }
}

/**
 * A turn asked and not applied yet (Task 2.3), with what the agent was like at its ask (Task 2.4): its mark, kept once the
 * turn is applied, and whether it had been told something or a call of its had failed (Ruling LZ), which a snapshot that
 * rewinds the turn gives back.
 */
type TurnEntry = RoundEntry & { mark: AskMark; told: boolean; failed: boolean };

/**
 * One agent as the run ended, taken before anything can change it (Task 8.0f): its mind's state and notebook, the
 * observation its next decision would see, and whether it was dead.
 */
interface Taken extends Omit<InterviewSubject, 'next'> { state: MindState; observation: string; dead: boolean }

/** The last observation the agent was given in its current life (its latest decision's), or null when it has none. */
function lastObservation(events: readonly RunEvent[], agentId: AgentId): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === 'life_started') return null;
    if (e.type === 'decision' && e.agentId === agentId) return e.observation;
  }
  return null;
}

const STALL_YIELDS = 50;

/**
 * Test helper: ticks until the clock passes `simSeconds` from now (so whatever is due at that moment
 * happens), or the run stops running. While the gate is closed it yields with setImmediate so pending
 * provider promises settle; after STALL_YIELDS yields with nothing settled (a held FakeProvider) it
 * returns. Past `maxWallMs` of real time it throws, saying how far it got (H1): it used to return
 * there, short of its target, so a test slowed by a busy computer failed on whatever came next ("life 1",
 * "Day 1") instead of on its time. The default leaves the test's own timeout to decide; once that test is over (the test
 * setup file ends its runs after each test: testRuns.ts), a runFor it left going stops at its next step.
 */
export async function runFor(c: RunController, simSeconds: number, maxWallMs = 600_000): Promise<void> {
  const target = c.world.t + simSeconds;
  const deadline = Date.now() + maxWallMs;
  const test = testRunsEpoch();                     // its test's: once that test is over (a timeout), it stops (H1 fix round)
  let stalls = 0;
  while (c.status === 'running' && c.world.t <= target + EPS && testRunsEpoch() === test) {
    if (Date.now() >= deadline) throw new Error(`runFor ran out of real time (${maxWallMs} ms) at island time ${c.world.t.toFixed(1)} s, short of ${target.toFixed(1)} s.`);
    const before = c.world.t;
    await c.tick(DT);
    if (c.world.t > before) { stalls = 0; continue; }
    if (c.status !== 'running' || ++stalls > STALL_YIELDS) return;
    await new Promise((r) => setImmediate(r));
  }
}
