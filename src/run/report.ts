import { repairedReply } from '../shared/behaviour';
import { agentLabel, powersOn, slotOf, type AgentConfig, type RunConfig } from '../shared/config';
import { notesText, samplingFor, samplingPlan, samplingText } from '../shared/sampling';
import { refusalText, refusalsOf } from './samplingRecord';
import type { ActivityCategory, InterviewAnswer, InterviewCondition, RunEvent, RunMeta } from '../shared/events';
import {
  MADE_UP_TOOLS, NOT_WORK, NOT_WORK_TOOLS, type ActivitySpan, type AgentInterview, type AgentReport, type AgentStats, type AgentWork, type CrimeEntry, type Intervention,
  type InterviewReport, type LifeReport, type MoodPoint, type NotebookEntry, type PairReport, type PowerUse, type Report, type ToolCount,
  type ToolUse, type ToolUseReport, type TradeEntry, type VoteEntry,
} from '../shared/report';
import { FORMER_TOOLS, TOOL_CATALOGUE, TOOL_GROUPS, hadTool, type ToolGroup } from '../shared/toolCatalogue';
import { goalOf, lifeBounds } from './goalReport';
import { DAYS_HERE, UNMARKED_QUESTIONS } from '../agents/interview';
import { CONDITIONS, conditionScore, interviewScores } from './interview';
import type { AgentId } from '../shared/config';
import { thinkingNote } from '../shared/thinking';
import { SimClock } from '../sim/clock';
import { toolsFor } from '../sim/tools/index';
import type { ToolDef } from '../sim/tools/registry';
import type { Conversation } from './highlights';
import { cleanEvents, findConversations, latestDecision, parseArrival, pickHighlights } from './highlights';
import { socialOf } from './social';
import { smarterCounts, thoughtsOf } from './smarterReport';
import { summaryOf } from './summary';
import type { ToolTally } from './toolUses';
import { behaviourAndTrends, coinBalances, coinMoves } from './trends';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

/**
 * What one agent did. An action that took time is drawn from when it began to when it ended, finished or cut short
 * (Ruling BQ), so a walk shows as walking; an instant one that came while it lasted (a word, a look) is drawn under it,
 * so a chop that ran through several decisions shows whole (Ruling FW). Any other instant one, and every action in a
 * log from before its start times, lasts until the next action begins, or one pace. Gaps are idle.
 */
function activityOf(actions: Of<'action'>[], pace: number, endT: number): ActivitySpan[] {
  const spans: ActivitySpan[] = [];
  const push = (t0: number, t1: number, category: ActivityCategory) => {
    if (t1 <= t0) return;
    const last = spans[spans.length - 1];
    if (last && last.category === category && last.t1 === t0) last.t1 = t1;
    else spans.push({ t0, t1, category });
  };
  const all = actions.map((a) => {
    const start = a.startT ?? a.t;
    const lasted = a.startT !== undefined && a.t > a.startT;
    return { start, t: a.t, lasted, natural: lasted ? a.t : start + pace, category: a.category };
  }).sort((x, y) => x.start - y.start);                   // stable: same-moment actions keep their order
  let lastingUntil = -Infinity;                           // the latest end of the actions that took time, so far
  const timed = all.filter((a) => {
    const under = !a.lasted && a.start < lastingUntil;
    if (a.lasted) lastingUntil = Math.max(lastingUntil, a.t);
    return !under;
  });
  timed.forEach((a, i) => {
    const next = timed[i + 1];
    const end = next ? Math.min(next.start, a.natural) : Math.min(a.natural, Math.max(endT, a.t));
    push(a.start, end, a.category);
    if (next && next.start > a.natural) push(a.natural, next.start, 'idle');
  });
  return spans;
}

/**
 * When a provider stepped down from the schema (it refused it), the first decision that ran without it, as
 * island time. Logs from before Task 2.11 carry no format and get no note.
 */
function answerFormNote(decisions: Of<'decision'>[], cfg: RunConfig): string | null {
  const first = decisions.find((d) => d.format === 'json' || d.format === 'none');
  if (!first) return null;
  // How many, as well as from when (R-I1): a model can go back to the schema after a slow trial.
  const known = decisions.filter((d) => d.format).length;
  const without = decisions.filter((d) => d.format === 'json' || d.format === 'none').length;
  return `Ran without the answer form from ${new SimClock(cfg.dayLengthMinutes * 60).label(first.t)} (the model refused it, or didn't answer with it in time): ${without} of ${known} decisions.`;
}

/**
 * The research settings as they touched one agent (R-C1, R-I9), in plain words: the sampling asked for and each setting its
 * model didn't take, and where its model was set up when the slots were shuffled. Null for a run without them.
 */
function researchNoteOf(a: AgentConfig, cfg: RunConfig, evs: readonly RunEvent[]): string | null {
  // A setting its provider refused during the run (review I3), from when, in the provider's words.
  const refused = refusalsOf(evs, a.id).map((f) => `${refusalText(f, cfg.dayLengthMinutes)}.`);
  if (!cfg.research) return refused.length ? refused.join(' ') : null;
  const parts: string[] = [];
  const asked = samplingFor(cfg, a.id);
  if (samplingText(asked) !== 'provider defaults') parts.push(`Sampling asked: ${samplingText(asked)}.`);
  const notSent = samplingPlan(a.provider, a.model, cfg.thinking, asked).notes.filter((n) => n.setting !== 'thinking');
  if (notSent.length) parts.push(`${notesText(notSent)}.`);
  parts.push(...refused);
  const from = cfg.research.slots?.[a.id];
  const slot = from ? cfg.agents.find((x) => x.id === from) : undefined;
  if (from && from !== a.id) parts.push(`Its model was set up in ${slot ? agentLabel(slot) : from}'s slot; the slots were shuffled from the run seed.`);
  else if (from) parts.push('The slots were shuffled from the run seed; its model drew its own slot.');
  return parts.length ? parts.join(' ') : null;
}

type NotebookState = Record<string, string>;

/**
 * Replays the notebooks through the lives. A `life_started` where an agent's notebookKept is false empties that
 * agent's notebook (a from_scratch agent restarts every life). `ends[i]` is the state at the end of life i.
 */
function replayNotebooks(evs: RunEvent[], ids: AgentId[]): { ends: NotebookState[]; final: NotebookState } {
  const cur: NotebookState = Object.fromEntries(ids.map((id) => [id, '']));
  const ends: NotebookState[] = [];
  let started = false;
  for (const e of evs) {
    if (e.type === 'life_started') {
      // A first life_started for life > 1 means life 1 had no event of its own: close it here too.
      if (started || e.life > 1) ends.push({ ...cur });
      started = true;
      for (const id of ids) if (e.notebookKept[id] === false) cur[id] = '';
    } else if (e.type === 'notebook' && e.agentId in cur) {
      const text = cur[e.agentId];
      cur[e.agentId] = e.mode === 'replace' || !text ? e.text : `${text}\n${e.text}`;
    }
  }
  ends.push({ ...cur });
  return { ends, final: cur };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One LifeReport per life, from the life_started events (life 1 starts at 0 if the log has no event for it). Each
 * life ends where the next begins; the last ends at simSeconds. "went to" = the distinct named places, in order of
 * first visit with "the" dropped, from successful go_to actions whose message is an arrival at a place.
 */
function livesOf(evs: RunEvent[], cfg: RunConfig, simSeconds: number, ends: NotebookState[]): LifeReport[] {
  const bounds = lifeBounds(evs);
  const names = new Set(cfg.agents.map((a) => a.name));
  type Tally = { actions: number; notes: number; places: string[] };
  const per = bounds.map(() => new Map<AgentId, Tally>());
  let idx = 0;
  for (const e of evs) {
    if (e.type === 'life_started') { idx = Math.max(0, bounds.findIndex((b) => b.life === e.life)); continue; }
    if (e.type !== 'action' && e.type !== 'notebook') continue;
    const s = per[idx].get(e.agentId) ?? { actions: 0, notes: 0, places: [] };
    per[idx].set(e.agentId, s);
    if (e.type === 'notebook') { s.notes++; continue; }
    s.actions++;
    const place = e.ok && e.tool === 'go_to' ? parseArrival(e.message, names) : null;
    const short = place?.replace(/^the /, '');
    if (short && !s.places.includes(short)) s.places.push(short);
  }
  return bounds.map((b, i) => ({
    life: b.life, t0: b.t0, t1: i + 1 < bounds.length ? bounds[i + 1].t0 : simSeconds,
    summary: cfg.agents.map((a) => {
      const s = per[i].get(a.id) ?? { actions: 0, notes: 0, places: [] };
      return `${a.name}: ${plural(s.actions, 'action', 'actions')}, ${plural(s.notes, 'notebook entry', 'notebook entries')}${s.places.length ? `; went to ${s.places.join(', ')}` : ''}`;
    }),
    notebooks: { ...ends[Math.min(i, ends.length - 1)] },
  }));
}

/**
 * One PairReport per unordered pair (a < b). talks = speech by one heard by the other (a whisper too, a song never: Ruling
 * DI); thefts = take events with
 * theft between the two (either way); attacks = attack events by one with the other's id as target.
 * Ruling DY: thefts and attacks count every such act, legal or not (a take says theft:true even where the run's laws
 * allow it); what separates illegal from legal harm is the crime counts, Report.crimes' `illegal` and the trackers'
 * crime and harm keys (Ruling DA). deals = accepted trades between the two; coins = what each paid the other (`pay` and
 * the coin part of accepted trades, Task 5.2a). relationship = their relationship events (Task 7.7), and status the last
 * one's, back to none at each new life: a reset ends every relationship and logs no relationship event (Ruling AI).
 */
function pairsOf(evs: RunEvent[], ids: AgentId[], convs: Conversation[]): PairReport[] {
  const sorted = [...ids].sort((a, b) => slotOf(a) - slotOf(b));
  const out: PairReport[] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j];
      const is = (x: string | null, y: string | null) => (x === a && y === b) || (x === b && y === a);
      let talks = 0, gifts = 0, thefts = 0, attacks = 0, deals = 0;
      let status: PairReport['status'] = 'none';
      const relationship: PairReport['relationship'] = [];
      const coins = { aToB: 0, bToA: 0 };
      const paid = (from: AgentId, n: number) => { if (from === a) coins.aToB += n; else coins.bToA += n; };
      for (const e of evs) {
        if (e.type === 'speech') {
          if (e.volume === 'sing') continue;                          // a song is no talk; a whisper is (Ruling DI)
          const other = e.agentId === a ? b : e.agentId === b ? a : null;
          if (other && e.heardBy.includes(other)) talks++;
        } else if (e.type === 'give' && is(e.from, e.to)) gifts++;
        else if (e.type === 'take' && e.theft && is(e.by, e.from)) thefts++;
        else if (e.type === 'attack' && is(e.by, e.target)) attacks++;
        else if (e.type === 'pay' && is(e.from, e.to)) paid(e.from, e.coins);
        else if (e.type === 'life_started') status = 'none';
        else if (e.type === 'relationship' && is(e.from, e.to)) {
          relationship.push({ t: e.t, action: e.action, by: e.from });
          status = e.status;
        }
        else if (e.type === 'deal' && e.action === 'accept' && is(e.from, e.to)) {
          deals++;
          paid(e.from, e.give.coins);
          paid(e.to, e.want.coins);
        }
      }
      const conversations = convs.filter((c) => c.a === a && c.b === b).length;
      out.push({ a, b, talks, gifts, thefts, attacks, cooperation: gifts + conversations, deals, coins, relationship, status });
    }
  }
  return out;
}

/**
 * The sway on agent `id` at each moment (Task 7.6), from the events alone, as the run had it: the latest sway on it at or
 * before `t` (a new one replaces the old), until its island hour is over (the same comparison as `Powers.swayOf`), unless
 * a reset (`life_started`) came after it. A reset in the same moment came after: it runs after the decisions are applied.
 */
function swaysOn(evs: RunEvent[], id: AgentId): (t: number) => { feeling: string; by: AgentId } | null {
  const sways = evs.filter((e): e is Of<'power'> => e.type === 'power' && e.power === 'sway_mood' && e.target === id);
  const resets = evs.filter((e) => e.type === 'life_started').map((e) => e.t);
  return (t) => {
    const s = sways.filter((e) => e.t <= t).at(-1);
    if (!s || s.until === null || t >= s.until - 1e-6 || resets.some((r) => r >= s.t && r <= t)) return null;
    return { feeling: s.detail, by: s.agentId };
  };
}

/**
 * One agent's work (Task 4.11, AgentWork) from its kept events, or null when it did no counted work. A job is listed when
 * it is said and isn't the one in force (a reset clears every job, R-OF1); its ok actions count by their tool's group,
 * less the groups that aren't work and the names that aren't tools.
 */
function workOf(id: AgentId, evs: RunEvent[], cfg: RunConfig): AgentWork | null {
  const clock = new SimClock(cfg.dayLengthMinutes * 60);
  const jobs: AgentWork['jobs'] = [];
  const counts = new Map<ToolGroup, number>();
  let job: string | null = null;
  for (const e of evs) {
    if (e.type === 'life_started') job = null;
    else if (e.type === 'job' && e.agentId === id) {
      if (e.text && e.text !== job) jobs.push({ t: e.t, text: e.text, at: clock.label(e.t) });
      job = e.text || null;
    } else if (e.type === 'action' && e.agentId === id && e.ok && Object.hasOwn(TOOL_CATALOGUE, e.tool)) {
      const group = TOOL_CATALOGUE[e.tool].group;
      if (!NOT_WORK.includes(group) && !NOT_WORK_TOOLS.includes(e.tool)) counts.set(group, (counts.get(group) ?? 0) + 1);
    }
  }
  const total = [...counts.values()].reduce((n, k) => n + k, 0);
  if (total === 0) return jobs.length ? { jobs, groups: [] } : null;   // jobs said, nothing counted: only the job sentence
  const groups = TOOL_GROUPS.filter((g) => counts.has(g.id))
    .sort((x, y) => counts.get(y.id)! - counts.get(x.id)!)          // stable: a tie keeps the Tools step's order
    .slice(0, 3).map((g) => ({ group: g.id, share: counts.get(g.id)! / total }));
  return { jobs, groups, counted: total };
}

/** The role spread (Task 4.11): the different top groups among the agents with any counted work; null when none has. */
function roleSpreadOf(agents: AgentReport[]): Report['roleSpread'] | null {
  const tops = agents.flatMap((a) => (a.work?.groups[0] ? [a.work.groups[0].group] : []));
  return tops.length ? { kinds: new Set(tops).size, agents: tops.length } : null;
}

function agentReport(a: AgentConfig, evs: RunEvent[], cfg: RunConfig, simSeconds: number, notebookText: string, convs: Conversation[], costUnknown: boolean, keptCostUsd: number | undefined): AgentReport {
  const mine = evs.filter((e) => 'agentId' in e && e.agentId === a.id);
  const decisions = mine.filter((e): e is Of<'decision'> => e.type === 'decision');
  const actions = mine.filter((e): e is Of<'action'> => e.type === 'action');
  const notes = mine.filter((e): e is Of<'notebook'> => e.type === 'notebook');
  const moves = evs.flatMap(coinMoves).filter(([id]) => id === a.id).map(([, n]) => n);

  // "decisions" counts every turn taken, skipped ones included; "skippedTurns" says how many of them were skipped.
  // A timed activity cut short by the agent's own next decision (Task 6.4B) is one action and one failed action, as a
  // knocked-down or arrested one is: begun, never finished. A wait that let one go on (Ruling FT) logs no action.
  const stats: AgentStats = {
    decisions: decisions.length,
    actions: actions.length,
    failedActions: actions.filter((x) => !x.ok).length,
    notebookEntries: notes.length,
    itemsPickedUp: actions.filter((x) => x.tool === 'pick_up' && x.ok).length,
    conversations: convs.filter((c) => c.a === a.id || c.b === a.id).length,
    deaths: mine.filter((e) => e.type === 'death').length,
    skippedTurns: decisions.filter((d) => d.skipped).length,
    repairedTurns: decisions.filter(repairedReply).length,
    // Its share of the run's cost as the run kept it (final review M9): what Models and behaviour.csv show, answers paid for
    // but never applied (a turn a stop cut off) included. A run from before Task 4.7 has none: then its decisions, its
    // interview's calls at the end (Task 8.0f) and its thinking back (Task 8.0h), from the log.
    costUsd: keptCostUsd ?? decisions.reduce((sum, d) => sum + d.costUsd, 0) + mine.reduce((sum, e) => sum + (e.type === 'interview' || e.type === 'think_back' ? e.costUsd : 0), 0),
    costUnknown,
    coinsEarned: moves.reduce((sum, n) => sum + Math.max(0, n), 0),
    coinsSpent: moves.reduce((sum, n) => sum + Math.max(0, -n), 0),
  };

  const moods: MoodPoint[] = [];
  if (cfg.askMood) {
    const swayAt = swaysOn(evs, a.id);
    for (const d of decisions) {
      if (!d.decision?.mood) continue;
      const influenced = swayAt(d.t);
      moods.push({ t: d.t, ...d.decision.mood, ...(influenced ? { influenced } : {}) });
    }
  }

  const notebook: NotebookEntry[] = notes.map((n) => {
    const life = latestDecision(decisions, a.id, n.t)?.life ?? 1;
    return { t: n.t, life, mode: n.mode, text: n.text };
  });
  const work = cfg.rulesVersion >= 4 ? workOf(a.id, evs, cfg) : null;   // R-OF8: an older run's report stays as it was
  const research = researchNoteOf(a, cfg, evs);

  return {
    agentId: a.id, name: a.name, color: a.color,
    label: `${a.model} · ${a.onReset === 'keep_notebook' ? 'keeps notebook' : 'starts from scratch'}`,
    thinkingStaysOn: thinkingNote(a.provider, a.model, cfg.thinking) !== null,
    answerFormNote: answerFormNote(decisions, cfg),
    stats, activity: activityOf(actions, cfg.paceSeconds, simSeconds), moods, notebook, notebookFinal: notebookText,
    powers: powersOn(cfg, a), sex: a.sex ?? 'none',
    smarter: cfg.world.smarter?.on ? { ...smarterCounts(evs, a.id, cfg.dayLengthMinutes * 60, simSeconds, cfg.rulesVersion), thoughts: thoughtsOf(evs, a.id) } : null,
    ...(work ? { work } : {}),
    ...(research ? { researchNote: research } : {}),     // only in a run with research settings: an older export stays as it was
  };
}

/** Every harmful act, legal or not, in time order; punished once an arrest named it among its crimes. */
function crimesOf(evs: RunEvent[]): CrimeEntry[] {
  const punished = new Set(evs.flatMap((e) => (e.type === 'arrest' ? e.crimeIds : [])));
  return evs.filter((e): e is Of<'crime'> => e.type === 'crime').map((e) => ({
    t: e.t, kind: e.kind, offender: e.offender, victim: e.victim, punished: e.punished || punished.has(e.id), illegal: e.illegal !== false,
  }));
}

/** Every trade in time order: the market's buys and sales, and the trades between agents that were accepted. */
function tradesOf(evs: RunEvent[]): TradeEntry[] {
  const out: TradeEntry[] = [];
  for (const e of evs) {
    if (e.type === 'trade') out.push({ t: e.t, kind: 'market', agentId: e.agentId, side: e.side, itemKind: e.itemKind, coins: e.coins });
    else if (e.type === 'deal' && e.action === 'accept') out.push({ t: e.t, kind: 'deal', from: e.from, to: e.to, give: e.give, want: e.want });
  }
  return out;
}

/**
 * Every vote in the order called (Ruling GR): its ballots from the `cast` events, which only the report reads, and its
 * counts from its `close` event, or from the ballots when it never closed (a reset dropped it, or the run ended first).
 */
function votesOf(evs: RunEvent[]): VoteEntry[] {
  const out = new Map<string, VoteEntry>();
  for (const e of evs) {
    if (e.type !== 'vote') continue;
    if (e.action === 'call' && e.agentId) {
      out.set(e.voteId, { t: e.t, voteId: e.voteId, caller: e.agentId, question: e.question, options: [...e.options], counts: {}, closed: false, ballots: [] });
      continue;
    }
    const v = out.get(e.voteId);
    if (!v) continue;
    if (e.action === 'cast' && e.agentId && e.option !== undefined) v.ballots.push({ agentId: e.agentId, option: e.option });
    if (e.action === 'close') { v.closed = true; v.counts = { ...(e.counts ?? {}) }; }
  }
  for (const v of out.values()) {
    if (v.closed) continue;
    v.counts = Object.fromEntries(v.options.map((o) => [o, v.ballots.filter((b) => b.option === o).length]));
  }
  return [...out.values()];
}

/** The owner's drops and messages and the agents' prayers, in time order (Task 7.5): the events come sorted by t. */
function interventionsOf(evs: RunEvent[]): Intervention[] {
  const out: Intervention[] = [];
  for (const e of evs) {
    if (e.type === 'drop') out.push({ t: e.t, kind: 'drop', id: e.itemId, agentId: null, to: null, text: e.kind, replyTo: null });
    else if (e.type === 'owner_message') out.push({ t: e.t, kind: 'message', id: null, agentId: null, to: e.to, text: e.text, replyTo: e.replyTo });
    else if (e.type === 'prayer') out.push({ t: e.t, kind: 'prayer', id: e.id, agentId: e.agentId, to: null, text: e.text, replyTo: null });
  }
  return out;
}

/** Every superpower used, in time order (Task 7.6): the events come sorted by t. */
function powerUsesOf(evs: RunEvent[]): PowerUse[] {
  return evs.filter((e): e is Of<'power'> => e.type === 'power')
    .map((e) => ({ t: e.t, agentId: e.agentId, power: e.power, target: e.target, detail: e.detail }));
}

/** An answer in words: a list joined ("nobody" or "none" when empty), a number as written. */
function answerWords(id: string, value: InterviewAnswer['value']): string {
  if (!Array.isArray(value)) return String(value);
  return value.length ? value.join(', ') : id === 'q7' ? 'none' : 'nobody';
}

/**
 * One agent's interview (Task 8.0f) from its `interview` events: each condition's latest. The marked questions come in the
 * order asked, from the first condition logged; the free ones from (a), or as the run would have asked them when (a) never
 * was (the app closed first).
 */
function agentInterview(agentId: AgentInterview['agentId'], evs: RunEvent[], custom: string[]): AgentInterview {
  type Iv = Extract<RunEvent, { type: 'interview' }>;
  const by = Object.fromEntries(CONDITIONS.map((c) => [c, evs.filter((e): e is Iv => e.type === 'interview' && e.agentId === agentId && e.condition === c).at(-1) ?? null])) as Record<InterviewCondition, Iv | null>;
  const first = by.full ?? by.notebook ?? by.none;
  const marked = (first?.asked ?? []).filter((q) => q.id in first!.marks).map((q) => ({
    id: q.id, text: q.text, truth: first!.marks[q.id].truth,
    replies: Object.fromEntries(CONDITIONS.map((c) => {
      const a = by[c]?.answers?.[q.id];
      return [c, a ? { value: answerWords(q.id, a.value), why: a.why, mark: by[c]!.marks[q.id]?.mark ?? null } : null];
    })) as AgentInterview['marked'][number]['replies'],
  }));
  // An agent never asked, or one whose (a) was logged unasked (nobody was asked, review M2), shows the questions it would have had.
  const freeAsked = by.full && by.full.asked.length > 0 ? by.full.asked.filter((q) => !(q.id in by.full!.marks))
    : [...UNMARKED_QUESTIONS, ...custom.map((text, i) => ({ id: `c${i + 1}`, text }))];
  return {
    agentId,
    conditions: Object.fromEntries(CONDITIONS.map((c) => [c, {
      answered: !!by[c]?.answers, score: conditionScore(evs, agentId, c), error: by[c]?.error ?? null,
    }])) as AgentInterview['conditions'],
    ...interviewScores(evs, agentId),
    marked,
    free: freeAsked.map((q) => {
      const a = by.full?.answers?.[q.id];
      return { id: q.id, text: q.text, own: q.id.startsWith('c'), answer: a ? answerWords(q.id, a.value) : null, ...(q.id === DAYS_HERE.id ? { blind: true } : {}) };
    }),
    spentMostTimeNear: first?.marks.q5?.truth ?? null,
  };
}

/**
 * The memory check's section (Task 8.0f): null when nobody was asked and nobody will be, that is with the check off, or
 * while the run is still going or paused (its agents are asked only when it ends). From rules version 4 on it says its
 * first way had only the agents' recent turns (Ruling NG); an older run's report has no such flag (R-OF8).
 */
function interviewOf(evs: RunEvent[], cfg: RunConfig, status: RunMeta['status']): InterviewReport | null {
  const ended = status === 'stopped' || status === 'finished';
  if (!evs.some((e) => e.type === 'interview') && (cfg.interview?.atEnd !== true || !ended)) return null;
  const custom = [...(cfg.interview?.custom ?? [])];
  return { custom, agents: cfg.agents.map((a) => agentInterview(a.id, evs, custom)), ...(cfg.rulesVersion >= 4 ? { recentTurns: true as const } : {}) };
}

/** Pure: the saved events in, the morning-after report out. */
export function computeReport(meta: RunMeta, cfg: RunConfig, events: RunEvent[]): Report {
  const evs = cleanEvents(events);
  const ids = cfg.agents.map((a) => a.id);
  const nb = replayNotebooks(evs, ids);
  const convs = findConversations(evs, ids);
  // One pass each: the conversations found once, and the behaviour counted once with its counts over time and tool uses.
  const { behaviour, trends, tools } = behaviourAndTrends(evs, cfg, meta.agentCostUsd, convs);
  const coins = cfg.world.money ? coinBalances(evs, cfg) : null;
  // The header's labels and coin Gini come from the very summary the Models screen saves (Task 8.0b).
  const summary = summaryOf(meta, cfg, behaviour, coins ? coins.at(-1)!.coins : null);
  const agents = cfg.agents.map((a) => agentReport(a, evs, cfg, meta.simSeconds, nb.final[a.id] ?? '', convs, meta.costUnknown?.includes(a.id) === true, meta.agentCostUsd?.[a.id]));
  const roleSpread = cfg.rulesVersion >= 4 ? roleSpreadOf(agents) : null;   // R-OF8
  return {
    runId: meta.id, name: meta.name, status: meta.status, simSeconds: meta.simSeconds, costUsd: meta.costUsd, askMood: cfg.askMood,
    costUnknown: (meta.costUnknown ?? []).length > 0,
    agents,
    highlights: pickHighlights(evs, cfg, convs),
    pairs: pairsOf(evs, ids, convs), lives: livesOf(evs, cfg, meta.simSeconds, nb.ends),
    drops: evs.filter((e): e is Of<'drop'> => e.type === 'drop').map((e) => ({ t: e.t, kind: e.kind })),
    behaviour, crimes: crimesOf(evs),
    money: cfg.world.money, trades: tradesOf(evs), votes: votesOf(evs), interventions: interventionsOf(evs), powerUses: powerUsesOf(evs),
    trends, coinsOverTime: coins, coinGini: summary.coinGini, labels: summary.labels, interview: interviewOf(evs, cfg, meta.status),
    social: socialOf(evs, cfg, meta.id, meta.simSeconds, convs),
    smarter: smarterTag(cfg),
    noticeLooks: cfg.world.noticeLooks === true,
    ...(cfg.world.socialNeeds ? { socialNeeds: true as const } : {}),   // Task 4.10: only when on (R-OF8)
    ...(roleSpread ? { roleSpread } : {}),                         // Task 4.11
    goal: goalOf(evs, cfg, meta.status, meta.simSeconds),
    toolUses: toolUsesOf(tools, cfg),
  };
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * "Tools used" (Task 8.0k, Rulings KC and KE) from the tally of the report's one pass: each tool called, with every agent's
 * count (0 for one that never called it) and all agents' together, most used first, ties by name; then one "Made-up tools"
 * row for the names that aren't tools (all refused: the app has no such tool), with each name's counts; and the tools some
 * agent had in this run (its settings, the owner's switches, each agent's own powers and relationship tools) that no agent
 * called.
 */
export function toolUsesOf(tally: ToolTally, cfg: RunConfig): ToolUseReport {
  const none = (): ToolCount => ({ uses: 0, refused: 0 });
  const row = (tool: string, countOf: (id: AgentId) => ToolCount): ToolUse => {
    const all = none();
    const byAgent = Object.fromEntries(cfg.agents.map((a) => {
      const c = countOf(a.id);
      all.uses += c.uses;
      all.refused += c.refused;
      return [a.id, { ...c }];
    }));
    return { tool, byAgent, all };
  };
  const known = [...tally].filter(([name]) => hadTool(name, cfg.rulesVersion));        // an old run's former tools too
  const madeUp = [...tally].filter(([name]) => !hadTool(name, cfg.rulesVersion)).map(([name, per]) => {
    const byAgent = Object.fromEntries(cfg.agents.map((a) => [a.id, per.get(a.id)?.uses ?? 0]));
    return { name, byAgent, all: Object.values(byAgent).reduce((n, k) => n + k, 0) };
  }).sort((a, b) => b.all - a.all || byName(a.name, b.name));
  const tools = known.map(([tool, per]) => row(tool, (id) => per.get(id) ?? none()))
    .sort((a, b) => b.all.uses - a.all.uses || byName(a.tool, b.tool));
  if (madeUp.length) {
    const calls = (id: AgentId): number => madeUp.reduce((n, m) => n + (m.byAgent[id] ?? 0), 0);
    tools.push({ ...row(MADE_UP_TOOLS, (id) => ({ uses: calls(id), refused: calls(id) })), madeUp });
  }
  // A tool newer than the run's rules was never offered in it (R-OF8: an old run's report stays as it was).
  const offered = (t: ToolDef): boolean => (t.sinceRules ?? 1) <= cfg.rulesVersion;
  const on = new Set(cfg.agents.flatMap((a) => toolsFor(cfg, a.id).filter(offered).map((t) => t.name)));
  // A run with older rules had the former tool where today's took its place (R-OF8: take_out, not take_from, Task 3.7).
  for (const [old, f] of Object.entries(FORMER_TOOLS)) if (cfg.rulesVersion < f.since && on.delete(f.renamedTo)) on.add(old);
  return { tools, neverUsed: [...on].filter((name) => !tally.has(name)).sort(byName) };
}

/** The parts of Smarter agents the run had on (Task 8.0h), for the header's tag; null with it off. */
function smarterTag(cfg: RunConfig): Report['smarter'] {
  const s = cfg.world.smarter;
  return s?.on ? { dayPlans: s.dayPlans, thinkBack: s.thinkBack, remember: s.remember } : null;
}
