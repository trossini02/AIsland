/**
 * A few fixed numbers of the island's rules that the setup must read too (Task 8.0i, Ruling JS), kept here so the sim and
 * the setup share one value. Pure data.
 */

/** The coins every agent starts each life with when the world's Money setting is on (spec §12.1); 0 with it off. */
export const START_COINS = 20;

/**
 * How far beyond a place's own radius an agent still counts as at it (metres): who came to a calendar event (Ruling JD),
 * and "Everyone together at a place" (Ruling JR), one definition of being there.
 */
export const AT_PLACE_MARGIN = 5;

/** Island days from planting until a sapling is a tree (Task 7.3). */
export const SAPLING_GROW_DAYS = 1;
