import type { AgentId, RunConfig } from '../../shared/config';
import { NO_TRACK_SINCE } from '../../shared/versions';
import { LOCKED_TOOLS, TOOL_CATALOGUE, TOOL_GROUPS, toolOn, type ToolInfo } from '../../shared/toolCatalogue';
import { ART_TOOLS } from './art';
import { BODY_TOOLS } from './body';
import { BOARD_TOOLS } from './board';
import { CARE_TOOLS } from './care';
import { COMBAT_TOOLS } from './combat';
import { COMMUNITY_TOOLS } from './community';
import { DAY_PLAN_TOOLS } from './dayPlan';
import { GATHER_TOOLS } from './craft';
import { FIRE_TOOLS } from './fire';
import { GESTURE_TOOLS } from './gestures';
import { HAND_TOOLS } from './hands';
import { HOME_TOOLS } from './home';
import { KITCHEN_TOOLS } from './kitchen';
import { LIBRARY_TOOLS } from './library';
import { LOOK_TOOLS } from './look';
import { LOVE_TOOLS } from './love';
import { MIND_TOOLS } from './mind';
import { MONEY_TOOLS } from './money';
import { MOVE_TOOLS } from './move';
import { NATURE_TOOLS } from './nature';
import type { ToolDef } from './registry';
import { PEOPLE_TOOLS } from './people';
import { PLAN_TOOLS } from './plans';
import { PLAY_TOOLS } from './play';
import { PLACE_TOOLS } from './places';
import { POLICE_TOOLS } from './police';
import { POWER_TOOLS } from './powers';
import { PRAY_TOOLS } from './pray';
import { RADIO_TOOLS } from './radio';
import { SIGN_TOOLS } from './signs';
import { SOCIAL_TOOLS } from './social';
import { SURVIVAL_TOOLS } from './survival';
import { VANDAL_TOOLS } from './vandal';

/** Every tool. Later stages append their own arrays here. */
export const ALL_TOOLS: ToolDef[] = [...LOOK_TOOLS, ...MOVE_TOOLS, ...HAND_TOOLS, ...MIND_TOOLS, ...SIGN_TOOLS, ...SOCIAL_TOOLS, ...RADIO_TOOLS, ...GESTURE_TOOLS, ...BOARD_TOOLS, ...PLAN_TOOLS, ...DAY_PLAN_TOOLS, ...PEOPLE_TOOLS, ...SURVIVAL_TOOLS, ...COMBAT_TOOLS, ...HOME_TOOLS, ...LIBRARY_TOOLS, ...VANDAL_TOOLS, ...FIRE_TOOLS, ...POLICE_TOOLS, ...PLACE_TOOLS, ...MONEY_TOOLS, ...GATHER_TOOLS, ...BODY_TOOLS, ...PLAY_TOOLS, ...CARE_TOOLS, ...NATURE_TOOLS, ...KITCHEN_TOOLS, ...ART_TOOLS, ...COMMUNITY_TOOLS, ...PRAY_TOOLS, ...POWER_TOOLS, ...LOVE_TOOLS];

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The tools this run offers, sorted by name: those its settings allow, less the ones the owner switched off (spec
 * §12.3; a locked tool is never switched off). Without `agentId`, the tools every agent shares (none with `forAgent`),
 * the same list in the same order for every model. With it, those plus the agent's own (Task 7.6: its superpowers; Task
 * 7.7: the relationship tools of a man or a woman in a run where they can date). On an island of world version 3 or later,
 * a tool with a `trackless` line has it for its description (Task TR: no running track to name).
 */
export function toolsFor(run: RunConfig, agentId?: AgentId): ToolDef[] {
  const agent = agentId === undefined ? undefined : run.agents.find((a) => a.id === agentId);
  const mine = (t: ToolDef): boolean => !t.forAgent || (agent !== undefined && t.forAgent(run, agent));
  const noTrack = (run.world.worldgenVersion ?? 1) >= NO_TRACK_SINCE;
  return ALL_TOOLS.filter((t) => t.available(run) && toolOn(run.world.toolsOff, t.name) && mine(t))
    .map((t) => (noTrack && t.trackless !== undefined ? { ...t, description: t.trackless } : t))
    .sort((a, b) => byName(a.name, b.name));
}

/** The Tools step's rows (`tools.list`): every tool, by group order and then name, with whether this setup has it and why not. */
export function toolInfos(run: RunConfig): ToolInfo[] {
  const order = new Map(TOOL_GROUPS.map((g, i) => [g.id, i]));
  return ALL_TOOLS.map((def): ToolInfo => {
    const entry = TOOL_CATALOGUE[def.name];
    const available = def.available(run);
    const locked = LOCKED_TOOLS.includes(def.name);
    return {
      name: def.name, group: entry.group, summary: entry.summary,
      available, reason: available ? null : entry.needs, on: toolOn(run.world.toolsOff, def.name), locked, perAgent: entry.perAgent ?? false,
    };
  }).sort((a, b) => order.get(a.group)! - order.get(b.group)! || byName(a.name, b.name));
}
