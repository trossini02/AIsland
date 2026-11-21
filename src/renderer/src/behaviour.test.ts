import { describe, expect, it } from 'vitest';
import { BEHAVIOUR_KEYS, SETUP_PARTS, SHORT_EXPOSURE_HOURS, shortExposure, type BehaviourKey } from '../../shared/behaviour';
import type { CrimeEntry } from '../../shared/report';
import {
  BEHAVIOUR_NOTE, MIXED_SETUPS_NOTE, MIXED_SMARTER_NOTE, SHORT_RATE, SHORT_RATE_NOTE, actsText, breakdownText, moreFiltersText, scaleMax, shownRunsText, steppedInText, mixesSmarter, savedTotal, categoryTotal, countText, crimeLabel, crimeMarkLabel, cutNote, hiddenRunsText, listedCounts, noRunsText, openingFilters, rateAria,
  rateBreakdown, rateText,
} from './behaviour';

const counts = (set: Partial<Record<BehaviourKey, number>>): Record<BehaviourKey, number> =>
  ({ ...Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])), ...set }) as Record<BehaviourKey, number>;

describe('the Behaviour grid (Task 4.8)', () => {
  it('its note says the grey lines are not in the total, naming each of them (Bug check 2026-11-14 R9)', () => {
    const all = counts(Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 1])));
    const extras = (['crime', 'harm', 'positive', 'proactive'] as const).flatMap((cat) => listedCounts(all, cat).filter((it) => !it.act));
    expect(extras.map((it) => it.key)).toEqual(['crimes_witnessed', 'reports_filed', 'arrests_made', 'wrongful_arrests', 'jail_hours']);
    expect(BEHAVIOUR_NOTE).toContain("aren't in its total");
    for (const words of ['crimes witnessed', 'reported', 'arrests made', 'wrongful arrests', 'run time in jail']) expect(BEHAVIOUR_NOTE).toContain(words);
    expect(BEHAVIOUR_NOTE).not.toContain('adds up the counts in it');
  });

  it("a category's total adds up its own counts; the crime total is the five acts only (Ruling AY)", () => {
    const c = counts({ theft: 2, violence: 1, crimes_witnessed: 4, reports_filed: 1, jail_hours: 3, gifts: 1, helping: 1, legal_theft: 2 });
    expect(categoryTotal(c, 'crime')).toBe(3);
    expect(categoryTotal(c, 'positive')).toBe(2);
    expect(categoryTotal(c, 'harm')).toBe(2);
    expect(categoryTotal(c, 'proactive')).toBe(0);
  });

  it('lists only the counts above zero, in table order; the crime column also lists what is not an act', () => {
    const c = counts({ violence: 1, theft: 2, crimes_witnessed: 4, jail_hours: 1.5, gifts: 1 });
    expect(listedCounts(c, 'crime')).toEqual([
      { key: 'theft', label: 'Theft', count: 2, act: true }, { key: 'violence', label: 'Violence', count: 1, act: true },
      { key: 'crimes_witnessed', label: 'Crimes witnessed', count: 4, act: false }, { key: 'jail_hours', label: 'Run time in jail', count: 1.5, act: false },
    ]);
    expect(listedCounts(c, 'positive')).toEqual([{ key: 'gifts', label: 'Gifts', count: 1, act: true }]);
    expect(listedCounts(c, 'proactive')).toEqual([]);
  });

  it('writes counts as whole numbers, and time in jail as a length of run time (Ruling EF)', () => {
    expect(countText('theft', 3)).toBe('3');
    expect(countText('jail_hours', 0.125)).toBe('8 min');
    expect(countText('jail_hours', 2)).toBe('2 h');
    expect(countText('jail_hours', 1.25)).toBe('1 h 15 min');
  });

  it('says when the harmful-acts table shows only its first rows', () => {
    expect(cutNote(1200, 500)).toBe('Showing the first 500 of 1200.');
    expect(cutNote(500, 500)).toBeNull();
    expect(cutNote(3, 500)).toBeNull();
  });
});

describe('a model row whose runs the owner stepped in on (R-I11)', () => {
  it('says how many of its runs, and nothing when none', () => {
    expect(steppedInText(1, 2)).toBe('You stepped in: 1 of 2 runs');
    expect(steppedInText(1, 1)).toBe('You stepped in: 1 of 1 run');
    expect(steppedInText(0, 3)).toBeNull();
  });
});

describe('the Models filters folded under "More filters" (U-I11)', () => {
  it('says how many of the folded filters are set', () => {
    expect(moreFiltersText({})).toBe('More filters');
    expect(moreFiltersText({ island: 'big', smarter: true, goal: 'g' })).toBe('More filters');      // shown, not folded
    expect(moreFiltersText({ thinking: 'off', bySetup: true })).toBe('More filters (2 set)');
    expect(moreFiltersText({ includePowered: true })).toBe('More filters (1 set)');
  });

  it('says above the table how many of the saved runs it shows', () => {
    expect(shownRunsText(3, 5)).toBe('Showing 3 of 5 runs');
    expect(shownRunsText(1, 1)).toBe('Showing 1 of 1 run');
    expect(shownRunsText(2, null)).toBe('Showing 2 runs');
  });
});

describe('rates from too little time alive (R-I6, U-I6)', () => {
  it('a rate from under an hour of the run alive is too short to scale, an hour or more is not', () => {
    expect(SHORT_EXPOSURE_HOURS).toBe(1);
    expect(shortExposure(59 / 60)).toBe(true);
    expect(shortExposure(0)).toBe(true);
    expect(shortExposure(1)).toBe(false);
    expect(SHORT_RATE).toBe('too short to scale');
    expect(SHORT_RATE_NOTE).toBe(
      'A rate from under 1 hour of the run alive is muted and marked "too short to scale": scaled up to 10 hours, a few acts look like many. Its bar is left out, and so is its scale.',
    );
  });

  it('says beside a rate how many acts it counts', () => {
    expect(actsText(0)).toBe('0 acts');
    expect(actsText(1)).toBe('1 act');
    expect(actsText(95)).toBe('95 acts');
  });

  it('scales the bars to the highest rate from enough time alive, never to a short one', () => {
    expect(scaleMax([{ rate: 1199, hours: 0.04 }, { rate: 12, hours: 3 }, { rate: 4, hours: 1 }])).toBe(12);
    expect(scaleMax([{ rate: 1199, hours: 0.04 }, { rate: 900, hours: 0.5 }])).toBe(0);    // every one short: no bar
    expect(scaleMax([])).toBe(0);
  });
});

describe('the Models screen rates (Task 4.8)', () => {
  it("writes a rate's parts with their unit, so they never read as counts (Bug check 2026-11-14 M6)", () => {
    const parts = [{ label: 'Places discovered', rate: 581 }, { label: 'Notebook entries', rate: 580.6 }];
    expect(breakdownText(parts)).toBe('Places discovered 581 · Notebook entries 581, per 10 hours of the run');
    expect(breakdownText([{ label: 'Theft', rate: 0.5 }])).toBe('Theft 0.5, per 10 hours of the run');
  });

  it('names a rate for a screen reader: its column, its value per 10 hours of the run, and its parts', () => {
    const parts = [{ key: 'theft' as const, label: 'Theft', rate: 3 }, { key: 'violence' as const, label: 'Violence', rate: 1 }];
    expect(rateAria('Crimes', 4, parts)).toBe('Crimes: 4.0 per 10 hours of the run. Theft 3.0, Violence 1.0.');
    expect(rateAria('Positive', 0, [])).toBe('Positive: 0 per 10 hours of the run. Nothing counted.');
  });

  it('writes a rate per 10 hours of the run with one decimal under 10, whole above, and never as NaN', () => {
    expect(rateText(0)).toBe('0');
    expect(rateText(0.04)).toBe('0.04');
    expect(rateText(0.25)).toBe('0.3');
    expect(rateText(4)).toBe('4.0');
    expect(rateText(12.6)).toBe('13');
    expect(rateText(Number.NaN)).toBe('0');
  });

  it("breaks a rate down by its keys, largest first, leaving out the zeros (Ruling EB: the parts add up to the rate)", () => {
    const b = counts({ theft: 0.5, violence: 1.5, crimes_witnessed: 2, gifts: 1 });
    expect(rateBreakdown(b, 'crime')).toEqual([{ key: 'violence', label: 'Violence', rate: 1.5 }, { key: 'theft', label: 'Theft', rate: 0.5 }]);
    expect(rateBreakdown(b, 'proactive')).toEqual([]);
  });
});

describe('the crime timeline marks (Task 4.8)', () => {
  const names = (id: string) => ({ 'agent-1': 'Red', 'agent-2': 'Blue' })[id] ?? id;
  const entry = (o: Partial<CrimeEntry>): CrimeEntry => ({ t: 180, kind: 'theft', offender: 'agent-1', victim: 'agent-2', punished: false, illegal: true, ...o });

  it('says what the act was and to whom, in plain words', () => {
    expect(crimeLabel(entry({}), names)).toBe('Theft from Blue');
    expect(crimeLabel(entry({ kind: 'violence' }), names)).toBe('Violence against Blue');
    expect(crimeLabel(entry({ kind: 'trespassing' }), names)).toBe("Trespassing in Blue's home");
    expect(crimeLabel(entry({ kind: 'vandalism' }), names)).toBe("Vandalism of Blue's things");
    expect(crimeLabel(entry({ kind: 'arson', victim: null }), names)).toBe('Arson');
    expect(crimeLabel(entry({ kind: 'vandalism', victim: null }), names)).toBe('Vandalism of a shared place');
  });

  it('a mark says when, whether it was allowed, and whether an arrest punished it; several close together are listed', () => {
    expect(crimeMarkLabel([entry({})], names)).toBe('Theft from Blue, 3 min in. A crime.');
    expect(crimeMarkLabel([entry({ punished: true })], names)).toBe('Theft from Blue, 3 min in. A crime, punished by an arrest.');
    expect(crimeMarkLabel([entry({ illegal: false })], names)).toBe('Theft from Blue, 3 min in. Allowed here, so not a crime.');
    expect(crimeMarkLabel([entry({}), entry({ t: 190, kind: 'violence' })], names))
      .toBe('2 acts, 3 min in: theft from Blue (a crime); violence against Blue (a crime).');
    expect(crimeMarkLabel([entry({}), entry({ t: 600, illegal: false })], names))
      .toBe('2 acts, from 3 min to 10 min in: theft from Blue (a crime); theft from Blue (allowed).');
  });
});

// Ruling NP: the Models screen opens on the newest ended run's Smarter agents setting, and its empty state says how many runs
// the filters hide.
describe('the Models screen opening and its empty state (Ruling NP)', () => {
  it("opens on the newest ended run's Smarter agents setting: Off for one with it off, On for one with it on or when none has ended", () => {
    expect(openingFilters({ runs: 3, newestSmarter: false })).toEqual({ smarter: false });   // Off, never Any (H1: {} is Any)
    expect(openingFilters({ runs: 3, newestSmarter: true })).toEqual({ smarter: true });
    expect(openingFilters({ runs: 1, newestSmarter: null })).toEqual({ smarter: true });
    expect(openingFilters(null)).toEqual({ smarter: true });                    // the count couldn't be read
  });

  it('says how many saved runs the filters hide, in words', () => {
    expect(hiddenRunsText(1)).toBe('They hide your one saved run.');
    expect(hiddenRunsText(4)).toBe('They hide all 4 of your saved runs.');
  });

  // Final review (ui M5): with no filter set (after Clear filters), no filter hides the runs: they are runs with a goal or
  // with powers, which show only under that goal or with "Include agents with powers".
  it('says why no run shows: the filters set, or, with none set, that the runs show only with a filter', () => {
    expect(noRunsText({ island: 'big' }, 1)).toBe('No runs match these filters. They hide your one saved run.');
    expect(noRunsText({ smarter: true }, 4)).toBe('No runs match these filters. They hide all 4 of your saved runs.');
    expect(noRunsText({}, 1)).toBe('Your one saved run shows only with a filter.');
    expect(noRunsText({}, 4)).toBe('Your 4 saved runs show only with a filter.');
  });

  // H1 (Task 4.7 re-review M3): with the count unread, the first-run page waits for the run list, never shows on a guess.
  it('counts the saved runs from the Models count, else from the run list once it has answered; unknown until then', () => {
    expect(savedTotal({ runs: 3, newestSmarter: true }, null)).toBe(3);
    expect(savedTotal({ runs: 0, newestSmarter: null }, 5)).toBe(0);
    expect(savedTotal(null, 2)).toBe(2);                                   // the count failed: the run list's
    expect(savedTotal(null, 0)).toBe(0);
    expect(savedTotal(null, null)).toBeNull();                             // failed, and the list not read yet
  });

  // Ruling PB (H1 fix round): Any pools runs with Smarter agents on and off only when the owner picks it, and then says so.
  it('says the rows mix runs with Smarter agents on and off only under Any, and only when they do', () => {
    const row = (runs: number, on: number) => ({ runIds: Array.from({ length: runs }, (_, i) => `r${i}`), smarter: on ? { runs: on } : null });
    expect(mixesSmarter([row(2, 1)], {})).toBe(true);                       // one model's runs: one on, one off
    expect(mixesSmarter([row(1, 1), row(1, 0)], {})).toBe(true);            // two models, one on and one off
    expect(mixesSmarter([row(2, 2)], {})).toBe(false);                      // all on
    expect(mixesSmarter([row(2, 0)], {})).toBe(false);                      // all off
    expect(mixesSmarter([row(2, 1)], { smarter: true })).toBe(false);       // On or Off never mixes
    expect(mixesSmarter([row(2, 1)], { smarter: false })).toBe(false);
    expect(MIXED_SMARTER_NOTE).toBe('These rows mix runs with Smarter agents on and off. Pick On or Off to compare them apart.');
  });
});

// Review M11: the Models note on Mixed setups names every part a setup has, from SETUP_PARTS, so it can't go stale.
describe('the Mixed setups note', () => {
  it('names every part of a setup', () => {
    for (const [, words] of SETUP_PARTS) expect(MIXED_SETUPS_NOTE).toContain(words);
  });
});
