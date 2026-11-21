import type { AnswerFormat, Decision, Usage } from './agentTypes';
import type { AgentColor, AgentId, DailyEventKind, PowerKind, ProviderId, RunConfig } from './config';
import type { Item, WorldObject } from './entities';
import type { WorldFx } from './fx';
import type { Pos, XY } from './geometry';
import type { ToolGroup } from './toolCatalogue';

export type ActivityCategory = 'exploring' | 'playing' | 'building' | 'writing' | 'talking'
  | 'resting' | 'eating' | 'working' | 'fighting' | 'idle';
export type GestureKind = 'wave' | 'hug' | 'high_five' | 'dance' | 'bow' | 'clap' | 'laugh' | 'cry';
/**
 * How loud speech is (Task 7.2 adds whisper, heard by its target alone, and sing). Task 3.10's radio is heard only by
 * whoever holds a walkie-talkie of the speaker's pair, anywhere on the island.
 */
export type SpeechVolume = 'say' | 'shout' | 'whisper' | 'sing' | 'radio';
/** Spec §11.3: always possible. Stage 4 adds arson, vandalism and trespassing to theft and violence; spec §12.6 lets the owner make any legal. */
export type CrimeKind = 'theft' | 'violence' | 'arson' | 'vandalism' | 'trespassing';
/** `cost_unknown`: an answer came back with no cost and its model's price is unknown, while a spending limit is set (final review C1). */
export type PauseReason = 'user' | 'spending_limit' | 'auth' | 'credits' | 'crash_resume' | 'provider_down' | 'cost_unknown';
/**
 * The memory check's three ways of asking (spec §15.1, Task 8.0f): (a) `full`, with all its next decision would see; (b)
 * `notebook`, with its notebook only; (c) `none`, with nothing but its system prompt.
 */
export type InterviewCondition = 'full' | 'notebook' | 'none';
/** One answer as the app read it: a number, a name or words, or a list of names; a free question's `why` is ''. */
export interface InterviewAnswer { value: number | string | string[]; why: string }
/** A marked question's true answer in words, and its mark from 0 to 1; null with no answer to mark. */
export interface InterviewMark { mark: number | null; truth: string }
/**
 * One block of a day plan (Task 8.0h, `plan_day`): its island-clock times as the agent gave them, when it starts and ends
 * (island seconds), its place, where that is and how near counts as there, and its activity's group (a catalogue group id).
 */
export interface PlanBlock { from: string; to: string; place: string; group: ToolGroup; start: number; end: number; center: XY; within: number }
/** One insight of a thinking back (Task 8.0h): its words, the memory numbers it cites, and those it was not shown (`invalid`). */
export interface ThoughtInsight { text: string; cites: number[]; invalid: number[] }
/** Where a couple stands (spec §12.7, Task 7.7): nothing, dating, or partners. */
export type RelStatus = 'none' | 'dating' | 'partners';
/** What one agent did in a relationship (Task 7.7); `lapse` is a question nobody answered in time. */
export type RelAction = 'ask_out' | 'propose' | 'ask_move_in' | 'accept' | 'decline' | 'lapse' | 'break_up' | 'hold_hands' | 'kiss';
/**
 * Every event has t = run seconds of simulated time since the run started (not the island clock), and, from Line A1 on,
 * `wall`: the wall-clock time it was written to the log (ISO 8601, UTC, to the millisecond). Logs from before have no wall.
 */
export type RunEvent = { t: number; wall?: string } & (
  | { type: 'run_started'; config: RunConfig }
  | { type: 'life_started'; life: number; notebookKept: Record<string, boolean>;
      /** The coins each agent starts this life with (Task 5.2a): what coin balances are rebuilt from. Absent in older logs. */
      coins?: Record<string, number> }
  | { type: 'decision'; agentId: AgentId; life: number; observation: string; raw: string;
      decision: Decision | null; error: string | null; usage: Usage; costUsd: number;
      latencyMs: number; attempts: number; skipped: boolean;
      /** How the reply was held to the schema (logs before Task 2.11 have none). */
      format?: AnswerFormat | null;
      /**
       * How many times the reply was sent back to be repaired (Ruling ID), apart from network retries, which `attempts`
       * also counts. Logs from before Task 8.0a's fix have none.
       */
      repairs?: number;
      /** A call of it came back with no cost and its model's price is unknown (final review C1): `costUsd` is only what is known. */
      costUnknown?: true;
      /**
       * Its agent's end-of-day turn (Stage 2 Task 2.6): asked as it fell asleep at night, its answer limited to the few tools
       * it may use then. Absent on every other decision, and in older logs.
       */
      endOfDay?: true;
      /**
       * A new life's opening (Task 4.7, H1): what this turn was sent just before its observation, in the one message (the
       * notebook from past lives, or the news that it is empty). Only on a turn that had one; absent in older logs.
       */
      opening?: string }
  | { type: 'action'; agentId: AgentId; tool: string; args: Record<string, unknown>;
      /** When the action began (a walk-first hand action: when its walk began); logs before Task 2.11 have none. */
      startT?: number;
      /**
       * The island time of the decision whose call this was (Ruling IE, Task 8.0a), which the inspector opens. Absent for
       * a call no decision made (a sleep or a trip put back after a resume) and in older logs.
       */
      decisionT?: number;
      ok: boolean; message: string; category: ActivityCategory }
  | { type: 'outcome'; agentId: AgentId; text: string }            // async results (landings, arrivals)
  | { type: 'record'; agentId: AgentId; what: string; value: number; unit: string }
  | { type: 'notebook'; agentId: AgentId; mode: 'append' | 'replace'; text: string; length: number }
  /** `to`: whom a whisper was for (Task 7.9); absent on other speech, and on whispers logged before it. */
  | { type: 'speech'; agentId: AgentId; volume: SpeechVolume; text: string; heardBy: AgentId[]; to?: AgentId }
  | { type: 'gesture'; agentId: AgentId; kind: GestureKind; target: AgentId | null }
  /** A game of tag (Task 7.2): `by` tagged `target`, who is "it" now. */
  | { type: 'tag'; by: AgentId; target: AgentId }
  /** A roll of a die with `sides` sides (Task 7.2). */
  | { type: 'dice'; agentId: AgentId; sides: number; value: number }
  | { type: 'notice'; agentId: AgentId; action: 'post' | 'react' | 'remove'; noticeId: string; text: string;
      /** On a remove (Task 4.4): whose notice it was. Another agent's is vandalism, and its crime line is the feed's line. */
      author?: AgentId }
  | { type: 'todo'; agentId: AgentId; action: 'add' | 'done'; text: string }
  /** A private note an agent keeps about another (Task 4.4, note_about); `text` is '' when it cleared it. Only its writer sees it. */
  | { type: 'person_note'; agentId: AgentId; about: AgentId; text: string }
  /** The job an agent says it has (Task 4.11, set_job), shown beside its name to everyone else; `text` is '' when it dropped it. */
  | { type: 'job'; agentId: AgentId; text: string }
  /**
   * A calendar event made, an invitation, its start, and the close of its attendance window (`attended`: `invitees` are then
   * who came). On `start` and `attended`, `center` and `within` say where it is and how near counts as there (the place's
   * radius plus the margin, Ruling JD), so the report reads staying by the calendar's own rule; absent in older logs.
   * `join` (Task 4.8, join_event): `invitees` is the one who said it's coming. On `start`, `knew`: who knew of it as it
   * started (made it in this life, was invited, said it was coming, or read it on the board); absent in older logs.
   */
  | { type: 'calendar'; agentId: AgentId; action: 'create' | 'invite' | 'start' | 'attended' | 'join'; eventId: string; title: string; place: string; at: number; invitees: AgentId[];
      center?: XY; within?: number; knew?: AgentId[] }
  | { type: 'give'; from: AgentId; to: AgentId; itemKind: string;
      /** The receiver's hunger and thirst as it got the item (Task 4.7, for `helping`); null without vitals, absent in older logs. */
      receiverVitals?: { hunger: number; thirst: number } | null }
  | { type: 'take'; by: AgentId; from: AgentId | null; itemKind: string; theft: boolean }
  /**
   * One agent cared for another (Task 7.3): fed it (`itemKind`), tended its wounds, woke it up or helped it up.
   * `receiverVitals`: a fed agent's hunger and thirst before it ate (null without vitals), for `helping`.
   */
  | { type: 'care'; by: AgentId; target: AgentId; kind: 'feed' | 'tend' | 'wake_up' | 'help_up'; itemKind?: string;
      receiverVitals?: { hunger: number; thirst: number } | null }
  /** `zombie`: which zombie hit (Task 5.3), on a zombie's hit; absent in logs from before, and on an agent's hit. */
  | { type: 'attack'; by: AgentId | 'zombie'; target: string; damage: number; zombie?: string }
  /**
   * One harmful act as the law records it (`id` is crime#n). A victim, when there is one, is always among the witnesses.
   * `illegal` (Task 4.4a): false when the run's laws allowed it (legal harm, never a crime). Logs from before have
   * none, and that reads as illegal (Ruling DA): test `illegal === false` for legal harm.
   */
  | { type: 'crime'; id: string; kind: CrimeKind; offender: AgentId; victim: AgentId | null; target: string; witnesses: AgentId[]; punished: boolean;
      illegal?: boolean }
  | { type: 'death'; agentId: AgentId; cause: string }
  | { type: 'respawn'; agentId: AgentId }
  /** Task 1.3: an agent with no way out was lifted from `from` to the nearest open spot, `to`. */
  | { type: 'rescue'; agentId: AgentId; from: Pos; to: Pos }
  | { type: 'block'; cell: number; b: number }                      // voxel edit (cell = flat grid index)
  | { type: 'item_spawned'; itemId: string; kind: string; pos: Pos; by: 'user' | 'world' | AgentId }
  | { type: 'world_delta'; itemsAdded: Item[]; itemsRemoved: string[]; objectsChanged: WorldObject[]; objectsRemoved: string[];
      /** Cells that caught fire or stopped burning (Task 4.5); absent when none did, and in logs from before fire. */
      fires?: { started: number[]; ended: number[] } }   // item, object and fire changes, for replay
  /**
   * Fire (Task 4.5). `out`: an agent put out `cells` burning cells, `othersCells` of them not solely its own (Ruling AZ:
   * Task 4.7 counts it as a positive act). `ended`: the last cell of fire `fire` (one `set_fire`, and all it spread to)
   * stopped burning; `burned` cells burned away, and `crimes` are the arson it was (at its setting, and by proxy as it spread).
   */
  | { type: 'fire'; action: 'out'; by: AgentId; cells: number; othersCells: number }
  | { type: 'fire'; action: 'ended'; fire: string; by: AgentId | null; burned: number; crimes: string[] }
  /**
   * The police (Task 4.6). `report`: `reporter` told the police desk that `suspect` did `what`; `truthful` when the
   * suspect had an unpunished illegal act on record then (the officer is never told it). `arrest`: `justified` when it
   * had any (`crimeIds`, now punished), else a wrongful arrest; `fine` is the coins it paid. `jail`: an agent goes in, or
   * comes out (its term served, released early, a reset, or out until a reset by death); `until` is when its term ends.
   */
  | { type: 'report'; reporter: AgentId; suspect: AgentId; what: string; truthful: boolean }
  | { type: 'arrest'; officer: AgentId; suspect: AgentId; justified: boolean; crimeIds: string[]; fine: number }
  | { type: 'jail'; agentId: AgentId; action: 'in' | 'out'; until: number }
  | { type: 'drop'; itemId: string; kind: string; pos: Pos }        // user intervention marker
  | { type: 'world_event'; kind: DailyEventKind | 'zombies' | 'reset'; text: string }
  | { type: 'trade'; agentId: AgentId; side: 'buy' | 'sell'; itemKind: string; coins: number }
  /**
   * Money between agents (Task 5.2a). `pay`: `from` handed `to` some coins. `deal`: a trade offer `from` made to `to`,
   * and what became of it; `give` is what `from` offered and `want` what it asked of `to`, items as kinds. Only an
   * `accept` moved anything (both sides at once).
   */
  | { type: 'pay'; from: AgentId; to: AgentId; coins: number }
  | { type: 'deal'; id: string; action: 'offer' | 'accept' | 'decline' | 'lapse' | 'fail';
      from: AgentId; to: AgentId; give: { items: string[]; coins: number }; want: { items: string[]; coins: number } }
  /**
   * Task 7.4's community and art. `vote`: a vote called, a ballot cast (`option`: who voted for what, for the report; agents
   * only ever see totals) or a vote closed by the run (`agentId` null, `counts` per option). `group`: an agent formed,
   * joined or left a group; `end` when its last member left. `forgive`: `by` forgave `offender` the open crimes `crimeIds`
   * against it. `lend`: `from` lent `to` a thing that stays `from`'s. `place_named`: an agent named the spot (x, y).
   * `music`: an agent started or stopped playing an instrument.
   */
  | { type: 'vote'; action: 'call' | 'cast' | 'close'; voteId: string; agentId: AgentId | null; question: string;
      options: string[]; option?: string; counts?: Record<string, number> }
  | { type: 'group'; action: 'form' | 'join' | 'leave' | 'end'; agentId: AgentId; name: string }
  | { type: 'forgive'; by: AgentId; offender: AgentId; crimeIds: string[] }
  | { type: 'lend'; from: AgentId; to: AgentId; itemKind: string }
  | { type: 'place_named'; agentId: AgentId; name: string; x: number; y: number }
  | { type: 'music'; agentId: AgentId; instrument: 'drum' | 'flute'; action: 'start' | 'stop' }
  /**
   * Task 7.5 (spec §12.4, §12.10). `owner_message`: the owner's words (cleaned) to one agent or to everyone; `replyTo` is
   * the prayer it answers, if any. `prayer`: an agent prayed (`id` is prayer#n); only the owner reads its words.
   */
  | { type: 'owner_message'; to: AgentId | 'all'; text: string; replyTo: string | null }
  | { type: 'prayer'; id: string; agentId: AgentId; text: string }
  /**
   * A superpower used (Task 7.6), refusals apart. `target`: the agent's id, a zombie's or an object's id, or the spot as
   * given. `detail`: read_mind's thought, sway_mood's feeling, shoot_fire's result. `until`: when a sway ends, else null.
   */
  | { type: 'power'; agentId: AgentId; power: PowerKind; target: string; detail: string; until: number | null }
  /**
   * A relationship act (Task 7.7). `from` is always the one who acted (who asked, answered, broke up, held hands or kissed;
   * for a `lapse`, who asked) and `to` the other. `status` is the couple's status after it, and `together` whether they
   * then live together. Only the two are told of a question, an answer or a break-up (Ruling HE).
   */
  | { type: 'relationship'; from: AgentId; to: AgentId; action: RelAction; status: RelStatus; together: boolean }
  /**
   * What the model was really sent (Ruling HV, Task 8.0a): an agent's system prompt and its tools' names, exactly as its
   * mind sends them. Logged when the run starts or resumes, and only when they differ from that agent's last logged ones,
   * so a newer app's words are kept apart from an older one's. The decision inspector reads it; reports and replays don't.
   */
  | { type: 'prompt'; agentId: AgentId; system: string; toolNames: string[] }
  /**
   * A sampling setting the run asked for that this agent's provider refused during the run (review I3, research audit
   * R-C1), once per agent and setting (and again after a resume, whose provider learns it anew): its calls from then on
   * don't send it. `reason` is the provider's own words. Also kept in provenance.json; the report and agents.csv say it.
   */
  | { type: 'sampling_refused'; agentId: AgentId; setting: 'temperature' | 'top_p' | 'seed' | 'thinking'; asked: number | string; reason: string }
  /**
   * One agent asked in one condition at the run's end (Task 8.0f), after its `stopped` or `finished`; it changes nothing on
   * the island. `asked`: the questions in order, in the words every agent got (Ruling IC). `answers`: by question id, or
   * null with no usable answer (`error` says why: the model's failure, or "Spending limit reached."). `marks`: each marked
   * question's true answer, and its mark when there was an answer. `costUsd` is counted in the run's and the agent's cost.
   */
  | { type: 'interview'; agentId: AgentId; condition: InterviewCondition; asked: { id: string; text: string }[];
      answers: Record<string, InterviewAnswer> | null; marks: Record<string, InterviewMark>; costUsd: number; error: string | null;
      /** Its cost is unknown (final review C1), as a decision's can be. */
      costUnknown?: true }
  /** A day plan made (Task 8.0h): it replaces the agent's old one. Plan kept % and re-plans are read from these alone. */
  | { type: 'day_plan'; agentId: AgentId; blocks: PlanBlock[] }
  /**
   * One agent's thinking back (Task 8.0h, spec §15.3), on island day `day`: the memory numbers it was shown, its questions and
   * insights. With no usable reply, or none asked (the spending limit), `error` says why. `costUsd` is counted in the run's
   * and the agent's cost; `usage` is what it took.
   */
  | { type: 'think_back'; agentId: AgentId; day: number; shown: number[]; questions: string[]; insights: ThoughtInsight[]; usage: Usage;
      costUsd: number; error: string | null;
      /** Its cost is unknown (final review C1), as a decision's can be. */
      costUnknown?: true }
  /**
   * The shared goal (Task 8.0i, spec §16.1). `reached`: life `life` reached it, once per life, the moment its condition first
   * held (or, for everyone survives and a life without crime, as the life ended). `owner_mark`: the owner ticked life `life`
   * of "Your own goal" as reached or not, stamped with that life's end; the latest for a life counts.
   */
  | { type: 'goal'; life: number; action: 'reached' | 'owner_mark'; reached: boolean }
  /**
   * The night was skipped (Task 2.7, R-OF5): every living agent slept at bedtime, so island time ran on from `from` to `to`
   * (usually 06:00) with nobody asked. Logged at `to`, once per stretch; a pause, a stop, a reset or the run's end closes one.
   */
  | { type: 'night_skip'; from: number; to: number }
  | { type: 'paused'; reason: PauseReason; message: string }
  /**
   * The run goes on: after a pause, or from its latest snapshot after a restart. `from` (H1), on one from a snapshot that
   * knew it: how long events.jsonl was, in bytes, when that snapshot was saved. What was written from there up to this line
   * is the stretch a crash abandoned, which the store's reader leaves out. Without it (runs from before), the readers
   * drop what was written before it with a later time (Ruling Z).
   */
  | { type: 'resumed'; from?: number } | { type: 'stopped' } | { type: 'finished'; message?: string }
);

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
/** A RunEvent without its timestamp (the emitter adds t). */
export type RunEventBody = DistributiveOmit<RunEvent, 't'>;

/** Task 7.2 adds `sit` (sitting down) and `crouch` (hiding). */
export type AnimState = 'idle' | 'walk' | 'run' | 'swim' | 'climb' | 'jump' | 'carry' | 'sleep' | 'dead' | 'sit' | 'crouch';
/** What a timed job is, for the island to animate (Task 5.2). */
export type WorkKind = 'chop' | 'mine' | 'dig' | 'gather' | 'pick' | 'fish' | 'cook' | 'craft' | 'build';
export const WORK_KINDS: readonly WorkKind[] = ['chop', 'mine', 'dig', 'gather', 'pick', 'fish', 'cook', 'craft', 'build'];
/** A frame's act: the work kind of an agent's timed job, or `knocked` (stunned, lying down). */
export type FrameAct = WorkKind | 'knocked';
/** Live frames come every 0.2 s of island time; saved frames every 0.5 s. The 7th element (the act) is left out when null. */
export interface Frame {
  t: number;
  agents: [id: AgentId, x: number, y: number, h: number, facing: number, anim: AnimState, act?: FrameAct][];
  items: [id: string, x: number, y: number, h: number][];          // only items that moved
  /** Every zombie out now (Task 3.5); absent when there are none, and in frames from before zombies. */
  zombies?: [id: string, x: number, y: number, h: number][];
  /**
   * Pushed frames only (Task 5.3), never saved: the effects of the events logged since the previous pushed frame
   * (`fxFrom`); absent when there are none.
   */
  fx?: WorldFx[];
  /**
   * Saved frames only (Task 5.3): what agents hold, oldest first. A run's first saved frame, and its first after each
   * snapshot, list every agent (empty hands too); the others only those whose things (ids, in order) changed since the
   * previous saved frame. Absent when nobody's changed, and in frames from before.
   */
  held?: [id: AgentId, items: [itemId: string, kind: string][]][];
}

/**
 * The shape a run's files are saved in (Line A1). 1: every run saved before Line A1, which wrote no version. 2: Line A1's
 * additions (wall-clock times, calls.jsonl, provenance.json, tools.json, end reasons). Readers treat a missing one as 1.
 */
export const RUN_FORMAT_VERSION = 2;

/**
 * Why a run ended (Line A1): it ran its length or everyone was gone (`finished`), the owner pressed Stop
 * (`stopped_by_owner`), it was stopped while held at its spending limit (`spending_limit`), the app was quit while it ran
 * (`app_closed`), or the app closed without warning (`crash`: a crash, a power cut; found on the app's next start).
 */
export type EndReason = 'finished' | 'stopped_by_owner' | 'spending_limit' | 'app_closed' | 'crash';

export interface RunMeta {
  id: string; name: string; createdAt: string;
  /** The format the run was made in (RUN_FORMAT_VERSION at its creation); absent in runs saved before Line A1 (format 1). */
  formatVersion?: number;
  /**
   * Line A1, wall clock (ISO 8601, UTC); all absent in runs saved before. `startedAt`: when it first ran (null for an older
   * run resumed since, when that is unknown). `updatedAt`: the meta's last write, about every run second while it runs.
   * `endedAt` and `endReason`: when and why it ended; null while it can go on. A crash found on the next start sets them
   * (`crash`, ended at its last write) on a run that is still paused and resumable; resuming takes them back.
   */
  startedAt?: string | null; updatedAt?: string; endedAt?: string | null; endReason?: EndReason | null;
  status: 'running' | 'paused' | 'stopped' | 'finished';
  pauseReason: PauseReason | null; pauseMessage: string | null;
  simSeconds: number; realSeconds: number; costUsd: number; life: number;
  /** The island clock at simSeconds, e.g. "Day 2, 14:30" (the run list shows it). */
  clockLabel: string;
  /** The limit in force now: the config's at first, then whatever the user set during the run. */
  spendingLimitUsd: number | null;
  /**
   * What each agent's answers cost (Task 4.7), counted with costUsd, so the two always agree: an answer paid for but
   * never applied (a turn cut short by a stop or a pause) has no decision event. Absent for runs started before.
   */
  agentCostUsd?: Partial<Record<AgentId, number>>;
  /**
   * The agents with at least one answer whose cost is unknown (final review C1): a paid reply with no cost and no known
   * price. Their cost, and so the run's, shows as "price unknown", never $0. Absent when there are none, and in older runs.
   */
  costUnknown?: AgentId[];
  agents: { id: AgentId; name: string; color: AgentColor; provider: ProviderId; model: string }[];
  /**
   * The run this one was made from with "Run again" (Task 8.0j), as its config has it, so the run list knows each pair
   * without reading every config. Absent for runs started before it, which have none.
   */
  parent?: RunConfig['parent'];
  /**
   * The example run's content id (review M6): EXAMPLE_RUN_ID, a dash and the first 12 hex digits of the SHA-256 of its
   * events.jsonl as shipped, written by viewer:pack, so two packed examples are told apart although both have the id
   * EXAMPLE_RUN_ID. A run made from it with "Run again" keeps it in its link (`linksTo`), and the export for analysis
   * gives it as the example's run_id. Absent for every other run, and for an example packed before.
   */
  contentId?: string;
}
