/** The Runs screen's "Export for analysis" (Line A2) in plain words. */

/** The button: the ticked runs when some are ticked, else every run that has ended. */
export function exportButtonText(ticked: number): string {
  if (ticked === 0) return 'Export all ended runs for analysis';
  return ticked === 1 ? 'Export the ticked run for analysis' : `Export the ${ticked} ticked runs for analysis`;
}

/** What it says once saved, before the folder's path. */
export const exportedText = (runs: number): string => `${runs} ${runs === 1 ? 'run' : 'runs'} saved for analysis, with a codebook of every column, in`;
