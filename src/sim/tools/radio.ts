import type { RunConfig } from '../../shared/config';
import { channelsHeld, holdersOf } from '../radio';
import type { ToolContext, ToolDef, ToolResult } from './registry';
import { SAY_MAX, radioResult, talkAvailable, words } from './social';

// Task 3.10: the radio tool. Whatever an agent says into a walkie-talkie it holds, whoever holds one of the same channel
// hears, anywhere on the island (P11); nobody else does, not even those beside the speaker (Ruling LH).

const NO_WALKIE_TALKIE = 'You have no walkie-talkie.';

function radio(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const channels = channelsHeld(world, agent);
  if (!channels.length) return { ok: false, message: NO_WALKIE_TALKIE };
  const said = words(args.text, SAY_MAX, 'Say something into it.');
  if ('message' in said) return said;
  const heardBy = ctx.sys.hearing?.radio(world, agent, said.text, holdersOf(world, channels, agent.id)) ?? [];
  ctx.emit({ type: 'speech', agentId: agent.id, volume: 'radio', text: said.text, heardBy });
  const names = heardBy.map((id) => world.agents.get(id)?.name ?? id);   // in slot order, as heardBy is
  return { ok: true, message: radioResult(said.text, names) };   // the words echoed and who heard, as a say (Task 4.2)
}

export const RADIO_TOOLS: ToolDef[] = [
  {
    name: 'radio', stage: 7, kind: 'instant', category: 'talking',
    available: (run: RunConfig) => talkAvailable(run),
    sinceRules: 3,                                               // Stage 3's rules (Ruling MY): older runs never had it (R-OF8)
    params: { text: { type: 'string', required: true, description: `Up to ${SAY_MAX} characters.` } },
    description: 'Into a walkie-talkie you hold: whoever holds one of its pair hears you, anywhere on the island.',
    run: radio,
  },
];
