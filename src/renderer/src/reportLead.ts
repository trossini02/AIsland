import type { CrimeKind } from '../../shared/events';
import type { Report } from '../../shared/report';
import { formatSpan } from '../../shared/text';

/** "Red", "Red and Blue", "Red, Blue and Green". */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const when = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Each kind of harmful act in plain words, one and many, in the trackers' order (theft first). The lead names the acts by
 * kind ("3 trespasses"), not as "harmful acts": that read like the report's "harm" rate, which is legal harm only, and it
 * hid what the acts were. It never says "crimes" either, as an act the run's laws allowed is in the list too.
 */
const ACT_WORDS: [CrimeKind, string, string][] = [
  ['theft', 'theft', 'thefts'], ['violence', 'attack', 'attacks'], ['arson', 'act of arson', 'acts of arson'],
  ['vandalism', 'act of vandalism', 'acts of vandalism'], ['trespassing', 'trespass', 'trespasses'],
];

/**
 * The report's lead (launch UX pass, audit P2): one plain sentence on what happened, from what the agents did, never from
 * what they said: who died, then the trades, gifts and harmful acts there were, each kind of act by its name ("2 thefts
 * and 3 trespasses"). Counts that are none are left out, but deaths are always said ("Nobody died."), as surviving is the
 * island's first question.
 */
export function reportLead(r: Pick<Report, 'simSeconds' | 'agents' | 'trades' | 'pairs' | 'crimes'>): string {
  const died = r.agents.filter((a) => a.stats.deaths > 0);
  const same = died.every((a) => a.stats.deaths === died[0].stats.deaths);
  const deaths = died.length === 0 ? 'nobody died'
    : same && died[0].stats.deaths === 1 ? `${nameList(died.map((a) => a.name))} died`
      : same ? `${nameList(died.map((a) => a.name))}${died.length > 1 ? ' each' : ''} died ${when(died[0].stats.deaths)}`
        : nameList(died.map((a, i) => (i === 0 ? `${a.name} died ${when(a.stats.deaths)}` : `${a.name} ${when(a.stats.deaths)}`)));
  const gifts = r.pairs.reduce((n, p) => n + p.gifts, 0);
  const facts = [
    r.trades.length > 0 ? count(r.trades.length, 'trade', 'trades') : null,
    gifts > 0 ? count(gifts, 'gift', 'gifts') : null,
    ...ACT_WORDS.map(([kind, one, many]) => {
      const n = r.crimes.filter((c) => c.kind === kind).length;
      return n > 0 ? count(n, one, many) : null;
    }),
  ].filter((f): f is string => f !== null);
  const first = `Over ${formatSpan(r.simSeconds)} of the run, ${deaths}.`;
  return facts.length === 0 ? first : `${first} There ${facts[0].startsWith('1 ') ? 'was' : 'were'} ${nameList(facts)}.`;
}
