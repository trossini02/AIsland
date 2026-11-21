/**
 * The app versions a run is made with (Task 0.2, R-OF8). A leaf module, importing nothing, so the island generator can read
 * them without an import cycle through shared/config (fix round 1, minor 2); shared/config re-exports both.
 */

/**
 * The newest island generator. Version 2 (Stage 3 Task 3.2) is version 1 plus a village of small houses, one per agent;
 * version 3 (Task TR, Ruling PF) is version 2 without the running track on the Full and Big islands (the owner's request).
 * Older versions stay as they are, byte for byte, so a run made with one replays on its own island.
 */
export const WORLDGEN_VERSION = 3;

/**
 * The first world version whose islands have no running track (Task TR, Ruling PF). The island generator and the tool
 * lines both read it: a run on an older island keeps its track and the words that name it.
 */
export const NO_TRACK_SINCE = 3;

/**
 * The newest rules (Ruling LF): a stage whose code can't resume a run an earlier one made raises it. 3 from Stage 3 Task 3.2
 * (houses for every agent; Ruling LH); 4 from Stage 4 Task 4.6 (Ruling LI P3): an agent's history now keeps each past turn
 * in its short form, so a mind saved before reads differently. A run with another version opens, replays and reports, but
 * can't be resumed.
 */
export const RULES_VERSION = 4;
