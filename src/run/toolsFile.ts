import fs from 'node:fs';
import path from 'node:path';
import { decisionSchema, toolArgsSchema } from '../agents/decision';
import { toolDescription, toolManualLines } from '../agents/prompt';
import type { AgentId } from '../shared/config';
import type { ParamSpec, ToolDef } from '../sim/tools/registry';
import { writeFileAtomic } from './atomic';

/** The tools each agent's model was given (Line A1), beside the run's meta. */
export const TOOLS_FILE = 'tools.json';

/**
 * One tool as its model is given it: `manualLine`, its line of the TOOLS manual in the system prompt, word for word;
 * `description`, the description in that line. And as the app checks a call of it: `params`, its arguments as the app
 * defines them, and `argsSchema`, the JSON schema of those arguments (the answer schema carries them as JSON text and
 * names only the tool, Ruling LN; validateArgs checks them).
 */
export interface ToolDefinition {
  name: string; manualLine: string; description: string; params: Record<string, ParamSpec>; argsSchema: Record<string, unknown>;
}
/** One agent's tools and the JSON schema its every answer is held to (sent as the response format where the model takes one). */
export interface AgentTools { tools: ToolDefinition[]; answerSchema: Record<string, unknown> }
/**
 * tools.json: the tools as they were given, one version per change (Line A1). The first is the run's start; a resume whose
 * app gives other tools adds one, from its run time `t` and wall clock `at`, so a run's file only ever grows.
 */
export interface ToolsFile { versions: { t: number; at: string; agents: Record<string, AgentTools> }[] }

/** One agent's tools as its model is given them. */
export function agentTools(tools: ToolDef[], askMood: boolean): AgentTools {
  const lines = toolManualLines(tools);
  return {
    tools: tools.map((t, i) => ({
      name: t.name, manualLine: lines[i], description: toolDescription(t, tools), params: t.params, argsSchema: toolArgsSchema(t),
    })),
    answerSchema: decisionSchema(tools, askMood),
  };
}

function readToolsFile(dir: string): ToolsFile | null {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, TOOLS_FILE), 'utf8')) as ToolsFile;
    return Array.isArray(v?.versions) ? v : null;
  } catch {
    return null;
  }
}

/** Saves the agents' tools as a new version, unless they are the same as the last one saved. */
export function noteTools(dir: string, agents: Map<AgentId, AgentTools>, t: number, at: Date): void {
  const now = Object.fromEntries(agents);
  const file = readToolsFile(dir) ?? { versions: [] };
  const last = file.versions.at(-1);
  if (last && JSON.stringify(last.agents) === JSON.stringify(now)) return;
  writeFileAtomic(path.join(dir, TOOLS_FILE), JSON.stringify({ versions: [...file.versions, { t, at: at.toISOString(), agents: now }] }, null, 2));
}
