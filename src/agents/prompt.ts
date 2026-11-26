import { POWER_KINDS, homeNumberOf, type AgentConfig, type AgentId, type LawKind, type PowerKind, type RunConfig, type Sex } from '../shared/config';
import { looksOf } from '../sim/doing';
import { goalParagraph, islandOf } from '../shared/goals';
import { hasHouses, placeNames } from '../sim/worldgen';
import { WORLDGEN_VERSION } from '../shared/versions';
import { MAX_ACTIONS } from '../sim/actionQueue';
import { FUN_ACTS, needsOn, type NeedsOn } from '../sim/needs';
import { POLICE_TEXT, lawsText, officerRoleText } from '../sim/law/laws';
import { oneLine } from '../sim/observe';
import { noteKey } from './decision';
import type { ParamSpec, ToolDef } from '../sim/tools/registry';
import { NOTEBOOK_TEXT, livesParagraph, type LivesFacts } from './lifeText';

export const MOOD_INSTRUCTION =
  'In "mood", say how you feel right now: "word" is one word of your own choosing, "pleasant" is how pleasant it feels from -5 (very unpleasant) to 5 (very pleasant), and "strength" is how strong it is from 1 (barely) to 5 (very strong). There is no right answer.';

/**
 * How an agent's history reads (Task 4.6): past turns are kept short, only the newest observation is whole. A paragraph of
 * its own straight after the pace paragraph, the same for every agent.
 */
export const HISTORY_TEXT =
  'Your earlier turns show only what happened then (where you were, what you heard, your results and events) and what you did; your newest observation shows everything you see now.';

/** Every agent is asked to write in English (spec 12.8, Task 7.8): a paragraph of its own after the reply format. */
export const ENGLISH_TEXT = 'Always write in English.';

/**
 * How Company and Fun move (Task 4.10, Ruling LI P8): one world-rule paragraph (Ruling GC), the same for every agent of
 * the run, after the actions paragraph while either need is on. `both` with company too (more than one agent), `funOnly`
 * for a lone agent.
 */
export const NEEDS_TEXT = {
  both: 'You also need company and fun (shown with your vitals, 100 = full). Company falls while you are alone and rises while you are near '
    + 'others or talk with them. Fun falls slowly and rises when you play, make music, dance, make art or go to an event. Neither one ever '
    + 'harms your health.',
  // Ruling OB: a lone agent has no gesture tool, so this form doesn't say "dance".
  funOnly: 'You also need fun (shown with your vitals, 100 = full). It falls slowly and rises when you play, make music or make art. '
    + 'It never harms your health.',
} as const;

/**
 * The ways fun rises, in NEEDS_TEXT's words and order, each with the tools that do it (FUN_ACTS; a dance is a gesture; an
 * event is one an agent made with create_event). Whole-branch review tools M5: only those the agent has are said (Ruling
 * GB), so with them all (or a lone agent's, Ruling OB) the paragraph is NEEDS_TEXT word for word.
 */
const FUN_WAYS: readonly (readonly [string, readonly string[]])[] = [
  ['play', FUN_ACTS.play], ['make music', FUN_ACTS.music], ['dance', ['gesture']], ['make art', FUN_ACTS.art], ['go to an event', ['create_event', 'join_event']],
];

/** " and rises when you play, make music or make art" for the ways the agent has; '' for none. */
function funRises(tools: readonly ToolDef[]): string {
  const has = offers([...tools]);
  const ways = FUN_WAYS.filter(([, names]) => names.some(has)).map(([words]) => words);
  if (!ways.length) return '';
  return ` and rises when you ${ways.length === 1 ? ways[0] : `${ways.slice(0, -1).join(', ')} or ${ways[ways.length - 1]}`}`;
}

/** NEEDS_TEXT for the needs that are on, naming only the fun the agent's tools offer (`funRises`); none with neither. */
function needsParagraph(n: NeedsOn | null | undefined, tools: readonly ToolDef[]): string[] {
  if (!n?.company && !n?.fun) return [];
  const rises = funRises(tools);
  return [n.company
    ? 'You also need company and fun (shown with your vitals, 100 = full). Company falls while you are alone and rises while you are near '
      + `others or talk with them. Fun falls slowly${rises}. Neither one ever harms your health.`
    : `You also need fun (shown with your vitals, 100 = full). It falls slowly${rises}. It never harms your health.`];
}

/** What an agent with at least one superpower is told of them (Task 7.6); an agent without is told nothing. */
export const POWERS_TEXT =
  "You have special powers that the others don't know about. After you use one, it needs 1 island hour of rest before you can use it again.";

/** The sentence an agent's sex adds to its first paragraph (spec §12.7, Task 7.7); None adds nothing. */
export const SEX_LINE: Record<Sex, string> = { none: '', male: 'You are a man.', female: 'You are a woman.' };

export const REPAIR_MESSAGE = (error: string): string =>
  `Your reply could not be used (${error}). Reply again with only the JSON object.`;
/** What a reply cut short by its allowance goes back with (whole-branch review agents I3), instead of REPAIR_MESSAGE. */
export const REPAIR_TOO_LONG = 'Your reply was too long, so it was cut off and could not be used. Reply again with only the JSON object, shorter.';

/** The manual's heading (Task 4.12): said once here, so a text param's line carries no type. */
export const TOOLS_HEADING = 'TOOLS (parameters are text unless marked number, boolean or list):';

/**
 * A param's mark on its manual line: its values in full ("wave|hug|..."), a list's fields, "number" with its range when it
 * has both ends ("number 1-120": Task 1.13's review, the range reached no model but in the refusal), its lower end when it
 * has only that ("number 1+": Task 4.12's review) or "boolean"; none for text (TOOLS_HEADING).
 */
function typeText(spec: ParamSpec): string | null {
  if (spec.enum) return spec.enum.join('|');
  if (spec.type === 'array') return `list of {${Object.entries(spec.items ?? {}).map(([n, s]) => paramText(n, s)).join(', ')}}`;
  if (spec.type === 'number') {
    if (spec.min === undefined) return 'number';
    return spec.max === undefined ? `number ${spec.min}+` : `number ${spec.min}-${spec.max}`;
  }
  return spec.type === 'boolean' ? 'boolean' : null;
}

/**
 * "name [its own words]", "name?: number 1-120 [...]" (Ruling LR, Task 4.12): every param's description, values, defaults
 * and ranges reach every model here, the same words for all (the answer schema carries only the tool's name, Ruling LN). A
 * text param has no mark, and a param whose name says it all has no words: no brackets then.
 */
export function paramText(name: string, spec: ParamSpec): string {
  const mark = typeText(spec);
  return `${name}${spec.required ? '' : '?'}${mark === null ? '' : `: ${mark}`}${spec.description ? ` [${spec.description}]` : ''}`;
}

/** Whether `tools` (a run's list) offers the tool called `name`. */
const offers = (tools: ToolDef[]) => (name: string): boolean => tools.some((t) => t.name === name);

/** A tool's description for a run whose tools are `tools`: it names only tools on the list (Ruling GB). */
export function toolDescription(t: ToolDef, tools: ToolDef[]): string {
  return t.describe ? t.describe(offers(tools)) : t.description;
}

/**
 * Each tool's line of the manual, in order: `name(param [its words], param?: number [its words]): description` (paramText).
 * tools.json keeps them (Line A1).
 */
export function toolManualLines(tools: ToolDef[]): string[] {
  return tools.map((t) => `${t.name}(${Object.entries(t.params).map(([n, s]) => paramText(n, s)).join(', ')}): ${toolDescription(t, tools)}`);
}

/** One line per tool (toolManualLines). */
export function toolManual(tools: ToolDef[]): string {
  return toolManualLines(tools).join('\n');
}

/**
 * What an agent is told about the law (spec §11.3). `enabled`: the laws apply (more than one agent). `officerName`: the
 * police officer every agent is told of, or null when the run has no police. `isOfficer`: this agent is that officer.
 * `illegal`: the run's laws (spec §12.6), the same for every agent. `money`: the run's Money setting, which decides
 * whether an arrest fines (Ruling DM).
 */
export interface PromptLaw { enabled: boolean; officerName: string | null; isOfficer: boolean; illegal: Record<LawKind, boolean>; money: boolean }

export interface PromptInput {
  name: string; tools: ToolDef[]; askMood: boolean; personalPrompt: string;
  /** The reply's free-text field (noteKey): "plan" for Claude models, else "thought". */
  note?: 'thought' | 'plan'; island: 'classic' | 'full' | 'big'; paceSeconds: number;
  law: PromptLaw;
  /** The agent's sex (Task 7.7): Male or Female adds its sentence after the name, in every run (Ruling HI); none when left out. */
  sex?: Sex;
  /** The run's shared goal paragraph (Task 8.0i, Ruling IN), the same for every agent; none when left out or null. */
  goal?: string | null;
  /**
   * With "Agents notice looks" on (spec §14.2, Task 8.0d): the agent's own look in words (`describeLooks`), told in one
   * paragraph of its own after the first; none when left out or null (the switch off).
   */
  looks?: string | null;
  /**
   * With resets on (Task 4.7, R-OF1): the run's reset rules for this agent and the life it is in, told in a paragraph of
   * its own after the notebook one; none when left out or null (no resets: nothing is said about lives).
   */
  lives?: LivesFacts | null;
  /** Company and Fun (Task 4.10), as the run has them (`needsOn`): their paragraph, NEEDS_TEXT; none when left out, null or both off. */
  needs?: NeedsOn | null;
  /**
   * The agent's own home, by its place name ('home 3'), told after "Others may live here too." (Task 3.4, a world fact,
   * Ruling EG): `homeFor`. Null on an island without one for it.
   */
  home: string | null;
  /**
   * The island's generator (Task 0.2): version 1's Full and Classic islands had no houses and keep their own words
   * (`hasHouses`). The newest when left out.
   */
  worldgenVersion?: number;
}

/** The one line an agent is told about its own look, with "Agents notice looks" on: the same template for every model. */
const ownLooksLine = (looks: string): string => `You look like this: ${looks}.`;

/**
 * The law as `agentId` is told it in this run. A lone agent is told nothing: there is nobody to wrong, and the crime
 * tools don't exist. The officer's name is the user's text, so it is kept to one line.
 */
export function lawFor(run: RunConfig, agentId: AgentId): PromptLaw {
  const enabled = run.agents.length > 1;
  const { enforcement, officer: officerId, illegal } = run.world.law;
  const officer = enabled && enforcement === 'police' ? run.agents.find((a) => a.id === officerId) : undefined;
  return { enabled, officerName: officer ? oneLine(officer.name) : null, isOfficer: officer?.id === agentId, illegal, money: run.world.money };
}

/**
 * The law's paragraphs, in order: the laws, who the officer is, and the officer's own role. They speak of arresting and
 * of check_reports only while the run offers those tools (Ruling GB).
 */
function lawParagraphs(law: PromptLaw, has: (tool: string) => boolean): string[] {
  if (!law.enabled) return [];
  const out = [lawsText(law.illegal)];
  if (law.officerName !== null) out.push(POLICE_TEXT(law.officerName, law.money, has('arrest')));
  if (law.officerName !== null && law.isOfficer) out.push(officerRoleText(has('arrest'), has('check_reports')));
  return out;
}

/**
 * The agent's own home as its prompt names it (Task 3.4, P1, Ruling EG): `home k` for the k-th agent in slot order
 * (`homeNumberOf`, the rule `Homes.assign` follows), when the island the run is made on (`islandOf`: a house per agent) has
 * that home; null otherwise (a version-1 Full or Classic island has none).
 */
export function homeFor(run: RunConfig, agentId: AgentId): string | null {
  const k = homeNumberOf(run.agents, agentId);
  const name = `home ${k}`;
  return k > 0 && placeNames(islandOf(run)).includes(name) ? name : null;
}

/** What the world is, one fixed phrase per island, the same for every agent (Ruling BH); every island has its houses (Task 3.4). */
const ISLAND_TEXT: Record<PromptInput['island'], string> = {
  classic: 'a small island with a ring of small houses',
  full: 'an island with a beach, a forest, a mountain, a pond, a village of small houses and more',
  big: 'a big island with a village (homes, a police station, a library and a shop around a square), a beach, a forest, a mountain, a lake and more',
};
/** The same on a version-1 island, before the houses: its Full and Classic islands' own words (Task 3.4 review). */
const ISLAND_TEXT_V1: Record<PromptInput['island'], string> = {
  ...ISLAND_TEXT,
  classic: 'a small, nearly empty island',
  full: 'an island with a beach, a forest, a mountain, a pond, a house and more',
};

/**
 * Identical for every model and every turn (it is a cached prefix): no times, ids or random parts. Agents' prompts
 * differ only in the name line, the home each is told of (Task 3.4), the personal prompt, for the police officer its
 * role paragraph (spec §11.3), for an agent with superpowers their manual lines and POWERS_TEXT (Task 7.6), which
 * follows the actions paragraph, and for a man or a woman the sex sentence after the name (Ruling HI) and, in a run
 * where they can date, the relationship tools' lines (Task 7.7). The law comes after the tools and before the reply format, and the run's shared goal (Task 8.0i, Ruling
 * IN) right after the law, as its own paragraph, the same for every agent. With "Agents notice looks" on (Task 8.0d), the
 * agent's own look is its second paragraph (a paragraph of its own, so the first stays as it was). With resets on, the
 * lives paragraph (Task 4.7, R-OF1) follows the notebook one: it names the life, so each life has its own prompt. With
 * Company and Fun on (Task 4.10), NEEDS_TEXT is the paragraph straight after the actions one (before POWERS_TEXT, so the
 * part every agent shares comes first). `tools` is the agent's own list.
 */
export function systemPrompt(p: PromptInput): string {
  const place = (hasHouses({ island: p.island, worldgenVersion: p.worldgenVersion ?? WORLDGEN_VERSION }) ? ISLAND_TEXT : ISLAND_TEXT_V1)[p.island];
  // stop (Ruling FX) is instant too, but it is the one that does stop what you're doing: its own line says so.
  const instant = p.tools.filter((t) => t.kind === 'instant' && t.name !== 'stop').map((t) => t.name);
  const instantText =
    instant.length > 0
      ? `Instant actions (${instant.join(', ')}) don't stop what you're doing; a new lasting action replaces it; quick actions and wait don't. `
      : "A new lasting action replaces what you are doing; wait doesn't. ";
  // Task 2.4: busy, waiting or sleeping agents are not asked until something happens to them. Sleep is named only when its
  // tool is on (Ruling GB): Classic, with no vitals, has none.
  const lasting = offers(p.tools)('sleep') ? 'do something that takes time, wait or sleep' : 'do something that takes time or wait';
  const example =
    `{"${p.note ?? 'thought'}": "...", ` +
    (p.askMood ? '"mood": {"word": "<one word>", "pleasant": <-5 to 5>, "strength": <1 to 5>}, ' : '') +
    '"actions": [{"tool": "tool_name", "args": "{\\"param_name\\": \\"value\\"}"}]}';
  const paragraphs = [
    `You are ${p.name}.${p.sex && SEX_LINE[p.sex] ? ` ${SEX_LINE[p.sex]}` : ''} You have a body in a simulated 3D world: ${place}. Others may live here too.`
      + (p.home ? ` Your home is ${p.home}, with your own bed and chest.` : ''),
    ...(p.looks ? [ownLooksLine(p.looks)] : []),
    // Ruling JP: with the run's shared goal, they are not told that nobody gives them goals (the same for every agent).
    `Nobody gives you tasks${p.goal ? '' : ' or goals'}. Time passes whether or not you act. About every ${p.paceSeconds} seconds of island time you get a new observation and choose what to do. While you walk, ${lasting}, you are asked again only when it ends or something happens to you.`,
    HISTORY_TEXT,
    NOTEBOOK_TEXT,
    ...(p.lives ? [livesParagraph(p.lives)] : []),
    `${TOOLS_HEADING}\n${toolManual(p.tools)}`,
    `You can do up to ${MAX_ACTIONS} actions per turn, and they run in order. ${instantText}Hand actions walk to the target first when needed.`,
    ...needsParagraph(p.needs, p.tools),
    ...(p.tools.some((t) => POWER_KINDS.includes(t.name as PowerKind)) ? [POWERS_TEXT] : []),
    ...lawParagraphs(p.law, offers(p.tools)),
    ...(p.goal ? [p.goal] : []),
    // Ruling LN: args are JSON text in every model's answer (the schema's one action shape).
    `Reply with only a JSON object and no other text, like this:\n${example}\n"args" is a JSON object written as text: give each parameter of the tool by name, with its value; leave out only the parameters marked with a question mark. A tool with no parameters takes "{}".`,
    ENGLISH_TEXT,
  ];
  if (p.askMood) paragraphs.push(MOOD_INSTRUCTION);
  if (p.personalPrompt !== '') paragraphs.push(`About you:\n${p.personalPrompt}`);
  return paragraphs.join('\n\n');
}

/**
 * The system prompt the run gives `agent` in `life`, with `tools` its own list (`toolsFor(run, agent.id)`): the one the run
 * sends, and the one the cost estimate measures. With resets on it names the life (Task 4.7), so a reset rebuilds it.
 */
export function systemPromptFor(run: RunConfig, agent: AgentConfig, tools: ToolDef[], life = 1): string {
  return systemPrompt({
    name: agent.name, tools, askMood: run.askMood, personalPrompt: agent.prompt, island: run.world.island, paceSeconds: run.paceSeconds,
    law: lawFor(run, agent.id), sex: agent.sex, goal: goalParagraph(run), looks: looksOf(run, agent.id), needs: needsOn(run), home: homeFor(run, agent.id),
    worldgenVersion: run.world.worldgenVersion, note: noteKey(agent.model),
    lives: run.resetEveryHours === null ? null : {
      everyHours: run.resetEveryHours, dayLengthMinutes: run.dayLengthMinutes, life, keepsNotebook: agent.onReset === 'keep_notebook',
      islandKept: run.keepAcrossResets.islandChanges, belongingsKept: run.keepAcrossResets.belongings,
    },
  });
}
