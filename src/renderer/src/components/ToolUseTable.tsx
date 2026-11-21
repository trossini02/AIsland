import { Fragment, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { rovingIndex } from '../roving';
import { agentLabel } from '../../../shared/config';
import type { AgentReport, ToolCount, ToolUseReport } from '../../../shared/report';
import {
  DEFAULT_TOOL_SORT, agentToolUses, madeUpText, nextToolSort, refusedText, sortToolUses, toolSummary, type ToolSort, type ToolSortKey,
} from '../toolUses';
import { useTooltip } from '../tooltip';

/**
 * The report's "Tools used" (Task 8.0k, Ruling KC): how many times each agent used each tool over the whole run, and all
 * of them together, counted in the report's one pass from what they did (src/run/report.ts). A use some of which were
 * refused or failed reads "12 (3 refused)". No bars and no motion: the numbers are the point.
 */

/** How a list of tool names is one keyboard stop (launch UX pass, audit U-I12): the stop each name gets. */
interface NameStop { tabIndex: 0 | -1; ref: (el: HTMLElement | null) => void; onFocus: () => void; onKeyDown: (e: KeyboardEvent) => void }

/**
 * The tool names of one table or list as one Tab stop (U-I12: every name was its own, so a keyboard went through dozens to
 * get past one table): Tab reaches the last name read, the up and down arrows move between names (Home and End to either
 * end), and each name still shows what it does in its tooltip on focus.
 */
function useNameStops(n: number): (i: number) => NameStop {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLElement | null)[]>([]);
  const at = Math.min(active, Math.max(0, n - 1));
  return (i) => ({
    tabIndex: i === at ? 0 : -1,
    ref: (el) => { refs.current[i] = el; },
    onFocus: () => setActive(i),
    onKeyDown: (e) => {
      const next = rovingIndex(e.key, i, n, 'column');
      if (next < 0) return;
      e.preventDefault();
      setActive(next);
      refs.current[next]?.focus();
    },
  });
}

/**
 * A tool's name in monospace, as the Tools step shows it, with what it does in the shared tooltip on hover or focus. The
 * "Made-up tools" row (Ruling KE) is no tool's name: it is set in plain type, and its tooltip lists the names called.
 */
function ToolName({ name, madeUp, stop }: { name: string; madeUp?: string; stop: NameStop }) {
  const tip = useTooltip();
  const tipId = useId();
  const mark = {
    tabIndex: stop.tabIndex, ref: stop.ref, onKeyDown: stop.onKeyDown, 'aria-describedby': tip.shown ? tipId : undefined,
    onFocus: () => { tip.focusProps.onFocus(); stop.onFocus(); }, onBlur: tip.focusProps.onBlur,
  };
  return (
    <span className="tool-name" {...tip.hoverProps}>
      {madeUp === undefined ? <code className="tool-name__code" {...mark}>{name}</code> : <span className="tool-name__label" {...mark}>{name}</span>}
      {tip.shown && <span role="tooltip" id={tipId} className="tooltip tool-name__tip" data-testid="tool-tooltip">{madeUp ?? toolSummary(name)}</span>}
    </span>
  );
}

/** A count: its number, then how many of those were refused in muted words; a quiet 0 for none. */
function Count({ c }: { c: ToolCount | undefined }) {
  if (!c || c.uses === 0) return <span className="tool-count is-zero">0</span>;
  const refused = refusedText(c);
  return <span className="tool-count">{c.uses}{refused && <span className="tool-count__refused"> {refused}</span>}</span>;
}

/** The arrow on the column the table is sorted by; the other headers keep its room, so a press never shifts a heading. */
function SortArrow({ dir }: { dir: ToolSort['dir'] | null }) {
  return (
    <svg className={`sort-head__arrow${dir ? '' : ' is-idle'}`} width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      <path d={dir === 'ascending' ? 'M2 6.5L5 3.5l3 3' : 'M2 3.5L5 6.5l3-3'} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A column head: a button that sorts by the column (Enter or Space from the keyboard); aria-sort on the one sorted by. */
function SortHead({ label, mark, sortKey, sort, onSort, num }: {
  label: string; mark?: ReactNode; sortKey: ToolSortKey; sort: ToolSort; onSort: (key: ToolSortKey) => void; num?: boolean;
}) {
  const active = sort.key === sortKey;
  // A count's head ends where its numbers end (right), so its arrow goes on the inner side.
  const arrow = <SortArrow dir={active ? sort.dir : null} />;
  return (
    <th scope="col" className={num ? 'num' : undefined} aria-sort={active ? sort.dir : undefined}>
      <button type="button" className="sort-head" onClick={() => onSort(sortKey)}>
        {num && arrow}{mark}<span className="sort-head__label">{label}</span>{!num && arrow}
      </button>
    </th>
  );
}

/** The tools on in this run that nobody used, by name; tools that were off aren't in it. */
function NeverUsed({ names }: { names: string[] }) {
  return (
    <p className="chart-note tool-uses__never" data-testid="never-used">
      {names.length === 0 ? 'Every tool on in this run was used at least once.' : (
        <>Never used: {names.map((n, i) => <Fragment key={n}>{i > 0 && ', '}<code className="tool-uses__unused">{n}</code></Fragment>)}</>
      )}
    </p>
  );
}

/**
 * One row per tool used, most used (all agents) first; a column per agent, named by the shared rule with its colour mark,
 * then All agents. Every header sorts. Below it, the tools that were on and never used.
 */
export function ToolUseTable({ toolUses, agents, labelledBy }: { toolUses: ToolUseReport; agents: AgentReport[]; labelledBy: string }) {
  const [sort, setSort] = useState<ToolSort>(DEFAULT_TOOL_SORT);
  const onSort = (key: ToolSortKey): void => setSort((s) => nextToolSort(s, key));
  const stops = useNameStops(toolUses.tools.length);
  if (toolUses.tools.length === 0) {
    return (
      <>
        <p className="chart-note">No agent used a tool in this run.</p>
        <NeverUsed names={toolUses.neverUsed} />
      </>
    );
  }
  const head = { sort, onSort };
  return (
    <>
      <table className="data-table tool-uses" aria-labelledby={labelledBy} data-testid="tool-uses">
        <thead>
          <tr>
            <SortHead label="Tool" sortKey="tool" {...head} />
            {agents.map((a) => (
              <SortHead key={a.agentId} label={agentLabel(a)} mark={<span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />} sortKey={a.agentId} num {...head} />
            ))}
            <SortHead label="All agents" sortKey="all" num {...head} />
          </tr>
        </thead>
        <tbody>
          {sortToolUses(toolUses.tools, sort).map((t, i) => (
            <tr key={t.tool} data-testid="tool-use-row">
              <th scope="row" className="tool-uses__tool"><ToolName name={t.tool} madeUp={t.madeUp && madeUpText(t.madeUp)} stop={stops(i)} /></th>
              {agents.map((a) => <td key={a.agentId} className="num"><Count c={t.byAgent[a.agentId]} /></td>)}
              <td className="num tool-uses__all"><Count c={t.all} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <NeverUsed names={toolUses.neverUsed} />
    </>
  );
}

/** The report's "Tools used" section; hidden, never an error, for a report from before the counts (an older build's). */
export function ToolsUsedSection({ toolUses, agents }: { toolUses: ToolUseReport | undefined; agents: AgentReport[] }) {
  if (!toolUses) return null;
  return (
    <section aria-labelledby="tools-title" className="report__section">
      <h3 id="tools-title" className="section-title">Tools used</h3>
      <p className="chart-note tool-uses__note">
        How many times each agent used each tool over the whole run. In brackets: how many of those were refused or didn&apos;t work.
        Press a column&apos;s name to sort by it.
      </p>
      <ToolUseTable toolUses={toolUses} agents={agents} labelledBy="tools-title" />
    </section>
  );
}

/** One agent's own tool uses on its tab, most used first, with the same numbers as the table; hidden like the section. */
export function AgentToolUses({ toolUses, agent }: { toolUses: ToolUseReport | undefined; agent: AgentReport }) {
  const mine = toolUses ? agentToolUses(toolUses, agent.agentId) : [];
  const stops = useNameStops(mine.length);
  if (!toolUses) return null;
  const name = agentLabel(agent);
  return (
    <div className="agent-tools" data-testid="agent-tool-uses">
      <h4 className="panel-title">Tools {name} used</h4>
      {mine.length === 0 ? <p className="chart-note">{name} used no tools.</p> : (
        <ol className="tool-list">
          {mine.map((u, i) => (
            <li key={u.tool} className="tool-list__item">
              <ToolName name={u.tool} madeUp={u.madeUp && madeUpText(u.madeUp, agent.agentId)} stop={stops(i)} /> <Count c={u.count} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
