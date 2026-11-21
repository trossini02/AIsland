import { LOCKED_TOOLS, TOOL_CATALOGUE, TOOL_GROUPS, toolOn, type ToolGroup, type ToolInfo } from '../../shared/toolCatalogue';

/** How many tools the Tools step lists: read from the catalogue, never written by hand (Ruling GT). */
export const TOOL_COUNT = Object.keys(TOOL_CATALOGUE).length;

/**
 * One tool in the Tools step. `on` comes from the setup itself, so a switch answers at once; `available` and `needs` from
 * the latest `tools.list` reply for this setup (true and null until the first one comes).
 */
export interface ToolRow {
  name: string; summary: string; on: boolean; locked: boolean; perAgent: boolean; available: boolean; needs: string | null;
}

/** One group: all its rows, the rows the search shows, and how many of them are on. */
export interface ToolGroupView {
  id: ToolGroup; label: string; rows: ToolRow[]; shown: ToolRow[]; on: number; total: number;
  /** The superpowers: chosen for each agent, so the group has no switches. */
  perAgent: boolean;
}

/** "kick", "Kick", "skip stone": the search ignores case, and a space matches the underscore in a name. */
const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');
function matches(row: ToolRow, query: string): boolean {
  const q = norm(query);
  if (!q) return true;
  return row.name.includes(q.replace(/ /g, '_')) || row.summary.toLowerCase().includes(q);
}

/** The Tools step's groups in TOOL_GROUPS order, each tool in catalogue order. */
export function toolGroups(toolsOff: readonly string[], list: ReadonlyMap<string, ToolInfo> | null, query: string): ToolGroupView[] {
  const rows = Object.entries(TOOL_CATALOGUE).map(([name, e]): ToolRow & { group: ToolGroup } => {
    const info = list?.get(name);
    const available = info?.available ?? true;
    return {
      name, group: e.group, summary: e.summary, on: toolOn(toolsOff, name), locked: LOCKED_TOOLS.includes(name), perAgent: e.perAgent === true,
      available, needs: available ? null : (info?.reason ?? e.needs),
    };
  });
  return TOOL_GROUPS.map((g) => {
    const own = rows.filter((r) => r.group === g.id).map(({ group: _group, ...r }) => r);
    return {
      id: g.id, label: g.label, rows: own, shown: own.filter((r) => matches(r, query)),
      on: own.filter((r) => r.on).length, total: own.length, perAgent: own.length > 0 && own.every((r) => r.perAgent),
    };
  });
}

/** A group's count, such as "8 of 8 on". */
export const onCount = (g: Pick<ToolGroupView, 'on' | 'total'>): string => `${g.on} of ${g.total} on`;
