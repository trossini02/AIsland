/**
 * The example run (launch UX pass, audit U-C2): one recorded run that ships with the app, so someone with no key and no
 * Ollama can open a whole report and replay before their first run. It is read-only, listed apart from the owner's own
 * runs, and never counted in "every ended run" (an export for analysis, Models) unless it is ticked.
 *
 * Its files sit in resources/example-run/ (meta.json, config.json, events.jsonl, frames.jsonl, snapshots/), written by
 * `npm run viewer:pack -- <run folder>` together with the web viewer's demo. Its folder's name is its id.
 */
export const EXAMPLE_RUN_ID = 'example-run';

/** Why the example run can't be changed, in plain words. */
export const EXAMPLE_LOCKED = "This is the example run that comes with AIsland, so it can't be changed or deleted.";

export const isExampleRun = (id: string): boolean => id === EXAMPLE_RUN_ID;

/**
 * What a run made from an example run with "Run again" says when that example isn't the one the app has now (review M6):
 * a later version of the app shipped another one, or the app has none.
 */
export const EXAMPLE_GONE = 'It was made from an earlier example run, which this version of AIsland no longer has.';

/**
 * Whether a run's "Run again" link (its RunConfig.parent) names `first` (review M6). The example run's id is always
 * EXAMPLE_RUN_ID, whichever run was packed, so each packed example also has a content id in its meta (RunMeta.contentId:
 * EXAMPLE_RUN_ID, a dash and a short hash of its events, written by viewer:pack), and a run made from it keeps that id in
 * its link. The link names `first` when both its id and its content id are first's: none on either side for every other
 * run, so their pairs are as they were. A run made from one example never pairs with a later one, and one made from an
 * example packed before content ids (no content id in its link) never pairs with one that has an id.
 */
export function linksTo(link: { runId: string; contentId?: string } | null | undefined, first: { id: string; contentId?: unknown }): boolean {
  if (!link || link.runId !== first.id) return false;
  const theirs = typeof first.contentId === 'string' ? first.contentId : null;
  return (link.contentId ?? null) === theirs;
}
