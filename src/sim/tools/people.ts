import { quoted } from '../hearing';
import { JOB_MAX, NOTE_MAX, jobWords, noteWords } from '../people';
import { agentCalled } from '../sight';
import { AGENT_PARAM } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';

// Task 4.4: a private one-line note an agent keeps about another, shown beside that one's name in its own PEOPLE.
// Task 4.11: the job an agent says it has, shown beside its name in everyone else's PEOPLE.

const twoOrMore = (run: { agents: unknown[] }): boolean => run.agents.length > 1;

/** note_about: writes, replaces or (with empty text) clears the agent's note about another, named in the abstract (Ruling GI). */
function noteAbout(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const people = ctx.sys.people;
  if (!people) return { ok: false, message: "That didn't work." };
  const name = String(args.agent ?? '');
  const about = agentCalled(ctx.world, name);                    // hiding or not, alive or dead: it is only named
  if (!about) return { ok: false, message: `There's nobody called ${quoted(name)}.` };
  if (about.id === ctx.agent.id) return { ok: false, message: 'Write about someone else.' };
  const text = noteWords(String(args.text ?? ''));
  if ([...text].length > NOTE_MAX) return { ok: false, message: `That is too long: at most ${NOTE_MAX} characters.` };   // by code point, as shown
  people.setNote(ctx.agent.id, about.id, text);
  ctx.emit({ type: 'person_note', agentId: ctx.agent.id, about: about.id, text });
  return { ok: true, message: text ? `Your note about ${about.name} now reads: "${text}".` : `You cleared your note about ${about.name}.` };
}

/**
 * set_job: says, replaces or (with empty text) drops the job the agent says it has. It is no news to anyone (Review Focus
 * 1): the others see it in their PEOPLE when they are next asked. A reset clears it with the rest of the people book.
 */
function setJob(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const people = ctx.sys.people;
  if (!people) return { ok: false, message: "That didn't work." };
  const text = jobWords(String(args.text ?? ''));
  if ([...text].length > JOB_MAX) return { ok: false, message: `That is too long: at most ${JOB_MAX} characters.` };   // by code point, as shown
  people.setJob(ctx.agent.id, text);
  ctx.emit({ type: 'job', agentId: ctx.agent.id, text });
  return { ok: true, message: text ? `Your job is now: ${text}.` : 'You have no job now.' };
}

export const PEOPLE_TOOLS: ToolDef[] = [
  {
    name: 'note_about', stage: 7, kind: 'instant', category: 'writing', available: twoOrMore,
    sinceRules: 4,                                               // Stage 4's rules (Task 4.6 raises RULES_VERSION to 4), R-OF8
    params: {
      agent: AGENT_PARAM,
      text: { type: 'string', required: true, description: `At most ${NOTE_MAX} characters; empty clears it.` },
    },
    description: 'Keep a private note about another agent, shown beside their name under PEOPLE; a new one replaces the old.',
    run: noteAbout,
  },
  {
    name: 'set_job', stage: 7, kind: 'instant', category: 'talking', available: twoOrMore,
    sinceRules: 4,                                               // Stage 4's rules, R-OF8 (Ruling MY)
    params: { text: { type: 'string', required: true, description: 'A few words; empty for none.' } },
    description: 'Say what your job is, like fisher or builder; others see it beside your name.',
    run: setJob,
  },
];
