import type { RunConfig } from '../shared/config';
import { OUTPUT_TOKENS } from './providers/types';

/**
 * What a turn's reply may write (R-C1): the owner's reply limit, or AIsland's own 600, and the thinking level's allowance
 * on top (OUTPUT_TOKENS), as every turn has had it.
 */
export function decisionTokens(thinking: RunConfig['thinking'], maxReplyTokens: number | null): number {
  return maxReplyTokens === null ? OUTPUT_TOKENS[thinking] : maxReplyTokens + OUTPUT_TOKENS[thinking] - OUTPUT_TOKENS.off;
}
