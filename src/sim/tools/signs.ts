import { groundUnder } from './look';
import type { ToolDef } from './registry';

const always = () => true;
const MAX_SIGNS = 50;
const SIGN_SECONDS = 5;
const MAX_SIGN_CHARS = 200;
const MAX_SAND_CHARS = 60;

function tooLong(text: string, max: number): string | null {
  return text.length > max ? `That is ${text.length} characters; the limit is ${max}.` : null;
}

export const SIGN_TOOLS: ToolDef[] = [
  {
    name: 'write_sign', stage: 1, kind: 'activity', category: 'writing', available: always,
    params: { text: { type: 'string', required: true, description: `Up to ${MAX_SIGN_CHARS} characters.` } },
    description: `Where you stand, in ${SIGN_SECONDS} s. Anyone nearby can read it, and it stays. At most ${MAX_SIGNS} signs on the island.`,
    run: (ctx, args) => {
      const { world, agent } = ctx;
      const text = String(args.text).trim();
      if (!text) return { ok: false, message: 'Write something first.' };
      const long = tooLong(text, MAX_SIGN_CHARS);
      if (long) return { ok: false, message: long };
      const count = () => [...world.objects.values()].filter((o) => o.kind === 'sign').length;
      const full = `There are already ${MAX_SIGNS} signs on the island.`;
      if (count() >= MAX_SIGNS) return { ok: false, message: full };
      let made = false;
      return {
        ok: true, message: 'You start writing a sign.',
        activity: {
          kind: 'timed', untilT: world.t + SIGN_SECONDS, label: 'writing a sign', anim: 'idle', work: 'craft',
          finish: (w, a) => {
            if (count() >= MAX_SIGNS) return full;            // another agent may have used the last slot meanwhile
            const sign = w.addObject('sign', 'sign', { ...a.pos }, 0.3, { text, author: agent.id, t: w.t });
            made = true;
            return `You finished the sign (${sign.id}).`;
          },
        },
        finish: (outcome) => ({ ok: made, message: outcome ?? '' }),
      };
    },
  },
  {
    name: 'write_in_sand', stage: 1, kind: 'instant', category: 'writing', available: always,
    params: { text: { type: 'string', required: true, description: `Up to ${MAX_SAND_CHARS} characters.` } },
    description: 'Where you stand, only on sand; it fades after one island day.',
    run: (ctx, args) => {
      const { world, agent } = ctx;
      const text = String(args.text).trim();
      if (!text) return { ok: false, message: 'Write something first.' };
      const long = tooLong(text, MAX_SAND_CHARS);
      if (long) return { ok: false, message: long };
      if (groundUnder(world, agent.pos) !== 'sand') return { ok: false, message: 'You can only write in sand on a beach.' };
      const w = world.addObject('sand_writing', 'writing in the sand', { ...agent.pos }, 0.5,
        { text, author: agent.id, t: world.t, expiresT: world.t + world.clock.dayLengthSec });
      return { ok: true, message: `You wrote in the sand (${w.id}).` };
    },
  },
];
