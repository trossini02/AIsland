import {
  OPENROUTER_PRICES_UNREAD, RESETS_PROBLEM, RUN_LENGTH_PROBLEM, SAME_NAME, UNKNOWN_PRICE, agentLabel, sharedNames, withCurrentVersions, type AgentId, type RunConfig,
} from '../../../shared/config';
import { goalProblems } from '../../../shared/goals';
import { stripControlChars } from '../../../shared/text';
import { ollamaDown } from '../keyNote';
import { LIMIT_UNREADABLE, PROVIDER_NAMES } from './setupModel';

/**
 * Where a Start reason sends the owner (audit P1-1b): the `data-field` of the control to focus, and whether it sits in the
 * folded "Rules and extras", which opens first. Agents' fields are named `agent-name:agent-2`, `agent-model:agent-2`.
 */
export interface ProblemTarget { field: string; fold: boolean }

const at = (field: string, fold = false): ProblemTarget => ({ field, fold });
const hasControl = (s: string): boolean => stripControlChars(s) !== s;

/** How validateRunConfig names an agent with no model: its name, or "the blue agent" while the name box is empty. */
const modelName = (a: RunConfig['agents'][number]): string => a.name.trim() || `the ${a.color} agent`;

/** The run settings' own problems, by their exact words (validateRunConfig and New run's own). */
const RUN_FIELDS: Record<string, ProblemTarget> = {
  'Give the run a name.': at('run-name'),
  'Keep the run name to 60 characters or fewer.': at('run-name'),
  'Add at least one agent.': at('add-agent'),
  'At most 10 agents.': at('add-agent'),
  'The Classic island has no police. Choose "Laws only".': at('law-enforcement', true),
  'A police run needs at least two agents.': at('law-enforcement', true),
  'Choose which agent is the police officer.': at('law-officer', true),
  'Make at least one thing illegal, or choose "Laws only".': at('law-illegal', true),
  'The Classic island has no market, onsen or port.': at('money', true),
  'The market needs money. Switch Money on, or the market off.': at('money', true),
  'Pace must be between 5 and 600 seconds.': at('pace'),
  'Resets must be at least 15 minutes apart.': at('reset-hours'),
  [RESETS_PROBLEM]: at('reset-hours'),
  'The spending limit must be a number of dollars.': at('limit'),
  'The spending limit can’t be negative.': at('limit'),
  [LIMIT_UNREADABLE]: at('limit'),
  [OPENROUTER_PRICES_UNREAD]: at('limit'),
  'Thinking must be Off, Low or Medium.': at('thinking'),
  'A day must last 30, 60, 180 or 1440 minutes.': at('day-length'),
  [RUN_LENGTH_PROBLEM]: at('run-length'),
  '"Ask for mood" must be on or off.': at('ask-mood'),
  'Tick at least one part of Smarter agents, or switch it off.': at('smarter', true),
};

/** The field a Start reason is about, or null for one it doesn't know (it is then shown as plain words). */
export function problemTarget(problem: string, c: RunConfig): ProblemTarget | null {
  if (Object.hasOwn(RUN_FIELDS, problem)) return RUN_FIELDS[problem];
  const agents = c.agents;
  if (problem === "Names can't contain line breaks.") {
    if (hasControl(c.name)) return at('run-name');
    const a = agents.find((x) => hasControl(x.name));
    return a ? at(`agent-name:${a.id}`) : null;
  }
  if (problem === 'Give every agent a name.') {
    const a = agents.find((x) => x.name.trim() === '');
    return a ? at(`agent-name:${a.id}`) : null;
  }
  if (problem === SAME_NAME) {
    const [first] = sharedNames(agents);
    return first ? at(`agent-name:${first}`) : null;
  }
  if (problem.startsWith('Ask at most') || problem.startsWith('Keep each of your questions')) return at('memory-check');
  if (goalProblems(withCurrentVersions(c)).includes(problem)) return at('goal');     // checked as setupProblems checks it
  const group = /^\d+ agents need an (.+) key\. Add it in Settings\.$/.exec(problem);
  if (group) {
    const a = agents.find((x) => PROVIDER_NAMES[x.provider] === group[1]);
    return a ? at(`agent-provider:${a.id}`) : null;
  }
  for (const a of agents) {
    if (problem === `Choose a model for ${modelName(a)}.`) return at(`agent-model:${a.id}`);
    if (problem === `${agentLabel(a)}'s looks aren't valid. Open Looks and press Reset.`) return at(`agent-looks:${a.id}`);
    if (problem.startsWith(`${agentLabel(a)} needs an `)) return at(`agent-provider:${a.id}`);
    if (problem.startsWith(`${agentLabel(a)}'s models didn't load`)) return at(`agent-model:${a.id}`);
    if (a.model.trim() !== '' && problem === UNKNOWN_PRICE(a.model)) return at(`agent-model:${a.id}`);
  }
  return null;
}

/**
 * A Start reason for each agent whose model list failed to load (audit P1-3): short for Ollama not running (its field says
 * the rest), and a pointer to Check again otherwise. `errors`: each agent's latest list error, null once one loaded.
 */
export function listProblems(c: RunConfig, errors: Partial<Record<AgentId, string | null>>): string[] {
  return c.agents.flatMap((a) => {
    const error = errors[a.id];
    if (!error) return [];
    return [ollamaDown(error)
      ? `${agentLabel(a)}'s models didn't load: Ollama isn't running.`
      : `${agentLabel(a)}'s models didn't load. Press Check again under its Model.`];
  });
}

/**
 * What the folded "Rules and extras" hold now (audit P1-1a), on its summary line: the law, the switches that are on, Smarter
 * agents and the tools switched off (`toolsOff`), so nothing set there is hidden by the fold.
 */
export function extrasSummary(c: RunConfig, toolsOff: number): string {
  const w = c.world;
  const officer = c.agents.find((a) => a.id === w.law.officer);
  const parts = [
    w.startingPoint === 'custom' ? 'Your island settings' : null,
    w.law.enforcement === 'police' ? (officer ? `Police: ${agentLabel(officer)}` : 'Police, no officer yet') : 'Laws only',
    w.relationships ? 'Relationships' : null,
    w.prayers ? 'Agents can talk to you' : null,
    w.noticeLooks ? 'Agents notice looks' : null,
    w.smarter?.on ? 'Smarter agents on' : 'Smarter agents off',
    toolsOff === 0 ? 'All tools on' : `${toolsOff} ${toolsOff === 1 ? 'tool' : 'tools'} off`,
  ];
  return parts.filter((p): p is string => p !== null).join(' · ');
}

/** Setup reasons without "Choose a model for Red." while Red's list failed to load: its own reason says why (audit P1-3). */
export function withoutModelAsks(problems: string[], c: RunConfig, errors: Partial<Record<AgentId, string | null>>): string[] {
  const asks = new Set(c.agents.filter((a) => errors[a.id]).map((a) => `Choose a model for ${modelName(a)}.`));
  return problems.filter((p) => !asks.has(p));
}
