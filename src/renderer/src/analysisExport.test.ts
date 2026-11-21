import { describe, expect, it } from 'vitest';
import { exportButtonText, exportedText } from './analysisExport';

// Line A2: the Runs screen's "Export for analysis" in plain words.

describe('the export for analysis, in words', () => {
  it('says which runs the button exports: the ticked ones, or every ended run', () => {
    expect(exportButtonText(0)).toBe('Export all ended runs for analysis');
    expect(exportButtonText(1)).toBe('Export the ticked run for analysis');
    expect(exportButtonText(3)).toBe('Export the 3 ticked runs for analysis');
  });

  it('says how many runs went into the folder', () => {
    expect(exportedText(1)).toBe('1 run saved for analysis, with a codebook of every column, in');
    expect(exportedText(4)).toBe('4 runs saved for analysis, with a codebook of every column, in');
  });
});
