import { definitionLines } from './definitions';
import { ANALYSIS_TABLES, PER_RUN_TABLES } from './tables';

/** The codebook's file name in an export for analysis; the repo keeps the same text as docs/data-codebook.md. */
export const CODEBOOK_FILE = 'codebook.md';

const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/**
 * The codebook (Line A2): every file and column of the export for analysis, made from the very tables the CSVs are written
 * from (tables.ts), so the two never drift. A test checks that docs/data-codebook.md is this text.
 */
export function codebookMarkdown(): string {
  const lines: string[] = [
    '# AIsland data codebook',
    '',
    'This describes every file and column that AIsland writes when you export runs for analysis (Runs screen, "Export for',
    'analysis"; or one run\'s report, "Export for analysis"). Older versions also had a single run\'s "Export CSV"',
    `(${PER_RUN_TABLES.join(', ')}), with the same columns.`,
    'The app writes this file itself, next to the data, and the same text is in the repository as docs/data-codebook.md.',
    '',
    '## How the files are written',
    '',
    '- One folder per export, with one CSV file per table below, every run stacked in it (long form). Every row has `run_id`;',
    '  rows about an agent have `agent_id` (its slot, agent-1 to agent-10), its name, `model` and `provider`. Join tables on',
    '  `run_id`, and on `run_id` + `agent_id`.',
    '- Encoding: UTF-8 with a byte order mark (BOM) at the start, so Excel reads accents right. Python: `encoding="utf-8-sig"`;',
    '  R: `readr::read_csv` drops it on its own (base `read.csv`: `fileEncoding = "UTF-8-BOM"`).',
    '- Lines end with CRLF. Fields follow RFC 4180: a field with a comma, a quote or a line break is in double quotes, its',
    '  quotes doubled. Free text can hold line breaks.',
    '- Text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return and is not a plain number gets a leading apostrophe',
    '  (`\'`), so a spreadsheet never runs it as a formula. Strip one leading apostrophe from text columns to get the text back.',
    '- An empty field means missing, unknown, not applicable, or not recorded by the app version that made the run (a column',
    '  says so where that applies). Booleans are `true` / `false`. JSON columns hold one JSON text.',
    '- Time: every time column says its clock in its unit. "s (run time)" is seconds of simulated run time since the run',
    '  began: the clock the whole simulation runs on, the same in every file, and not the island clock (one island day is',
    '  `day_length_min` minutes of run time). "ISO 8601 UTC (wall clock)" is the real date and time the computer wrote it.',
    '- Only the stretches the run kept are in the tables: after a crash, a run resumes from its last save, and what was logged',
    '  after that save before the crash is left out, as in the report. calls.csv is the exception: it keeps every call.',
    '- Money is US dollars. Tokens are as the provider counted them.',
    '- Ids and fingerprints (`run_id`, `agent_id`, `parent_run_id`, `copy_of`, `goal_key`, the `setup_*` columns, `question_id`) are text. Read them',
    '  as text (pandas `dtype=str`, readr `col_character()`): read as numbers, a fingerprint such as `00123456` loses its',
    '  zeros and `1e234567` turns into infinity.',
    '- The island clock, from run time: it starts at Day 1, 08:00, and one island day is `day_length_min` minutes of run time,',
    '  so `t_run_s` seconds in, the island time is 08:00 plus t_run_s x 24 / (day_length_min x 60) island hours (day 1 is',
    '  16 island hours long). An island hour is a 24th of the day length.',
    '- How every count and figure is made is under "Operational definitions" at the end.',
    '',
  ];
  for (const t of ANALYSIS_TABLES) {
    lines.push(`## ${t.file}`, '', t.about, '', '| Column | Type | Unit | Meaning | Allowed values |', '| --- | --- | --- | --- | --- |');
    for (const c of t.columns) lines.push(`| \`${c.name}\` | ${c.type} | ${cell(c.unit)} | ${cell(c.meaning)} | ${cell(c.values ?? '')} |`);
    lines.push('');
  }
  lines.push(...definitionLines(cell));                 // research audit R-I13
  return lines.join('\n');
}
