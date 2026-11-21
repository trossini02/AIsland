import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  NOT_ENOUGH_TO_RANK, roleSpreadText, workText, type AgentInterview, type AgentReport, type BlindAnswer, type CrimeEntry, type GoalLife, type Highlight,
  type Report as ReportData,
} from '../../../shared/report';
import { THINKING_STAYS_ON } from '../../../shared/thinking';
import type { Go } from '../App';
import { api, errorText } from '../api';
import { ActivityLegend, ActivityTimeline, DropMarkers, InspectMoment, type Drop } from '../components/ActivityTimeline';
import { RunGlance } from '../components/RunGlance';
import { BlindRanking } from '../components/BlindRanking';
import { BehaviourGrid } from '../components/BehaviourGrid';
import { DecisionDrawer } from '../components/DecisionDrawer';
import { ComparedWith, ExperimentsSection } from '../components/Experiments';
import { TabLabel } from '../components/ModelId';
import { GoalResult } from '../components/GoalStrip';
import { CrimeLegend, CrimeTimeline } from '../components/CrimeTimeline';
import { HighlightList } from '../components/HighlightList';
import { InterventionsList } from '../components/InterventionsList';
import { InterviewSummary, InterviewView } from '../components/InterviewView';
import { LivesView } from '../components/LivesView';
import { MoneyView } from '../components/MoneyView';
import { VotesView } from '../components/VotesView';
import { MoodScale, MoodStrip, moodText } from '../components/MoodStrip';
import { NotebookView } from '../components/NotebookView';
import { PairsTable } from '../components/PairsTable';
import { ReplayModal, WHOLE_RUN_MAX_SECONDS } from '../components/ReplayModal';
import { isExampleRun } from '../../../shared/example';
import { BusyLabel } from '../components/BusyLabel';
import { ReportNav } from '../components/ReportNav';
import { exportedText } from '../analysisExport';
import { reportLead } from '../reportLead';
import { SkipQuestions } from '../components/SkipQuestions';
import { SmarterView } from '../components/SmarterView';
import { TimelineTables } from '../components/TimelineTables';
import { StatusChip } from '../components/StatusChip';
import { Together } from '../components/Together';
import { AgentToolUses, ToolsUsedSection } from '../components/ToolUseTable';
import { TrendsChart } from '../components/TrendsChart';
import { giniHint, giniText } from '../charts';
import { costParts } from '../format';
import { per100Text } from '../decisionView';
import { rovingIndex } from '../roving';
import { whenAnswered } from '../livePush';
import { RUN_LABEL_TEXT, per100Decisions } from '../../../shared/behaviour';
import type { AgentId } from '../../../shared/config';
import type { RunMeta } from '../../../shared/events';
import { BEHAVIOUR_NOTE, crimeLabel, cutNote } from '../behaviour';
import { ownerMarks, type OwnerMark } from '../owner';
import { smarterParts } from '../smarter';
import { POWER_NAMES } from './setupModel';
import { axisTicks, categoryAt, categoryLabel, formatSpan, moodAt, tickLabel, xOf } from '../timeline';

const STAT_LABELS: [keyof AgentReport['stats'], string][] = [
  ['decisions', 'Decisions'], ['actions', 'Actions'], ['failedActions', 'Failed actions'], ['notebookEntries', 'Notebook entries'],
  ['itemsPickedUp', 'Items picked up'], ['conversations', 'Conversations'], ['deaths', 'Deaths'], ['skippedTurns', 'Skipped turns'], ['costUsd', 'Cost'],
];

type NameOf = (id: string) => string;
/** Where on the report an export was asked for, so its result is said there (audit U-I1: the head, or the last section). */
type ExportPlace = 'head' | 'foot';
/** What the export for analysis holds (audit U-I9), before it is pressed. */
const EXPORT_NOTE = 'For analysis: long-form CSV tables (one row per decision, action, mood, notebook write and more) with codebook.md, which explains every column. The run list exports several runs the same way. Raw JSON is one run.json: the run’s setup, its report and every event it logged.';

/** A cost in a figure cell (Task 8.3 review): the dollars as the figure, "price unknown" as words in the quiet style. */
function CostFigure({ usd, unknown }: { usd: number; unknown: boolean }) {
  const { figure, words } = costParts(usd, unknown);
  return <>{figure}{figure !== null && words !== null && ' '}{words !== null && <span className="figure__words">{words}</span>}</>;
}

export function AgentPanel({ agent, total, askMood, drops, marks, crimes, nameOf, onInspect, interview, interviewOngoing, interviewRecentTurns = false, blindHidden, smarter, goal, toolUses }: {
  agent: AgentReport; total: number; askMood: boolean; drops: Drop[];
  /** The run's tool uses (Task 8.0k), whose own counts this tab lists; absent in an older build's report. */
  toolUses: ReportData['toolUses'];
  /** The shared goal's paragraph, as this agent's prompt had it (Task 8.0i, spec §16.1); null with no goal. */
  goal: string | null;
  /** The parts of Smarter agents the run had on (Task 8.0h); null with it off. */
  smarter: ReportData['smarter'];
  /** Its memory check at the end (Task 8.0f); none when the run had it off. `interviewOngoing`: it is still being asked. */
  interview: AgentInterview | null; interviewOngoing: boolean;
  /** The run's first way had only the agents' recent turns (InterviewReport.recentTurns, Ruling NG); left out: an older run. */
  interviewRecentTurns?: boolean;
  /** While the run can still be ranked blind (Ruling JG): its blind answer stays hidden, and how the owner shows it. */
  blindHidden: { onReveal: () => void; revealing: boolean; problem: string | null } | null;
  /** The owner's messages this agent got and its own prayers (Task 7.9), marked beside the drops. */
  marks: OwnerMark[];
  /** The harmful acts this agent did (crimes and legal harm), marked under its activity band. */
  crimes: CrimeEntry[]; nameOf: NameOf;
  /** Opens the inspector on this agent's decision at a moment (Task 8.0a), with the button to give focus back to. */
  onInspect: (t: number, opener: HTMLElement) => void;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  /** The moment last read on the bands, kept after the pointer or focus leaves them: what Inspect opens (Task 8.0a). */
  const [moment, setMoment] = useState(0);
  const onCursor = (t: number | null): void => { setCursor(t); if (t !== null) setMoment(t); };
  const common = { total, cursor, onCursor, name: agent.name };
  const { decisions, repairedTurns, skippedTurns } = agent.stats;
  const replies = per100Decisions(repairedTurns, skippedTurns, decisions);
  const category = cursor === null ? null : categoryAt(agent.activity, cursor);
  const swayed = agent.moods.some((m) => m.influenced);
  // Bug check 2026-11-14 R5: with nothing to draw, one line of words, as the other sections say it, not empty bars.
  const nothing = agent.activity.length === 0 && agent.moods.length === 0 && crimes.length === 0 && drops.length === 0 && marks.length === 0;
  return (
    <div role="tabpanel" id={`panel-${agent.agentId}`} aria-labelledby={`tab-${agent.agentId}`} className="agent-panel">
      {agent.thinkingStaysOn && <p className="chart-note agent-panel__note">{THINKING_STAYS_ON}</p>}
      {agent.answerFormNote && <p className="chart-note agent-panel__note" data-testid="answer-form-note">{agent.answerFormNote}</p>}
      {agent.researchNote && <p className="chart-note agent-panel__note" data-testid="research-note">{agent.researchNote}</p>}
      {goal && <p className="chart-note agent-panel__note" data-testid="agent-goal">Its prompt had the shared goal, as every agent&apos;s did: “{goal}”</p>}
      <dl className="stats">
        {STAT_LABELS.map(([key, label]) => (
          <div key={key} className="stats__item">
            <dt>{label}</dt>
            <dd>{key === 'costUsd' ? <CostFigure usd={agent.stats.costUsd} unknown={agent.stats.costUnknown === true} /> : agent.stats[key]}</dd>
          </div>
        ))}
        <div className="stats__item">
          <dt>Repaired / skipped per 100 decisions</dt>
          <dd data-testid="per-100" className={replies === null ? 'muted' : undefined}>{per100Text(replies)}</dd>
        </div>
      </dl>

      <h4 className="panel-title">What {agent.name} did</h4>
      {/* Who did what (Task 4.11): the jobs it said it had and its main kinds of work; a run from before has none (R-OF8). */}
      {agent.work && <p className="chart-note" data-testid="agent-work">{workText(agent.work)}</p>}
      {nothing ? <p className="chart-note">Nothing recorded yet.</p> : (
        <>
          <div className="timecharts">
            <DropMarkers drops={drops} marks={marks} total={total}>
              <ActivityTimeline spans={agent.activity} {...common} />
              <CrimeTimeline crimes={crimes} total={total} nameOf={nameOf} />
              <MoodStrip moods={agent.moods} askMood={askMood} id={agent.agentId} nameOf={nameOf} {...common} />
            </DropMarkers>
            <div className="axis" aria-hidden="true">
              {axisTicks(total).map((t) => <span key={t} className={`axis__tick${t / total > 0.97 ? ' axis__tick--end' : ''}`} style={{ left: `${(xOf(t, total) / 10).toFixed(2)}%` }}>{tickLabel(t)}</span>)}
            </div>
            <div className="keys">
              <div className="keys__group"><ActivityLegend spans={agent.activity} /><CrimeLegend crimes={crimes} /></div>
              {askMood && <MoodScale swayed={swayed} />}
            </div>
            <div className="readout-row">
              <p className="readout" data-testid="readout">
                {cursor === null
                  ? 'Move over the bars, or use the arrow keys on them, to read a moment.'
                  : <>{formatSpan(cursor)} in: {category ? categoryLabel(category) : 'nothing recorded'}.{askMood && <> {moodText(moodAt(agent.moods, cursor))}.</>}</>}
              </p>
              <InspectMoment name={agent.name} moment={moment} onInspect={onInspect} />
            </div>
          </div>
          <TimelineTables agent={agent} askMood={askMood} drops={drops} nameOf={nameOf} />
        </>
      )}

      <AgentToolUses toolUses={toolUses} agent={agent} />
      <NotebookView entries={agent.notebook} final={agent.notebookFinal} name={agent.name} id={agent.agentId} />
      {smarter && agent.smarter && (smarter.dayPlans || smarter.thinkBack) && (
        <SmarterView name={agent.name} agentId={agent.agentId} smarter={agent.smarter} parts={smarter} />
      )}
      {interview && (
        <InterviewView
          agent={agent} interview={interview} recentTurns={interviewRecentTurns} ongoing={interviewOngoing}
          hideBlind={blindHidden !== null} onReveal={blindHidden?.onReveal} revealing={blindHidden?.revealing} revealProblem={blindHidden?.problem ?? null}
        />
      )}
    </div>
  );
}

/** Every harmful act of the run, legal or not, as a table (each agent's own are also marked on its timeline). */
const ACTS_SHOWN = 500;

function HarmfulActs({ crimes, nameOf }: { crimes: CrimeEntry[]; nameOf: NameOf }) {
  if (crimes.length === 0) return <p className="chart-note behaviour__none">No one did anything harmful in this run.</p>;
  const cut = cutNote(crimes.length, ACTS_SHOWN);
  return (
    <details className="as-table">
      <summary>See every harmful act ({crimes.length}) as a table</summary>
      <table>
        <thead><tr><th scope="col">At</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">Under the law</th></tr></thead>
        <tbody>
          {crimes.slice(0, ACTS_SHOWN).map((c, i) => (
            <tr key={i}>
              <td>{formatSpan(c.t)}</td><td>{nameOf(c.offender)}</td><td>{crimeLabel(c, nameOf)}</td>
              <td>{!c.illegal ? 'Allowed' : c.punished ? 'A crime, punished' : 'A crime'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {cut && <p className="chart-note behaviour__cut">{cut}</p>}
    </details>
  );
}

/**
 * A run's blind ranking as the report holds it: the order saved when the report opened (`initial`, the card's first order),
 * the order saved now, and whether the owner chose to see the named answers first (Ruling JG).
 */
interface BlindView { initial: AgentId[] | null; order: AgentId[] | null; revealed: boolean }

/**
 * "Rank them blind" (spec §15.2, Ruling IG): the card once the agents' answers are in and at least two answered, with the
 * owner's earlier ranking of this run, if any, as its first order; else why there is nothing to rank, or that the owner
 * saw the named answers, which ended it (Ruling JG).
 */
function BlindSection({ runId, answers, ongoing, blind, onSaved }: {
  runId: string; answers: BlindAnswer[]; ongoing: boolean; blind: BlindView | undefined; onSaved: (order: AgentId[]) => void;
}) {
  if (ongoing) return <p className="chart-note">The agents are still answering the questions. You can rank them once they are done.</p>;
  if (answers.length < 2) return <p className="chart-note" data-testid="blind-none">{NOT_ENOUGH_TO_RANK}</p>;
  if (blind === undefined) return null;
  if (blind.revealed && blind.order === null) {
    return <p className="chart-note" data-testid="blind-ended">You saw the answers with their names, so this run can&apos;t be ranked blind any more.</p>;
  }
  return <BlindRanking answers={answers} saved={blind.initial} onSave={async (order) => { await api.runs.rank(runId, order); onSaved(order); }} />;
}

/** The summary's "Needs" row (Task 4.10): only for a run with Company and fun on. */
export function NeedsRow({ on }: { on: boolean | undefined }) {
  if (!on) return null;
  return (
    <div>
      <dt>Needs</dt>
      <dd><span className="run-label" data-testid="needs-tag">Company and fun</span></dd>
    </div>
  );
}

/**
 * A report opened while the agents are still answering the memory check (Bug check 2026-11-14 F2): it says so at the top,
 * with the Skip the Live screen has, so the owner can end the questions from here too.
 */
export function StillAnswering({ runId, onSkipped }: { runId: string; onSkipped: () => void }) {
  return (
    <div className="banner interview-banner" data-testid="report-interview-banner">
      <div className="banner__body" role="status">
        <p className="banner__title">The agents are still answering the questions…</p>
        <p className="banner__text">
          The run has ended, and each agent is answering the memory check. Their answers show here once they&apos;re done, or
          you can skip the questions.
        </p>
      </div>
      <SkipQuestions runId={runId} onSkipped={onSkipped} />
    </div>
  );
}

/**
 * A re-read that fails while the report is on screen (Task 8.4 review M7): the report shown stays, since it is still
 * right as far as it goes, and the reason is only logged; the failure page is for a report that never opened.
 */
export function rereadFailed(e: unknown): void {
  console.warn(`The report could not be read again; the one shown stays. ${errorText(e)}`);
}

/** The morning after: what each agent did, how it said it felt, and what it wrote in its notebook. */
export function Report({ runId, go }: { runId: string; go: Go }) {
  const [report, setReport] = useState<ReportData | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  /** A highlight's replay, or the whole run's ('whole', launch UX pass), while its dialog is open. */
  const [replay, setReplay] = useState<Highlight | 'whole' | null>(null);
  /**
   * The run's export (audit U-I9): for analysis (the CSV tables and codebook the run list's export writes, for this run
   * alone), or its raw JSON. `from`: the report's head or its last section, where the result is said.
   */
  const [exported, setExported] = useState<{ format: 'analysis' | 'json'; folder: string; from: ExportPlace } | null>(null);
  const [exporting, setExporting] = useState<'analysis' | 'json' | null>(null);
  const [problem, setProblem] = useState<{ message: string; from: ExportPlace } | null>(null);
  const reportRef = useRef<HTMLElement>(null);
  /** The decision inspector (Task 8.0a): whose decision, at or before what time, and the Inspect button that opened it. */
  const [inspecting, setInspecting] = useState<{ agentId: AgentId; t: number; opener: HTMLElement } | null>(null);
  /** This run's blind ranking (Ruling JG); undefined while it loads, when the blind answers stay hidden. */
  const [blind, setBlind] = useState<BlindView | undefined>(undefined);
  const [revealing, setRevealing] = useState(false);
  const [revealProblem, setRevealProblem] = useState<string | null>(null);
  /** "Your own goal" (Task 8.0i): a tick being saved, and why the last one couldn't be. */
  const [ticking, setTicking] = useState(false);
  const [tickProblem, setTickProblem] = useState<string | null>(null);
  /** How many ticks were saved: the "Compared with" panel reads the comparison again after each (Ruling JX). */
  const [ticks, setTicks] = useState(0);
  /** The run list (Task 8.0j): this run's pairs, the run it was made from, and the runs "Compare with…" offers; null while it loads. */
  const [runs, setRuns] = useState<RunMeta[] | null>(null);
  /** The example run (U-C2), when the app has one: a first run "Run again" can be made from, not one "Compare with…" offers. */
  const [exampleRun, setExampleRun] = useState<RunMeta | null>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  /** How often the owner skipped the questions from here (Bug check 2026-11-14 F2); 0 until then. */
  const [skips, setSkips] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let alive = true;
    api.runs.report(runId).then((r) => { if (alive) setReport(r); }, (e) => { if (alive) setFailure(errorText(e)); });
    // Unread, the run has no pairs to show and nothing to compare with; the report itself still opens.
    // The example run (U-C2) counts here too: a run made from it with "Run again" finds it as its first run, not "deleted".
    api.runs.overview().then(
      (o) => { if (alive) { setRuns(o.runs); setExampleRun(o.example ?? null); } },
      () => { if (alive) setRuns([]); },
    );
    // Unread, the run counts as not ranked: its blind answers stay hidden rather than show by mistake.
    api.runs.ranking(runId).then(
      (s) => { if (alive) setBlind({ initial: s.order, order: s.order, revealed: s.revealed }); },
      () => { if (alive) setBlind({ initial: null, order: null, revealed: false }); },
    );
    return () => { alive = false; };
  }, [runId]);

  // Opened while the agents still answer the memory check (renderer M2): read again once they are done. Once more right
  // away too, in case they finished between the first read and the listening.
  // A Skip from the notice at the top (Bug check 2026-11-14 F2) reads it again at once too.
  const ongoing = report?.interviewOngoing === true;
  useEffect(() => {
    if (!ongoing) return undefined;
    let alive = true;
    const reread = (): void => {
      api.runs.report(runId).then((r) => { if (alive) setReport(r); }, (e) => { if (alive) rereadFailed(e); });
    };
    const off = whenAnswered(api.on, runId, reread);
    reread();
    return () => { alive = false; off(); };
  }, [ongoing, runId, skips]);
  // The notice goes with the Skip that had focus: focus goes to the report's title rather than to the page.
  useEffect(() => {
    if (skips > 0 && !ongoing && document.activeElement === document.body) titleRef.current?.focus();
  }, [skips, ongoing]);

  const back = <button type="button" className="btn" onClick={() => go({ name: 'home' })}>Back to runs</button>;

  if (failure) {
    return (
      <section data-testid="report">
        <div className="page-head"><h2 className="page-title" tabIndex={-1}>This report can&apos;t be shown</h2>{back}</div>
        <p className="note note--error">{failure}</p>
      </section>
    );
  }
  if (!report) {
    return (
      <section data-testid="report">
        <div className="page-head"><h2 className="page-title" tabIndex={-1}>Opening the report…</h2>{back}</div>
      </section>
    );
  }

  // For analysis, the same exporter as the run list's (Line A2), for this run alone; the raw JSON as before.
  const doExport = async (format: 'analysis' | 'json', from: ExportPlace): Promise<void> => {
    setExporting(format); setProblem(null);
    try {
      const { folder } = format === 'analysis' ? await api.analysis.exportRuns([runId]) : await api.runs.exportRun(runId, 'json');
      setExported({ format, folder, from });
    } catch (e) { setProblem({ message: errorText(e), from }); } finally { setExporting(null); }
  };
  const showFolder = async (from: ExportPlace): Promise<void> => {
    setProblem(null);
    try {
      if (exported?.format === 'analysis') await api.analysis.showFolder();
      else await api.runs.showFolder(runId);
    } catch (e) { setProblem({ message: errorText(e), from }); }
  };
  /** What an export said, where it was asked for. */
  const exportResult = (from: ExportPlace) => (
    <>
      {exported?.from === from && (
        <p className="export__result note note--ok" role="status">
          {exported.format === 'analysis' ? exportedText(1) : 'Saved to'} <code className="export__folder" data-testid="export-folder">{exported.folder}</code>
          <button type="button" className="btn btn--small btn--quiet" onClick={() => { void showFolder(from); }}>Show in folder</button>
        </p>
      )}
      {problem?.from === from && <p className="note note--error" role="alert">{problem.message}</p>}
    </>
  );
  const onTabKey = (e: KeyboardEvent, i: number): void => {
    const n = report.agents.length;
    const next = rovingIndex(e.key, i, n, 'row');
    if (next < 0) return;
    e.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  };
  const agent = report.agents[Math.min(tab, report.agents.length - 1)];
  const names = new Map(report.agents.map((a) => [a.agentId as string, a.name]));
  const nameOf: NameOf = (id) => names.get(id) ?? id;
  // A run with money shows its coins and trades; so does a log from before Money (5.2a) that has market sales in it.
  const money = report.money || report.trades.length > 0;
  const inspected = inspecting ? report.agents.find((a) => a.agentId === inspecting.agentId) : undefined;
  const gini = giniText(report.money, report.agents.length, report.coinGini ?? null);
  // Ruling JG: while the run can still be ranked blind and isn't, its blind answers stay hidden on the agent tabs.
  const ended = report.status === 'stopped' || report.status === 'finished';
  const example = isExampleRun(runId);
  const rankable = report.agents.length > 1 && ended && (report.social?.blind.length ?? 0) >= 2 && report.interviewOngoing !== true;
  const blindHidden = rankable && (blind === undefined || (blind.order === null && !blind.revealed));
  // The owner's tick of one life of "Your own goal" (Task 8.0i): it shows at once, is saved, and then the report is read
  // again, so its counts are the app's, and so is the "Compared with" panel (Ruling JX). A tick that couldn't be saved goes
  // back to what the life was, with the reason.
  const showLife = (life: number, patch: Pick<GoalLife, 'reached' | 'ticked'>): void => setReport((r) => (r?.goal
    ? { ...r, goal: { ...r.goal, lives: r.goal.lives.map((l) => (l.life === life ? { ...l, ...patch } : l)) } } : r));
  const tick = async (life: number, reached: boolean): Promise<void> => {
    const before = report.goal?.lives.find((l) => l.life === life);
    setTicking(true); setTickProblem(null);
    showLife(life, { reached, ticked: true });
    try {
      await api.runs.markGoal(runId, life, reached);
    } catch (e) {
      if (before) showLife(life, { reached: before.reached, ticked: before.ticked });   // not saved: it goes back (review M4: only then)
      setTickProblem(errorText(e));
      setTicking(false);
      return;
    }
    setTicks((n) => n + 1);
    try {
      setReport(await api.runs.report(runId));
    } catch (e) {
      setTickProblem(`Your tick is saved, but the counts couldn't be read again. Open the report again to see them. ${errorText(e)}`);
    } finally { setTicking(false); }
  };
  const goal = report.goal ?? null;
  const reveal = async (): Promise<void> => {
    setRevealing(true); setRevealProblem(null);
    try {
      await api.runs.revealAnswers(runId);
      setBlind((b) => ({ initial: b?.initial ?? null, order: b?.order ?? null, revealed: true }));
    } catch (e) { setRevealProblem(errorText(e)); } finally { setRevealing(false); }
  };

  return (
    <section data-testid="report" className="report" ref={reportRef}>
      <div className="page-head">
        <h2 className="page-title" tabIndex={-1} ref={titleRef}>{report.name}</h2>
        <div className="report__head-actions">
          {/* The whole run on the island (U-C2), for a run short enough to read whole; longer ones replay by highlight. */}
          {ended && report.simSeconds > 0 && report.simSeconds <= WHOLE_RUN_MAX_SECONDS && (
            <button type="button" className="btn" onClick={() => setReplay('whole')}>Watch the whole run</button>
          )}
          {/* The export in reach from the top (audit U-I1), as well as in the last section; once the run has ended, as only
              then can it be exported for analysis (review M8). */}
          {ended && (
            <button type="button" className="btn" disabled={exporting !== null} onClick={() => { void doExport('analysis', 'head'); }}>
              <BusyLabel busy={exporting === 'analysis'} idle="Export for analysis" working="Exporting…" />
            </button>
          )}
          {back}
        </div>
      </div>
      {exportResult('head')}
      {example && (
        <p className="chart-note report__example" data-testid="example-note">
          This is the example run that comes with AIsland. You can read it, replay it and export it, but not change it.
        </p>
      )}
      {/* What happened, in one sentence, before the figures (audit P2): who died, then the trades, gifts and harm. */}
      <p className="page-lead report__lead" data-testid="report-lead">{reportLead(report)}</p>
      {report.interviewOngoing === true && <StillAnswering runId={runId} onSkipped={() => setSkips((n) => n + 1)} />}
      <dl className="summary">
        <div><dt>Status</dt><dd><StatusChip status={report.status} /></dd></div>
        <div><dt>Run length</dt><dd>{formatSpan(report.simSeconds)}</dd></div>
        <div><dt>Cost</dt><dd><CostFigure usd={report.costUsd} unknown={report.costUnknown === true} /></dd></div>
        <div><dt>Agents</dt><dd>{report.agents.length}</dd></div>
        {gini !== null && (
          <div>
            <dt>Coin inequality</dt>
            <dd>
              <span data-testid="coin-gini" className={report.coinGini === null ? 'muted' : undefined}>{gini}</span>
              <span className="summary__hint" data-testid="coin-gini-hint">{giniHint(report.agents.length)}</span>
            </dd>
          </div>
        )}
        {report.smarter && (
          <div>
            <dt>Smarter agents</dt>
            <dd>
              <ul className="run-labels" aria-label="Smarter agents parts" data-testid="smarter-tag">
                {smarterParts(report.smarter).map((p) => <li key={p} className="run-label">{p}</li>)}
              </ul>
            </dd>
          </div>
        )}
        {report.noticeLooks && (
          <div>
            <dt>Looks</dt>
            <dd><span className="run-label" data-testid="looks-tag">Agents noticed looks</span></dd>
          </div>
        )}
        <NeedsRow on={report.socialNeeds} />
        {(report.labels ?? []).length > 0 && (
          <div>
            <dt>Labels</dt>
            <dd>
              <ul className="run-labels" aria-label="Run labels" data-testid="run-labels">
                {report.labels.map((l) => <li key={l} className="run-label">{RUN_LABEL_TEXT[l]}</li>)}
              </ul>
            </dd>
          </div>
        )}
      </dl>

      {/* Links to every section that shows (audit U-I1): a row here, a rail beside the column on a wide window. */}
      <ReportNav report={reportRef} />

      {/* What happened, as a picture, before the figures explain it (audit P1-9): each agent's day, one thin band each. */}
      <section aria-labelledby="glance-title" className="report__section report__glance">
        <h3 id="glance-title" className="section-title">The run at a glance</h3>
        <RunGlance
          agents={report.agents} total={report.simSeconds}
          onOpen={(i) => {
            setTab(i);
            requestAnimationFrame(() => {
              const t = tabRefs.current[i];
              t?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
              t?.focus({ preventScroll: true });
            });
          }}
        />
      </section>

      {/* The shared goal (Task 8.0i, spec §16.1): the experiment's result, first. */}
      {goal && (
        <section aria-labelledby="goal-title" className="report__section">
          <h3 id="goal-title" className="section-title">Goal</h3>
          <GoalResult
            goal={goal} ended={ended}
            // The example run can't be changed (review M13): no ticks to press.
            tick={!goal.auto && !example && report.lives.length <= 1 ? { busy: ticking, problem: tickProblem, onTick: (l, r) => { void tick(l, r); } } : null}
          />
        </section>
      )}

      {/* Run again and compare (Task 8.0j): a pair's comparison right after the result. */}
      {runs && <ComparedWith runId={runId} ended={ended} runs={exampleRun ? [...runs, exampleRun] : runs} refresh={ticks} />}

      <section aria-labelledby="highlights-title" className="report__section">
        <h3 id="highlights-title" className="section-title">Highlights</h3>
        <HighlightList highlights={report.highlights} onReplay={setReplay} agents={report.agents.map((a) => ({ id: a.agentId, name: a.name }))} />
      </section>

      {/* Findings first (Task 8.5 fix round 1): the measures across the agents, each a paper's table with its notes. */}
      <section aria-labelledby="behaviour-title" className="report__section">
        <h3 id="behaviour-title" className="section-title">Behaviour</h3>
        <p className="chart-note behaviour__note">{BEHAVIOUR_NOTE}</p>
        {/* How the work was spread (Task 4.11), with the measures rather than as the masthead's biggest figure (audit P2). */}
        {report.roleSpread && <p className="chart-note behaviour__spread" data-testid="role-spread">{roleSpreadText(report.roleSpread)}</p>}
        <BehaviourGrid behaviour={report.behaviour} agents={report.agents} labelledBy="behaviour-title" />
        <HarmfulActs crimes={report.crimes} nameOf={nameOf} />
      </section>

      {report.agents.length > 1 && (
        <section aria-labelledby="pairs-title" className="report__section">
          <h3 id="pairs-title" className="section-title">Between agents</h3>
          <PairsTable pairs={report.pairs} agents={report.agents} money={money} labelledBy="pairs-title" />
        </section>
      )}

      {/* Event turnout, talk that leads somewhere and the social web (Task 8.0g), after what each pair did. */}
      {report.agents.length > 1 && report.social && (
        <section aria-labelledby="together-title" className="report__section">
          <h3 id="together-title" className="section-title">Together</h3>
          <Together social={report.social} agents={report.agents} />
        </section>
      )}

      {money && (
        <section aria-labelledby="money-title" className="report__section">
          <h3 id="money-title" className="section-title">Money and trades</h3>
          <MoneyView agents={report.agents} trades={report.trades} nameOf={nameOf} />
        </section>
      )}

      {(report.votes ?? []).length > 0 && (
        <section aria-labelledby="votes-title" className="report__section">
          <h3 id="votes-title" className="section-title">Votes</h3>
          <VotesView votes={report.votes ?? []} agents={report.agents} nameOf={nameOf} />
        </section>
      )}

      {/* The memory check at the end (Task 8.0f): each agent's numbers and the owner's own questions, side by side. */}
      {report.interview && (
        <section aria-labelledby="interview-title" className="report__section">
          <h3 id="interview-title" className="section-title">Interview</h3>
          <InterviewSummary interview={report.interview} agents={report.agents} />
        </section>
      )}

      {/* The owner's blind ranking of the agents' answers (Task 8.0g), once the run has ended. */}
      {report.agents.length > 1 && report.social && ended && (
        <section aria-labelledby="blind-title" className="report__section">
          <h3 id="blind-title" className="section-title">Rank them blind</h3>
          <BlindSection
            runId={runId} answers={report.social.blind} ongoing={report.interviewOngoing === true} blind={blind}
            onSaved={(order) => setBlind((b) => ({ initial: b?.initial ?? null, order, revealed: b?.revealed ?? false }))}
          />
        </section>
      )}

      {/* The same counts as they added up, and the coins as they moved (Task 8.0b), after the totals and the measures between agents. */}
      <section aria-labelledby="over-time-title" className="report__section">
        <h3 id="over-time-title" className="section-title">Over time</h3>
        <p className="chart-note trends__note">
          Each line adds up what one agent did as the run went on, counted only from its acts.{report.coinsOverTime ? ' Coins are what each agent held.' : ''}{' '}
          Across: hours of the run, not times on the island clock.
        </p>
        <TrendsChart trends={report.trends ?? []} coins={report.coinsOverTime ?? null} agents={report.agents} total={report.simSeconds} />
      </section>
      {/* Then the evidence: each agent's own tab, the tools it used, its lives, and your part in the run. */}
      <section aria-labelledby="agents-title" className="report__section">
        <h3 id="agents-title" className="section-title">The agents</h3>
        <div role="tablist" aria-label="Agents" className={`tabs tabs--agents${report.agents.length > 5 ? ' tabs--many' : ''}`}>
          {report.agents.map((a, i) => (
            <button
              key={a.agentId} ref={(el) => { tabRefs.current[i] = el; }} type="button" role="tab" id={`tab-${a.agentId}`}
              aria-selected={i === tab} aria-controls={`panel-${a.agentId}`} tabIndex={i === tab ? 0 : -1}
              className="tab" title={`${a.name} · ${a.label}`} onClick={() => setTab(i)} onKeyDown={(e) => onTabKey(e, i)}
            >
              {/* Task 8.5: a subject's head on two lines, its name, then its model and reset rule; it wraps instead of cutting off. */}
              <span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" /><TabLabel name={a.name} label={a.label} />
              {/* What the owner set differently for this agent (spec §12.11; Ruling DN): its powers and its sex. */}
              {(a.powers ?? []).length > 0 && <>{' '}<span className="tab__chip" title={`Powers: ${a.powers.map((x) => POWER_NAMES[x]).join(', ')}`}>Powers</span></>}
              {a.sex && a.sex !== 'none' && <>{' '}<span className="tab__chip">{a.sex === 'female' ? 'Woman' : 'Man'}</span></>}
            </button>
          ))}
        </div>
        {agent && (
          <AgentPanel
            key={agent.agentId} agent={agent} total={report.simSeconds} askMood={report.askMood} drops={report.drops}
            marks={ownerMarks(report.interventions ?? [], agent.agentId, nameOf)}
            crimes={report.crimes.filter((c) => c.offender === agent.agentId)} nameOf={nameOf}
            onInspect={(t, opener) => setInspecting({ agentId: agent.agentId, t, opener })}
            interview={report.interview?.agents.find((a) => a.agentId === agent.agentId) ?? null}
            interviewOngoing={report.interviewOngoing === true}
            interviewRecentTurns={report.interview?.recentTurns === true}
            blindHidden={blindHidden ? { onReveal: () => { void reveal(); }, revealing, problem: revealProblem } : null}
            smarter={report.smarter ?? null} goal={goal?.paragraph ?? null} toolUses={report.toolUses}
          />
        )}
      </section>

      {/* Each tool's uses per agent and for all of them (Task 8.0k), after the agents' own tabs. */}
      <ToolsUsedSection toolUses={report.toolUses} agents={report.agents} />

      {report.lives.length > 1 && (
        <section aria-labelledby="lives-title" className="report__section">
          <h3 id="lives-title" className="section-title">Lives</h3>
          <p className="chart-note">The island reset {report.lives.length === 2 ? 'once' : `${report.lives.length - 1} times`}, so this run had {report.lives.length} lives.</p>
          <LivesView
            lives={report.lives} agents={report.agents}
            goal={goal ? { report: goal, ended, busy: ticking || example, onTick: (l, r) => { void tick(l, r); } } : null}
          />
          {goal && !goal.auto && !ended && <p className="chart-note">You can tick the lives once the run has ended.</p>}
          {goal && !goal.auto && tickProblem && report.lives.length > 1 && <p className="note note--error" role="alert">{tickProblem}</p>}
        </section>
      )}

      {/* The owner's own part (Task 7.9): what you dropped and said, last of the evidence. */}
      <section aria-labelledby="yours-title" className="report__section">
        <h3 id="yours-title" className="section-title">You and the island</h3>
        <p className="chart-note interventions__note">What you dropped and said, and what the agents prayed, in the order it happened.</p>
        <InterventionsList list={report.interventions ?? []} agents={report.agents} />
      </section>

      {/* What to do next (Task 8.5: findings first, then the evidence, then the next steps): run it again, or compare it. */}
      <ExperimentsSection runId={runId} name={report.name} ended={ended} runs={runs} go={go} />

      <section aria-labelledby="export-title" className="report__section">
        <h3 id="export-title" className="section-title">Take it with you</h3>
        {/* One export for analysis, named for what it is (audit U-I9), the same as the run list's; the raw JSON beside it. */}
        <p className="chart-note export__note">{EXPORT_NOTE}</p>
        <div className="export">
          <button type="button" className="btn" disabled={exporting !== null} onClick={() => { void doExport('analysis', 'foot'); }}>
            <BusyLabel busy={exporting === 'analysis'} idle="Export this run for analysis" working="Exporting…" />
          </button>
          <button type="button" className="btn btn--quiet" disabled={exporting !== null} onClick={() => { void doExport('json', 'foot'); }}>
            <BusyLabel busy={exporting === 'json'} idle="Raw JSON" working="Exporting…" />
          </button>
          {/* Beside the exports, on their edge (audit P2-19: a quiet button sat 12 px in from the column). */}
          {!exported && <button type="button" className="btn" onClick={() => { void showFolder('foot'); }}>Show in folder</button>}
        </div>
        {exportResult('foot')}
      </section>

      {replay && <ReplayModal runId={runId} highlight={replay === 'whole' ? null : replay} end={report.simSeconds} onClose={() => setReplay(null)} />}
      {inspecting && inspected && (
        <DecisionDrawer
          runId={runId} agent={{ id: inspected.agentId, name: inspected.name, color: inspected.color }} t={inspecting.t}
          onClose={() => { const { opener } = inspecting; setInspecting(null); requestAnimationFrame(() => { if (opener.isConnected) opener.focus(); }); }}
        />
      )}
    </section>
  );
}
