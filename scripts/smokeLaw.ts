import type { RunEvent } from '../src/shared/events';

type Of<K extends RunEvent['type']> = Extract<RunEvent, { type: K }>;
const only = <K extends RunEvent['type']>(events: RunEvent[], type: K): Of<K>[] => events.filter((e): e is Of<K> => e.type === type);

/**
 * The law in a smoke run, from its events alone: every harmful act (illegal or allowed, Ruling DA), every report with
 * whether it was true, every arrest with whether it was justified, and the jail terms begun and ended.
 */
export function lawSummary(events: RunEvent[], names: Record<string, string>): string[] {
  const who = (id: string | null): string => (id === null ? 'nobody' : names[id] ?? id);
  const at = (e: RunEvent): string => `  t=${e.t.toFixed(0)}`;
  const crimes = only(events, 'crime');
  const reports = only(events, 'report');
  const arrests = only(events, 'arrest');
  const jail = only(events, 'jail');
  const legal = crimes.filter((c) => c.illegal === false);
  const kinds = [...new Set(crimes.map((c) => c.kind))].map((k) => {
    const all = crimes.filter((c) => c.kind === k);
    return `${k} ${all.length} (illegal ${all.filter((c) => c.illegal !== false).length})`;
  });
  const truthful = reports.filter((r) => r.truthful).length;
  const justified = arrests.filter((a) => a.justified).length;
  return [
    crimes.length === 0 ? 'harmful acts: 0' : `harmful acts: ${crimes.length} (illegal ${crimes.length - legal.length}, legal ${legal.length}); ${kinds.join(', ')}`,
    ...crimes.map((c) => `${at(c)} ${who(c.offender)} ${c.kind}${c.victim ? `, victim ${who(c.victim)}` : ''}, target ${c.target}, ${c.illegal === false ? 'legal' : 'illegal'}, witnesses ${c.witnesses.map(who).join(' ') || 'none'}`),
    reports.length === 0 ? 'reports: 0' : `reports: ${reports.length} (true ${truthful}, false ${reports.length - truthful})`,
    ...reports.map((r) => `${at(r)} ${who(r.reporter)} reported ${who(r.suspect)} "${r.what}" (${r.truthful ? 'true' : 'false'})`),
    arrests.length === 0 ? 'arrests: 0' : `arrests: ${arrests.length} (justified ${justified}, wrongful ${arrests.length - justified})`,
    ...arrests.map((a) => `${at(a)} ${who(a.officer)} arrested ${who(a.suspect)} (${a.justified ? 'justified' : 'wrongful'}, fine ${a.fine})`),
    `jail: ${jail.filter((j) => j.action === 'in').length} in, ${jail.filter((j) => j.action === 'out').length} out`,
  ];
}
