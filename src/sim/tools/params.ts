// Params more than one tool module shares. This module imports nothing, so a tool's definition can read them while the
// tools load, whichever tool module an importer reaches first (home.ts is reached from hands.ts through craft and vandal).

/**
 * The count param of the tools that move several of a kind at once (Task 3.6's pick_up, drop and give; Task 3.7's put_in
 * and take_from).
 */
export const COUNT_PARAM = { type: 'number', min: 1, max: 10, description: 'Of its kind; default 1.' } as const;

/**
 * Param words several tools share (Task 4.12), kept short since each is in every prompt: an `agent` param has no words, as
 * its name and its tool's name and line say whom it means; a held thing is named by its id or kind.
 */
export const AGENT_PARAM = { type: 'string', required: true, description: '' } as const;
export const HELD = 'An id or kind you hold.';
/** Where a throw, kick or skipped stone goes when no target is named. */
export const DIRECTION_WORDS = 'Like south-east, or degrees (0 north, 90 east). Default: ahead.';
