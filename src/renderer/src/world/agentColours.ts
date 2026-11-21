import type { AgentColor } from '../../../shared/config';

/** The agents' own colours, sRGB: the chest badge and the label. An original set, bright enough to spot from far away. */
export const AGENT_COLOURS: Record<AgentColor, number> = {
  red: 0xe0473c, blue: 0x3d7be0, green: 0x3fae5a, yellow: 0xf2c230, purple: 0x9a5ad8,
  orange: 0xe8833a, pink: 0xe58fb4, teal: 0x009084, brown: 0x8b5a3c, grey: 0x5f6873,
};
/** CSS versions for labels and bubbles. */
export const agentCss = (c: AgentColor): string => `#${AGENT_COLOURS[c].toString(16).padStart(6, '0')}`;
