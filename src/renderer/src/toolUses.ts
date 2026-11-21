import type { AgentId } from '../../shared/config';
import type { MadeUpName, ToolCount, ToolUse, ToolUseReport } from '../../shared/report';
import { catalogueEntry } from '../../shared/toolCatalogue';

/**
 * The report's "Tools used" (Task 8.0k, Ruling KC): how its table sorts, and its counts in words. Pure, so the tests read
 * it without a page.
 */

/** What the table is sorted by: the tool's name, one agent's uses, or all agents' together. */
export type ToolSortKey = 'tool' | 'all' | AgentId;
export interface ToolSort { key: ToolSortKey; dir: 'ascending' | 'descending' }

/** As the report sends it: the most used (all agents) first. */
export const DEFAULT_TOOL_SORT: ToolSort = { key: 'all', dir: 'descending' };

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const usesOf = (t: ToolUse, key: ToolSortKey): number => (key === 'all' ? t.all.uses : t.byAgent[key as AgentId]?.uses ?? 0);

/** 1 for the "Made-up tools" row (Ruling KE), 0 for a tool: it is no tool, so it stays last whatever the order. */
const lastOf = (t: { madeUp?: MadeUpName[] }): number => (t.madeUp ? 1 : 0);

/**
 * A copy of the rows in this order, the "Made-up tools" row always last; equal counts keep name order (A to Z) whichever
 * way the counts run.
 */
export function sortToolUses(tools: readonly ToolUse[], sort: ToolSort): ToolUse[] {
  const sign = sort.dir === 'ascending' ? 1 : -1;
  if (sort.key === 'tool') return [...tools].sort((a, b) => lastOf(a) - lastOf(b) || sign * byName(a.tool, b.tool));
  return [...tools].sort((a, b) => lastOf(a) - lastOf(b) || sign * (usesOf(a, sort.key) - usesOf(b, sort.key)) || byName(a.tool, b.tool));
}

/** A header pressed: the same column turns its order round; a new one starts at names A to Z, or counts most first. */
export function nextToolSort(cur: ToolSort, key: ToolSortKey): ToolSort {
  if (cur.key === key) return { key, dir: cur.dir === 'ascending' ? 'descending' : 'ascending' };
  return { key, dir: key === 'tool' ? 'ascending' : 'descending' };
}

/** What follows a count when some of its uses were refused or failed, "(3 refused)", so it reads "12 (3 refused)"; else null. */
export function refusedText(c: ToolCount | undefined): string | null {
  return c && c.refused > 0 ? `(${c.refused} refused)` : null;
}

/**
 * One agent's own uses, for its tab: only the tools it used, most used first, ties by name, then its made-up calls (with
 * the row's names); the same numbers as the table.
 */
export function agentToolUses(report: ToolUseReport, agentId: AgentId): { tool: string; count: ToolCount; madeUp?: MadeUpName[] }[] {
  return report.tools.flatMap((t) => {
    const count = t.byAgent[agentId];
    return count && count.uses > 0 ? [{ tool: t.tool, count, ...(t.madeUp ? { madeUp: t.madeUp } : {}) }] : [];
  }).sort((a, b) => lastOf(a) - lastOf(b) || b.count.uses - a.count.uses || byName(a.tool, b.tool));
}

/** How many made-up names the tooltip lists, and how long one may be: they are the models' own text, of any length. */
const NAMES_SHOWN = 8;
const NAME_CHARS = 40;
const cut = (name: string): string => (name.length > NAME_CHARS ? `${name.slice(0, NAME_CHARS - 1)}…` : name);

/**
 * The "Made-up tools" row's tooltip (Ruling KE): each name with how many times it was called, most first, ties by name,
 * the first NAMES_SHOWN of them (each cut to NAME_CHARS) and how many more; with `agentId`, only that agent's own names.
 */
export function madeUpText(names: readonly MadeUpName[], agentId?: AgentId): string {
  const counted = names.map((m) => ({ name: m.name, n: agentId ? m.byAgent[agentId] ?? 0 : m.all }))
    .filter((m) => m.n > 0).sort((a, b) => b.n - a.n || byName(a.name, b.name));
  const shown = counted.slice(0, NAMES_SHOWN).map((m) => `${cut(m.name)} (${m.n})`);
  const more = counted.length - shown.length;
  return `Names that aren't tools, so each call was refused: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}.`;
}

/** What a tool does, in the catalogue's plain words; a name it has no entry for (an old log, a made-up tool) says so. */
export function toolSummary(name: string): string {
  return catalogueEntry(name)?.summary ?? "Not in the app's list of tools.";
}
