import type { ToolCall } from '../shared/agentTypes';
import type { AgentId } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { WorkKind } from '../shared/events';
import { dist2 } from '../shared/geometry';
import { atSeaRefusal } from './boats';
import { type Activity, JUMP_FOLLOW_UP, WAY_BLOCKED, stepAgent, walkMetresLeft } from './movement';
import { navCellAt, type PathResult } from './nav';
import { letPass } from './separation';
import { checkCall, executeCall, type ToolContext, type ToolDef, type ToolResult } from './tools/registry';
import type { World } from './world';

export const MAX_ACTIONS = 5;
/**
 * Bug check 2026-11-14 F4: a walk that has got less than PROGRESS_M nearer its end in STUCK_SECONDS island seconds is
 * stuck against someone (two walkers making for one point from either side, two meeting head-on on one line, or one
 * who can't give way): the spreading apart undoes each of its steps. It then goes through them for PASS_M of its way.
 */
const STUCK_SECONDS = 3;
const PROGRESS_M = 0.25;
const PASS_M = 1;
/**
 * Metres: a new walk that ends this near the end of the one it replaces is the same walk sent again (a model that asks
 * again each turn, being told it is still on its way), so its stuck clock and its pass go on (review M7).
 */
const SAME_PLACE_M = 2.5;
const endOf = (path: PathResult) => path.points[path.points.length - 1];
/** What the action an agent was doing reports when a hit knocks it down. */
const KNOCKED_DOWN = 'You were knocked down.';
const CUT_SHORT_END = ' before it was done, because your new actions replaced it.';
/** What a timed activity (a chop, a craft, fishing) reports when a new decision replaces it before it is done (Task 6.4B). */
export const cutShort = (label: string): string => `You stopped ${label}${CUT_SHORT_END}`;
/** Whether a failed action's message is `cutShort`'s: the agent's own new actions replaced it, which is no news to it. */
export const isCutShort = (message: string): boolean => message.startsWith('You stopped ') && message.endsWith(CUT_SHORT_END);
const EPS = 1e-9;

/**
 * What a busy agent is doing (Rulings FT, FW) and about how much is left, rounded up to a whole number: island seconds
 * ('s') for a timed activity, metres ('m') for a walk. `left` is null for one with no end of its own (sitting, hiding,
 * Task 7.2): it lasts until something else replaces it.
 */
export interface Busy { what: string; left: number | null; unit: 's' | 'm' }
/** "about 12 s left", "about 23 m left"; '' for an activity with no end. */
export const aboutLeft = (b: Busy): string => (b.left === null ? '' : `about ${b.left} ${b.unit} left`);
/** What the agent is busy with, with how much is left when that is known: "walking to the pond, about 23 m left", "sitting". */
export const busyWords = (b: Busy): string => (b.left === null ? b.what : `${b.what}, ${aboutLeft(b)}`);
/** What `wait` says while the agent is busy: it keeps going, neither stopped nor started again (Ruling FT). */
export const keepGoing = (b: Busy): string => `You keep ${b.what}${b.left === null ? '' : ` (${aboutLeft(b)})`}.`;
/** What such a wait says instead when a later call in the same decision stopped what it let go on. */
export const notKept = (b: Busy): string => `You didn't keep ${b.what}: a later action stopped it.`;
/** What `stop` says with nothing under way (Ruling FX). */
export const STILL_ALREADY = "You're already standing still.";
/** What a walk or a follow kept out of another agent's home says on its doorstep (`whose`: "Green's"). */
export const keptOut = (whose: string): string => `You're at ${whose} door. Nobody who lives there is in, so going in would be trespassing.`;

/** True while a hit without health has the agent knocked down (Task 3.4). */
export function isStunned(w: World, a: AgentBody): boolean {
  return typeof a.stunnedUntil === 'number' && w.t < a.stunnedUntil - EPS;
}

/**
 * Ends a knock-down now: the agent can act again at once, exactly as when its time runs out (its calls that waited run
 * on its next step). Task 7.3's help_up, and an arrest.
 */
export function endKnockDown(a: AgentBody): void {
  a.stunnedUntil = null;
}

/** The call being carried out; `startT` is when it began (logged on its action event, Ruling BQ). */
interface Running { call: ToolCall; def: ToolDef | undefined; result: ToolResult; startT: number }

/**
 * Ruling FP: a walk whose next step a block put after its way was planned would go through plans again, once, from where
 * the agent stands to where it was going (a prisoner's way keeps to its cell, as wayTo's does). The walk map already knows
 * the block: tools that put blocks rebuild it at once, and the run after every step. Until the walk leaves the walk-map
 * cell it was planned again from, it still heeds the blocks it met (`guard`): the map can't see inside that cell, and a
 * second block there ends the walk. False when no way gets there.
 */
function reroute(ctx: ToolContext, act: Extract<Activity, { kind: 'walk' }>): boolean {
  const { world, agent } = ctx;
  const here = navCellAt(world, agent.pos.x, agent.pos.y);
  if (act.guard?.cell === here) return false;                       // its new way out of this cell is blocked too
  const to = act.path.points[act.path.points.length - 1];
  const way = ctx.nav.findPath(agent.pos, to, ctx.sys.police?.cellOf(agent.id) ?? undefined);
  if (!way?.reached) return false;
  act.path = { ...way, reached: act.path.reached };                 // whether it gets to its goal is still the first way's
  act.idx = 1;
  act.guard = { cell: here, since: act.plannedAt ?? 0 };
  act.plannedAt = world.blockChanges;
  return true;
}

/**
 * No trespassing by mistake (the owner, 2026-11-26: 79 of 93 trespasses were): a walk that ends in another agent's home
 * (`doorstep`) goes to that home's doorstep instead once going in would be trespassing (Homes.trespassAt), checked each
 * step, since whoever lives there may go out meanwhile. What it was for (a hand action's `then`) is dropped, and it ends
 * saying why (`keptOut`). go_to's `enter` makes a walk with no doorstep.
 */
function keepOut(ctx: ToolContext, act: Extract<Activity, { kind: 'walk' }>): void {
  const { world, agent } = ctx;
  const step = act.doorstep;
  if (!step || step.kept || !ctx.sys.homes?.trespassAt(world, agent, endOf(act.path))) return;
  step.kept = true;
  act.then = null;
  act.goal = `${step.whose} door`;
  const way = ctx.nav.findPath(agent.pos, step.at, ctx.sys.police?.cellOf(agent.id) ?? undefined);
  if (way) Object.assign(act, { path: way, idx: 1, guard: undefined, plannedAt: world.blockChanges });
  else act.idx = act.path.points.length;                            // no way to the door: it stops where it is
}

/**
 * Runs one agent's decision (up to 5 tool calls) over island time. The caller advances the world
 * clock after each `step`, as `stepAgent` expects. Each call that finishes emits an `action` event
 * and yields a "tool: message" line.
 */
export class ActionQueue {
  current: Activity | null = null;
  pending: ToolCall[] = [];
  private running: Running | null = null;
  /** A walk-first hand action's own call, with the time its walk began: it is dated from there. */
  private readonly walkStart = new WeakMap<ToolCall, number>();
  /** Each decision's calls share one set of what that decision has done once (Ruling BW, ToolContext.turn). */
  private readonly turns = new WeakMap<ToolCall, Set<string>>();
  /**
   * The island time of the decision each call came from (Ruling IE, Task 8.0a), logged on its action event so the
   * inspector opens that decision; a walk-first call's own `then` keeps it.
   */
  private readonly decided = new WeakMap<ToolCall, number>();
  /**
   * How the current walk is getting on (Bug check 2026-11-14 F4): its way, the metres it had left when it last got
   * PROGRESS_M nearer and when that was, and while it goes through whoever is in its way, the metres left where that
   * ends. `ended` once the walk has got there (review C-2): nothing of it goes on into the next walk, which the next
   * watch then starts afresh. Not saved: no walk outlives a resume.
   */
  private progress: { path: PathResult; best: number; since: number; passUntil: number | null; ended: boolean } | null = null;

  /**
   * A new decision; its calls run in order. Instant ones run now. The first that starts an activity replaces what the
   * agent was doing (a timed one cut short says so, Task 6.4B), and the rest of the decision waits its turn; a call
   * refused at once starts nothing and replaces nothing. A decision with something lasting in it drops what was left of
   * the old plan. Rulings FT and FW: while the agent is busy (`busy`), `wait` isn't lasting: it lets what it is doing go on.
   * A knocked-down agent's calls all wait until it can act again. `decisionT`: the decision's own island time (its turn's),
   * logged on each of its calls' action events (Ruling IE); none for calls no decision made.
   */
  accept(ctx: ToolContext, calls: ToolCall[], tools: ToolDef[], decisionT?: number): string[] {
    const lines: string[] = [];
    let list = calls;
    if (calls.length > MAX_ACTIONS) {
      list = calls.slice(0, MAX_ACTIONS);
      lines.push(`Only the first ${MAX_ACTIONS} actions were used.`);
    }
    const turn = new Set<string>();
    for (const call of list) this.turns.set(call, turn);
    if (decisionT !== undefined) for (const call of list) this.decided.set(call, decisionT);
    if (isStunned(ctx.world, ctx.agent)) {
      this.replaceCurrent(ctx, lines);
      this.pending = [...list];
      return lines;
    }
    // A hand action that walked first and has just got there goes on now, the moment it would at the top of the next
    // step: the walk was part of it (Ruling FT), so the new decision finds it under way.
    const next = this.pending[0];
    if (!this.current && next && this.walkStart.has(next)) this.runNow(ctx, this.pending.shift()!, tools, lines);
    const kindOf = (c: ToolCall) => tools.find((t) => t.name === c.tool)?.kind ?? 'instant';   // an unknown tool fails on the spot
    const busyAct = this.current;
    const busy = this.busy(ctx);
    const lasts = (c: ToolCall) => kindOf(c) !== 'instant' && !(busy && c.tool === 'wait');
    if (list.some(lasts)) this.pending = [];
    const kept: number[] = [];                                     // where the lines of waits that let `busy` go on are
    for (let n = 0; n < list.length; n++) {
      const call = list[n];
      const def = tools.find((t) => t.name === call.tool);
      const now = call.tool === 'wait' && def ? this.busy(ctx) : null;   // still busy when the wait comes (a stop ends that)
      if (now) {
        const checked = checkCall(def!, call);
        if (!checked.ok) this.report(ctx, call, def, { ok: false, message: checked.message }, lines, ctx.world.t);   // it cuts nothing
        else {
          kept.push(lines.length);
          lines.push(`${call.tool}: ${keepGoing(now)}`);
        }
      } else this.runNow(ctx, call, tools, lines);
      // A call that started an activity (an instant `use pickaxe` mining or `use seed` walking to a plot too) makes the
      // old plan gone, and the rest of this decision waits its turn.
      if (this.running?.call === call) {
        this.pending = list.slice(n + 1);
        break;
      }
    }
    // A later call in this decision stopped what a wait let go on: that wait didn't keep it going after all.
    if (busy && this.current !== busyAct) for (const i of kept) lines[i] = `wait: ${notKept(busy)}`;
    return lines;
  }

  /**
   * Advances the current activity by dt island seconds and starts what comes next. A knocked-down agent
   * stops what it was doing (that action reports KNOCKED_DOWN) and lies still; its pending calls wait.
   */
  step(ctx: ToolContext, dt: number, tools: ToolDef[]): string[] {
    const lines: string[] = [];
    if (isStunned(ctx.world, ctx.agent)) {
      this.endWith(ctx, KNOCKED_DOWN, lines);
      this.watch(ctx);
      const still = stepAgent(ctx.world, ctx.agent, null, dt);          // a fall already under way still lands
      if (still.note) lines.push(still.note);
      return lines;
    }
    this.drain(ctx, tools, lines);
    this.rescue(ctx, lines);
    if (this.current?.kind === 'walk') keepOut(ctx, this.current);
    this.watch(ctx);
    const r = stepAgent(ctx.world, ctx.agent, this.current, dt);
    if (r.note) lines.push(r.note);
    if (r.blocked && this.current?.kind === 'walk' && this.running && !reroute(ctx, this.current)) {
      const act = this.current;
      const run = this.running;                                     // no way round: the walk (and a hand action after it) ends here
      this.current = null;
      this.running = null;
      if (act.then && act.thenAnyway) this.goOn(run, act.then, WAY_BLOCKED, lines);   // Ruling MI
      else this.report(ctx, run.call, run.def, { ok: false, message: WAY_BLOCKED }, lines, run.startT);
      this.walkEnded(ctx, false, lines);
      return lines;
    }
    if (this.current && this.running && r.done) {
      const act = this.current;
      const run = this.running;
      const fin = act.kind === 'walk' && act.doorstep?.kept ? { ok: false, message: keptOut(act.doorstep.whose), arrived: true as const }
        : this.inTurn(ctx, run.call, () => run.result.finish?.(r.outcome)) ?? { ok: act.kind !== 'walk' || act.path.reached, message: r.outcome ?? '' };
      this.current = null;
      this.running = null;
      if (act.kind === 'walk' && this.progress) this.progress.ended = true;   // its pass and stuck clock end with it (review C-2)
      if (act.kind === 'walk' && act.then && (fin.ok || act.thenAnyway)) this.goOn(run, act.then, fin.message, lines);
      else this.report(ctx, run.call, run.def, fin, lines, run.startT);
      if (act.kind === 'walk') this.walkEnded(ctx, fin.ok || ('arrived' in fin && fin.arrived === true), lines);   // Ruling MS
    }
    return lines;
  }

  /**
   * A hand action that walked first isn't finished: the agent hears how its walk ended (`said`), and the action is logged
   * once, when its `then` call is done. That call starts at the top of the next step.
   */
  private goOn(run: Running, then: ToolCall, said: string, lines: string[]): void {
    lines.push(`${run.call.tool}: ${said}`);
    this.walkStart.set(then, run.startT);
    const turn = this.turns.get(run.call);
    if (turn) this.turns.set(then, turn);
    const decided = this.decided.get(run.call);
    if (decided !== undefined) this.decided.set(then, decided);
    this.pending.unshift(then);
  }

  /** Tells the run's rescue watch (Task 1.3) how a walk ended; what a rescue says comes after the walk's own line. */
  private walkEnded(ctx: ToolContext, arrived: boolean, lines: string[]): void {
    const stuck = ctx.sys.stuck;
    if (!stuck) return;
    if (arrived) stuck.walkArrived(ctx.agent.id);
    else {
      const said = stuck.walkFailed(ctx);
      if (said) lines.push(said);
    }
  }

  /**
   * Lets the run's rescue watch (Task 1.3) look at the agent once a step, except during a timed activity (a sleep, a chop:
   * a lift never cuts one short, and its time is not time spent trying to walk). A lift ends the walk, wait or jump the
   * agent was on, unreported as one replaced is: a walk's way was planned from where it was stuck.
   */
  private rescue(ctx: ToolContext, lines: string[]): void {
    const stuck = ctx.sys.stuck;
    if (!stuck || this.current?.kind === 'timed') return;
    const said = stuck.tick(ctx, this.current?.kind === 'walk');
    if (!said) return;
    this.current = null;
    this.running = null;
    lines.push(said);
  }

  /** Puts back an activity that was saved with the agent, not the queue (a sleep after a resume). It is reported as `call` when it ends. */
  adopt(ctx: ToolContext, call: ToolCall, result: ToolResult, tools: ToolDef[]): void {
    if (!result.activity) return;
    this.current = result.activity;
    this.running = { call, def: tools.find((t) => t.name === call.tool), result, startT: ctx.world.t };
  }

  /**
   * Ends what the agent is doing at once (an arrest): the current action is reported as failed with `why`, and the
   * calls still pending are dropped unreported. Returns the reported line.
   */
  interrupt(ctx: ToolContext, why: string): string[] {
    const lines: string[] = [];
    this.endWith(ctx, why, lines);
    this.clear();
    return lines;
  }

  /** Drops the current activity and everything pending, unreported (a reset). */
  clear(): void {
    this.current = null;
    this.running = null;
    this.pending = [];
  }

  /**
   * What the agent is busy with, or null: a timed activity (a chop, a craft, fishing, a boat trip; Ruling FT; sitting,
   * hiding or following, Task 7.2), or a walk, a go_to or the one a walk-first tool makes before it acts (Ruling FW). A
   * wait or a jump is not busy, and neither is a knocked-down agent.
   */
  busy(ctx: ToolContext): Busy | null {
    const a = this.current;
    if (!a || !this.running || isStunned(ctx.world, ctx.agent)) return null;
    const whole = (n: number) => Math.max(1, Math.ceil(n - EPS));
    if (a.kind === 'timed') {
      const left = a.secondsLeft?.(ctx.world, ctx.agent) ?? a.untilT - ctx.world.t;   // Infinity: it has no end of its own
      return { what: this.doing(), left: Number.isFinite(left) ? whole(left) : null, unit: 's' };
    }
    if (a.kind === 'walk') return { what: this.doing(), left: whole(walkMetresLeft(ctx.agent, a)), unit: 'm' };
    return null;
  }

  /**
   * What is under way for the agent, for whether its turn asks it (Task 2.4): 'wait' while a `wait` it chose has time left
   * (whatever its decision has after it); 'job' while a walk or a timed activity with an end goes on (a follow too), or
   * while calls of its decision are still to run; null otherwise: knocked down, standing, a jump, or an activity with no end
   * of its own (sitting, hiding), which nothing after it in its decision would follow by itself.
   */
  underWay(ctx: ToolContext): 'job' | 'wait' | null {
    if (isStunned(ctx.world, ctx.agent)) return null;
    const a = this.current;
    if (a?.kind === 'wait' && a.untilT > ctx.world.t + EPS) return 'wait';
    const busy = this.busy(ctx);
    if (busy) return busy.left !== null ? 'job' : null;
    return this.pending.length > 0 ? 'job' : null;
  }

  /**
   * The words of the timed activity the agent is in (a forage: "searching the ground"), or null between activities and on a
   * walk, a wait or a jump: what others see it doing (Ruling HY, doingPhrase).
   */
  activity(): string | null {
    return this.current?.kind === 'timed' && this.running ? this.current.label : null;
  }

  /** Whose hand the agent is holding (Task 7.7), while its hold lasts; null otherwise. For the island's pose (Task 8.0c). */
  holding(): AgentId | null {
    return this.current?.kind === 'timed' && this.running ? (this.current.holds ?? null) : null;
  }

  /** The kind of work of the timed activity the agent is in (a chop, a cook), or null; for the island's pose (frames' act). */
  work(): WorkKind | null {
    return this.current?.kind === 'timed' && this.running ? (this.current.work ?? null) : null;
  }

  /** A short phrase for what the agent is busy with. */
  doing(): string {
    const a = this.current;
    if (!a) return 'standing still';
    switch (a.kind) {
      case 'walk': return `${a.run ? 'running' : 'walking'} to ${a.goal}`;
      case 'jump': return 'jumping';
      case 'wait': return 'waiting';
      case 'timed': return a.label;
    }
  }

  /**
   * Bug check 2026-11-14 F4: notices a walk that stopped getting nearer its end (not while it climbs down a tree first)
   * and lets it go through whoever is in its way for PASS_M, or to its end when that is nearer. A walk that keeps going
   * is never touched.
   */
  private watch(ctx: ToolContext): void {
    const { world, agent } = ctx;
    const act = this.current?.kind === 'walk' && this.running ? this.current : null;
    let p = this.progress;
    if (p && act && !p.ended && p.path !== act.path && dist2(endOf(p.path), endOf(act.path)) <= SAME_PLACE_M) {
      p.path = act.path;                                            // the same walk sent again: it counts from here
      p.best = walkMetresLeft(agent, act);
      if (p.passUntil !== null) p.passUntil = p.best - PASS_M;
    } else if (p && (p.ended || !act || p.path !== act.path)) {
      if (p.passUntil !== null) letPass(agent, false);
      this.progress = p = null;
    }
    if (!act) return;
    const left = walkMetresLeft(agent, act);
    if (!p) {
      this.progress = { path: act.path, best: left, since: world.t, passUntil: null, ended: false };
      return;
    }
    if (p.passUntil !== null) {
      if (left > p.passUntil) return;
      letPass(agent, false);
      p.passUntil = null;
    } else if (!agent.upIn && left > p.best - PROGRESS_M) {
      if (world.t - p.since < STUCK_SECONDS - EPS) return;
      letPass(agent, true);
      p.passUntil = left - PASS_M;
      return;
    }
    p.best = left;
    p.since = world.t;
  }

  /** Starts pending calls while nothing is running; a jump hands over JUMP_FOLLOW_UP s after take-off. */
  private drain(ctx: ToolContext, tools: ToolDef[], lines: string[]): void {
    if (isStunned(ctx.world, ctx.agent)) return;
    for (;;) {
      const a = this.current;
      if (a) {
        const handOver = a.kind === 'jump' && this.pending.length > 0 && ctx.world.t - a.startedT >= JUMP_FOLLOW_UP - EPS;
        if (!handOver || !this.running) return;
        this.report(ctx, this.running.call, this.running.def, { ok: true, message: 'You jumped.' }, lines, this.running.startT);
        this.current = null;
        this.running = null;
      }
      const call = this.pending.shift();
      if (!call) return;
      this.runNow(ctx, call, tools, lines);
    }
  }

  /**
   * Runs a call: an instant result (or a refusal) is reported at once; an activity replaces the current one, and `stop`
   * ends it (Ruling FX). A rider at sea (Task 5.3) keeps sailing: it can talk, look and use its notebook, and anything
   * that lasts is refused until it is ashore, a call it made while knocked down too.
   */
  private runNow(ctx: ToolContext, call: ToolCall, tools: ToolDef[], lines: string[]): void {
    const def = tools.find((t) => t.name === call.tool);
    const startT = this.walkStart.get(call) ?? ctx.world.t;
    const atSea = def && def.kind !== 'instant' ? atSeaRefusal(ctx.world, ctx.agent) : null;
    if (atSea) {
      this.report(ctx, call, def, { ok: false, message: atSea }, lines, startT);
      return;
    }
    const outer = ctx.afterWalk;
    ctx.afterWalk = this.walkStart.has(call);                      // a walk-first call that has just got there (Task 7.3)
    let result: ToolResult;
    try {
      result = this.inTurn(ctx, call, () => executeCall(ctx, call, tools));
    } finally {
      ctx.afterWalk = outer;
    }
    if (result.ok && result.stops) {
      const was = this.current !== null;
      this.replaceCurrent(ctx, lines);
      const turn = this.turns.get(call);
      this.pending = this.pending.filter((c) => this.turns.get(c) === turn);   // the old plan goes; the rest of this decision runs
      this.report(ctx, call, def, was ? result : { ok: true, message: STILL_ALREADY }, lines, startT);
      return;
    }
    if (result.ok && result.activity) {
      this.replaceCurrent(ctx, lines);
      this.current = result.activity;
      this.running = { call, def, result, startT };
      return;
    }
    this.report(ctx, call, def, result, lines, startT);
  }

  /**
   * Drops what the agent is doing: the moment a new activity really starts (Ruling FT), for `stop` (Ruling FX), or for a
   * knocked-down agent's new decision. A timed activity cut short (a chop, a craft, fishing) is reported as stopped (Task
   * 6.4B), so the agent and the log both know it never finished, unless its own `cut` says otherwise (a sleeper gets up,
   * Ruling FY); a walk or a wait loses nothing and is dropped unreported, as before.
   */
  private replaceCurrent(ctx: ToolContext, lines: string[]): void {
    const act = this.current;
    const run = this.running;
    this.current = null;
    this.running = null;
    if (act?.kind !== 'timed' || !run) return;
    const said = act.cut?.(ctx.world, ctx.agent) ?? { ok: false, message: cutShort(act.label) };
    this.report(ctx, run.call, run.def, said, lines, run.startT);
  }

  /** Ends the current action unfinished with `why` (a knock-down, an arrest); a timed one's `cut` still happens (Ruling FY). */
  private endWith(ctx: ToolContext, why: string, lines: string[]): void {
    const act = this.current;
    const run = this.running;
    this.current = null;
    this.running = null;
    if (!act || !run) return;
    if (act.kind === 'timed') act.cut?.(ctx.world, ctx.agent);
    this.report(ctx, run.call, run.def, { ok: false, message: why }, lines, run.startT);
  }

  /** Runs `fn` with the context's `turn` set to that of the decision `call` came in. */
  private inTurn<T>(ctx: ToolContext, call: ToolCall, fn: () => T): T {
    const outer = ctx.turn;
    ctx.turn = this.turns.get(call);
    try {
      return fn();
    } finally {
      ctx.turn = outer;
    }
  }

  private report(ctx: ToolContext, call: ToolCall, def: ToolDef | undefined, r: { ok: boolean; message: string }, lines: string[], startT: number): void {
    lines.push(`${call.tool}: ${r.message}`);
    const decisionT = this.decided.get(call);
    ctx.emit({
      type: 'action', agentId: ctx.agent.id, tool: call.tool, args: call.args, startT, ok: r.ok, message: r.message,
      category: def?.category ?? 'idle', ...(decisionT !== undefined ? { decisionT } : {}),
    });
  }
}
