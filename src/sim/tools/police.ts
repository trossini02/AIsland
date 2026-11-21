import type { AgentBody, WorldObject } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { JAIL, ONLY_OFFICER, policeRun, reportWords } from '../law/police';
import { oneLine } from '../observe';
import { agentByName, agentCalled, type Refusal } from '../sight';
import { REACH } from '../world';
import { handReach, outcome, walkUpTo } from './hands';
import { AGENT_PARAM } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';

/** How near the police desk (across, metres) a report is made. */
const DESK_REACH = 3;
const WHAT_MAX = 200;
/** check_reports shows this many, newest first. */
const REPORTS_SHOWN = 20;
/** What the action a suspect was doing reports when it is arrested. */
const ARRESTED = 'You were arrested.';
const BROKEN: ToolResult = { ok: false, message: "That didn't work." };

const metres = (d: number): number => Math.max(1, Math.round(d));

/** Any agent by name, alive or dead, the caller included, for an arrest (in person): a hider more than 4 m off is refused (Ruling GH). */
const agentNamed = (ctx: ToolContext, raw: string): AgentBody | Refusal | null => agentByName(ctx.world, ctx.agent.pos, raw);

const nobody = (raw: string): ToolResult => ({ ok: false, message: `There's nobody called ${raw.trim()} here.` });

/** The police desk nearest the agent (the Big island's station has one, a police run's Full post another). */
function nearestDesk(ctx: ToolContext): WorldObject | null {
  let best: WorldObject | null = null;
  for (const o of ctx.world.objects.values()) {
    if (o.kind === 'police_desk' && (!best || dist2(ctx.agent.pos, o.pos) < dist2(ctx.agent.pos, best.pos))) best = o;
  }
  return best;
}

// ---------- report_crime ----------

function fileReport(ctx: ToolContext, suspect: AgentBody, what: string): { ok: boolean; message: string } {
  ctx.sys.police!.report(ctx.world, ctx.agent, suspect, what, ctx.sys.crimes!, ctx.emit);
  return { ok: true, message: `You reported ${suspect.name} to the police.` };
}

function reportCrime(ctx: ToolContext, rawSuspect: string, rawWhat: string): ToolResult {
  if (!ctx.sys.police || !ctx.sys.crimes) return BROKEN;
  if (ctx.sys.police.isJailed(ctx.agent.id)) return { ok: false, message: "You can't file a report from jail." };   // Ruling DX
  const suspect = agentCalled(ctx.world, rawSuspect);                // named in the abstract: found hiding or not (Ruling GI)
  if (!suspect) return nobody(rawSuspect);
  if (suspect.id === ctx.agent.id) return { ok: false, message: "You can't report yourself." };
  const what = oneLine(rawWhat);
  if (!what) return { ok: false, message: 'Say what they did.' };
  if (what.length > WHAT_MAX) return { ok: false, message: `That is too long: at most ${WHAT_MAX} characters.` };
  const desk = nearestDesk(ctx);
  if (!desk) return { ok: false, message: 'There is no police desk on this island.' };
  if (dist2(ctx.agent.pos, desk.pos) <= DESK_REACH) return fileReport(ctx, suspect, what);
  return walkUpTo(ctx, desk.pos, 'the police desk', DESK_REACH, () => fileReport(ctx, suspect, what), "You can't find a way to the police desk from here.");
}

// ---------- check_reports ----------

function checkReports(ctx: ToolContext): ToolResult {
  const police = ctx.sys.police;
  if (!police) return BROKEN;
  if (ctx.agent.id !== police.officer) return { ok: false, message: ONLY_OFFICER };
  const reports = police.reports();
  if (!reports.length) return { ok: true, message: 'Nobody has reported a crime yet.' };
  const name = (id: string) => oneLine(ctx.world.agents.get(id as AgentBody['id'])?.name ?? id);
  const lines = reports.slice(-REPORTS_SHOWN).reverse()
    .map((r) => `${ctx.world.clock.label(r.t)}: ${reportWords(name(r.reporter), name(r.suspect), r.what)}`);
  return { ok: true, message: lines.join('\n') };
}

// ---------- arrest and release ----------

/** `walked`: the walk got all the way to where the suspect was, so one out of reach now has moved away (no chase). */
function tryArrest(ctx: ToolContext, raw: string, walked: boolean): ToolResult {
  const { police, crimes } = ctx.sys;
  if (!police || !crimes) return BROKEN;
  if (ctx.agent.id !== police.officer) return { ok: false, message: ONLY_OFFICER };
  const suspect = agentNamed(ctx, raw);
  if (suspect && 'message' in suspect) return suspect;
  if (!suspect) return nobody(raw);
  const no = police.refusal(ctx.world, ctx.agent, suspect);
  if (no) return { ok: false, message: no };
  const reach = handReach(ctx.agent, suspect);                   // an arrest is hand to hand (Ruling GN)
  if (typeof reach === 'object') return reach;
  const left = dist2(ctx.agent.pos, suspect.pos);
  if (reach === 'near') {
    const r = police.arrest(ctx.world, ctx.agent, suspect, crimes, ctx.emit);
    if (r.ok) ctx.sys.interrupt?.(suspect.id, ARRESTED);
    return r;
  }
  if (walked) return { ok: false, message: `${suspect.name} moved away; they are ${metres(left)} m from you now.` };
  return walkUpTo(ctx, suspect.pos, suspect.name, REACH, () => outcome(tryArrest(ctx, suspect.name, true)));
}

function release(ctx: ToolContext, raw: string): ToolResult {
  const police = ctx.sys.police;
  if (!police) return BROKEN;
  if (ctx.agent.id !== police.officer) return { ok: false, message: ONLY_OFFICER };
  const prisoner = agentCalled(ctx.world, raw);                      // named in the abstract (Ruling GI)
  if (!prisoner) return nobody(raw);
  return police.release(ctx.world, ctx.agent, prisoner, ctx.emit);
}

// ---------- the tools ----------

/** In police runs with more than one agent every agent has all four (Ruling AF); only the officer can use the last three. */
export const POLICE_TOOLS: ToolDef[] = [
  {
    name: 'report_crime', stage: 4, kind: 'activity', category: 'talking', available: policeRun,
    params: {
      suspect: { type: 'string', required: true, description: "An agent's name." },
      what: { type: 'string', required: true, description: `Words that follow their name, like "stole my shell" (at most ${WHAT_MAX} characters).` },
    },
    description: 'At the police desk (in the police station or post); walks there first. The officer reads it.',
    run: (ctx, args) => reportCrime(ctx, String(args.suspect), String(args.what)),
  },
  {
    name: 'check_reports', stage: 4, kind: 'instant', category: 'working', available: policeRun, params: {},
    description: `Officer only: read the last ${REPORTS_SHOWN} crimes reported at the police desk, newest first, with when and by whom.`,
    run: (ctx) => checkReports(ctx),
  },
  {
    name: 'arrest', stage: 4, kind: 'activity', category: 'working', available: policeRun,
    params: { agent: AGENT_PARAM },
    description: `Officer only: put them in the jail cell for ${JAIL.hours} island hours; if they move away as you walk up, you stop. `
      + 'Everyone in sight sees it.',
    run: (ctx, args) => tryArrest(ctx, String(args.agent), false),
  },
  {
    name: 'release', stage: 4, kind: 'instant', category: 'working', available: policeRun,
    params: { agent: AGENT_PARAM },
    description: 'Officer only: let a prisoner out of jail early, from anywhere.',
    run: (ctx, args) => release(ctx, String(args.agent)),
  },
];
