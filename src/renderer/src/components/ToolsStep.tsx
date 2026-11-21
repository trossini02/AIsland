import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RunConfig } from '../../../shared/config';
import type { ToolGroup, ToolInfo } from '../../../shared/toolCatalogue';
import { api } from '../api';
import { switchableTools } from '../screens/setupModel';
import { TOOL_COUNT, onCount, toolGroups, type ToolGroupView, type ToolRow } from '../toolsStep';
import { Icon } from './icons';
import { HelpTip } from './HelpTip';
import { HELP } from '../helpTip';

/**
 * What decides whether a tool exists in a setup: the world's settings (not its switches) and each agent's slot, sex and
 * powers. Names, models and prompts don't, so typing in them never asks again.
 */
const availabilityKey = (c: RunConfig): string =>
  JSON.stringify([{ ...c.world, toolsOff: [] }, c.agents.map((a) => [a.id, a.sex, a.powers])]);

/**
 * The Tools step (spec §12.3, Task 7.9): every tool by group, each with a switch that takes it away from every agent in
 * this run. Groups open one at a time; typing in "Find a tool" opens every group with a match. A switch answers at once
 * (it reads the setup) and goes to `onTools`, which also remembers it as the owner's own (Ruling HU). Whether a tool
 * exists in this setup comes from `tools.list`, asked again when something that decides it changes, and a tool that
 * doesn't is greyed with the reason. Locked tools say "Always on"; the superpowers are chosen per agent.
 */
export function ToolsStep({ config, onTools }: { config: RunConfig; onTools: (names: string[], on: boolean) => void }) {
  const titleId = useId();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<ReadonlySet<ToolGroup>>(new Set());
  const [list, setList] = useState<Map<string, ToolInfo> | null>(null);
  const asked = useRef(0);
  const latest = useRef(config);
  latest.current = config;
  const key = availabilityKey(config);

  // Ask again whenever what decides it changes; a reply to an older setup is dropped. Without a reply nothing is greyed.
  useEffect(() => {
    const n = ++asked.current;
    api.tools.list(latest.current).then(
      (infos) => { if (n === asked.current) setList(new Map(infos.map((i) => [i.name, i]))); },
      () => { /* availability stays unknown; Start still checks the setup */ },
    );
  }, [key]);

  const groups = useMemo(() => toolGroups(config.world.toolsOff, list, query), [config.world.toolsOff, list, query]);
  const searching = query.trim() !== '';
  const found = groups.reduce((n, g) => n + g.shown.length, 0);
  const toggle = (id: ToolGroup): void => setOpen((o) => { const next = new Set(o); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  return (
    <section className="setup-section tools" aria-labelledby={titleId}>
      <div className="title-row">
        <h3 className="setup-section__title" id={titleId}>Tools ({TOOL_COUNT})</h3>
        <HelpTip topic="Tools" text={HELP.tools} />
      </div>
      <p className="help">What the agents can do. A tool you switch off is gone for every agent in this run.</p>
      <div className="tools__find">
        <label className="label" htmlFor={searchId}>Find a tool</label>
        <input
          id={searchId} type="search" className="input tools__search" value={query} autoComplete="off" spellCheck={false}
          placeholder="A name, or what it does…" onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <ul className="tool-groups">
        {groups.map((g) => (searching && g.shown.length === 0 ? null : (
          <ToolGroupBlock
            key={g.id} group={g} open={searching || open.has(g.id)} searching={searching} onToggle={() => toggle(g.id)}
            onAll={(on) => onTools(switchableTools(g.id), on)} onTool={(name, on) => onTools([name], on)}
          />
        )))}
      </ul>
      {searching && found === 0 && <p className="help tools__none">No tool matches &ldquo;{query.trim()}&rdquo;.</p>}
    </section>
  );
}

function ToolGroupBlock({ group: g, open, searching, onToggle, onAll, onTool }: {
  group: ToolGroupView; open: boolean; searching: boolean; onToggle: () => void; onAll: (on: boolean) => void; onTool: (name: string, on: boolean) => void;
}) {
  const bodyId = useId();
  const switchable = g.rows.filter((r) => !r.locked && !r.perAgent);
  const allOn = switchable.every((r) => r.on), allOff = switchable.every((r) => !r.on);
  return (
    <li className={`tool-group${open ? ' is-open' : ''}`}>
      <div className="tool-group__head">
        <button type="button" className="tool-group__toggle" aria-expanded={open} aria-controls={bodyId} disabled={searching} onClick={onToggle}>
          <svg className="tool-group__chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            <path d="M4.5 2.75L7.75 6 4.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="tool-group__label">{g.label}</span>{' '}
          <span className="tool-group__count">{g.perAgent ? 'Chosen per agent' : onCount(g)}</span>
        </button>
        {!g.perAgent && (
          <span className="tool-group__bulk">
            <button type="button" className="btn btn--small btn--quiet" disabled={allOn} aria-label={`All on: ${g.label}`} onClick={() => onAll(true)}>All on</button>
            <button type="button" className="btn btn--small btn--quiet" disabled={allOff} aria-label={`All off: ${g.label}`} onClick={() => onAll(false)}>All off</button>
          </span>
        )}
      </div>
      <div id={bodyId} className="tool-group__body" hidden={!open}>
        {g.perAgent && <p className="help tool-group__note">Chosen for each agent on the Agents step.</p>}
        <ul className="tool-rows">
          {(searching ? g.shown : g.rows).map((r) => <ToolRowView key={r.name} row={r} onTool={onTool} />)}
        </ul>
      </div>
    </li>
  );
}

/** One tool: its name in monospace, what it does, why it isn't here (greyed), and its switch, a lock, or nothing. */
function ToolRowView({ row: r, onTool }: { row: ToolRow; onTool: (name: string, on: boolean) => void }) {
  const nameId = useId();
  const summaryId = useId();
  const needsId = useId();
  const text = (
    <span className="tool-row__text">
      <code className="tool-row__name" id={nameId}>{r.name}</code>{' '}
      <span className="tool-row__summary" id={summaryId}>{r.summary}</span>
      {r.needs && <>{' '}<span className="tool-row__needs" id={needsId}>{r.needs}</span></>}
    </span>
  );
  const cls = `tool-row${r.available ? '' : ' tool-row--unavailable'}`;
  if (r.locked || r.perAgent) {
    return (
      <li className={cls} data-testid="tool-row">
        {text}
        {r.locked && <span className="tool-row__locked"><Icon name="lock" size={16} />Always on</span>}
      </li>
    );
  }
  return (
    <li className={cls} data-testid="tool-row">
      <label className="tool-row__hit">
        {text}
        <input
          type="checkbox" role="switch" className="switch" checked={r.on} aria-labelledby={nameId}
          aria-describedby={r.needs ? `${summaryId} ${needsId}` : summaryId}
          onChange={(e) => onTool(r.name, e.target.checked)}
        />
      </label>
    </li>
  );
}
