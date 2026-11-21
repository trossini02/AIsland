import type { RunConfig } from '../../shared/config';
import { OWNER, PRAY_DESCRIPTION, cleanOwnerText, ownerTextLength } from '../owner';
import type { ToolContext, ToolDef, ToolResult } from './registry';

// Task 7.5 (spec §12.10): pray, with "Agents can talk to you" on. It names no agent, so the hider rule (Rulings GH, GI)
// does not apply; its words never go through hearing (Ruling GV): only the owner reads them.

const DIDNT: ToolResult = { ok: false, message: "That didn't work." };
const EPS = 1e-9;

/** "Agents can talk to you" is on; a config from before it has no such setting, which is off. */
const prayersOn = (run: RunConfig): boolean => run.world.prayers === true;

function pray(ctx: ToolContext, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const owner = ctx.sys.owner;
  if (!owner) return DIDNT;
  const text = cleanOwnerText(raw);
  if (!text) return { ok: false, message: 'Your prayer needs words.' };
  if (ownerTextLength(raw) > OWNER.maxChars) return { ok: false, message: `That is too long: at most ${OWNER.maxChars} characters.` };
  const last = owner.lastPrayer(agent.id);
  const again = last === null ? null : last + (OWNER.prayEveryIslandHours * w.clock.dayLengthSec) / 24;
  if (again !== null && w.t < again - EPS) return { ok: false, message: `You prayed not long ago. You can pray again at ${w.clock.nextMinuteLabel(again)}.` };
  const p = owner.pray(agent.id, text, w.t);
  ctx.emit({ type: 'prayer', id: p.id, agentId: agent.id, text });
  ctx.sys.sightings?.post(w, agent, () => `${agent.name} kneels and prays.`);    // the hider rule applies; never the words
  return { ok: true, message: 'Your prayer rises into the sky.' };
}

export const PRAY_TOOLS: ToolDef[] = [
  {
    name: 'pray', stage: 7, kind: 'instant', category: 'talking', available: prayersOn,
    params: { text: { type: 'string', required: true, description: `Up to ${OWNER.maxChars} characters.` } },
    description: PRAY_DESCRIPTION,
    run: (ctx, args) => pray(ctx, String(args.text ?? '')),
  },
];
