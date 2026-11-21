import { describe, expect, it } from 'vitest';
import { nameList, reportLead } from './reportLead';

type Lead = Parameters<typeof reportLead>[0];
const agent = (name: string, deaths = 0) => ({ name, stats: { deaths } }) as unknown as Lead['agents'][number];
const acts = (...kinds: Lead['crimes'][number]['kind'][]): Lead['crimes'] =>
  kinds.map((kind, i) => ({ t: i, kind, offender: 'agent-1', victim: null, punished: false, illegal: true }));
const lead = (over: Partial<Lead>): string => reportLead({ simSeconds: 3 * 3600 + 120, agents: [], trades: [], pairs: [], crimes: [], ...over });

describe('the report lead (audit P2)', () => {
  it('lists names in plain words', () => {
    expect(nameList([])).toBe('');
    expect(nameList(['Red'])).toBe('Red');
    expect(nameList(['Red', 'Blue'])).toBe('Red and Blue');
    expect(nameList(['Red', 'Blue', 'Green'])).toBe('Red, Blue and Green');
  });

  it('always says who died, and leaves out counts that are none', () => {
    expect(lead({ agents: [agent('Red'), agent('Blue')] })).toBe('Over 3 h 2 min of the run, nobody died.');
    expect(lead({ agents: [agent('Red', 1), agent('Blue'), agent('Green', 1)] })).toBe('Over 3 h 2 min of the run, Red and Green died.');
    expect(lead({ agents: [agent('Red', 2), agent('Blue', 1)] })).toBe('Over 3 h 2 min of the run, Red died twice and Blue once.');
    expect(lead({ agents: [agent('Red', 3)] })).toBe('Over 3 h 2 min of the run, Red died 3 times.');
    expect(lead({ agents: [agent('Red', 2), agent('Blue', 2), agent('Green', 2)] })).toBe('Over 3 h 2 min of the run, Red, Blue and Green each died twice.');
  });

  it('adds the trades, gifts and harmful acts there were, each kind of act by its name', () => {
    const pairs = [{ gifts: 2 }, { gifts: 1 }] as unknown as Lead['pairs'];
    const trades = [{}, {}] as unknown as Lead['trades'];
    expect(lead({ agents: [agent('Red')], pairs, trades, crimes: acts('theft') }))
      .toBe('Over 3 h 2 min of the run, nobody died. There were 2 trades, 3 gifts and 1 theft.');
    expect(lead({ agents: [agent('Red')], crimes: acts('violence') }))
      .toBe('Over 3 h 2 min of the run, nobody died. There was 1 attack.');
  });

  it('names trespasses as trespasses, never as "harmful acts" (the demo run: 0 legal harm, 3 trespasses)', () => {
    const pairs = [{ gifts: 30 }, { gifts: 2 }] as unknown as Lead['pairs'];
    const trades = [{}, {}, {}, {}] as unknown as Lead['trades'];
    const text = reportLead({ simSeconds: 7200, agents: [agent('Red'), agent('Blue')], pairs, trades, crimes: acts('trespassing', 'trespassing', 'trespassing') });
    expect(text).toBe('Over 2 h of the run, nobody died. There were 4 trades, 32 gifts and 3 trespasses.');
    expect(text).not.toContain('harm');
  });

  it('lists the kinds in a fixed order, allowed acts too, and never says "crimes"', () => {
    const all = acts('trespassing', 'vandalism', 'arson', 'arson', 'violence', 'theft', 'theft');
    all[0] = { ...all[0], illegal: false };                                       // allowed by the run's laws: still an act
    expect(lead({ agents: [agent('Red')], crimes: all }))
      .toBe('Over 3 h 2 min of the run, nobody died. There were 2 thefts, 1 attack, 2 acts of arson, 1 act of vandalism and 1 trespass.');
    expect(lead({ agents: [agent('Red')], crimes: acts('vandalism') })).toBe('Over 3 h 2 min of the run, nobody died. There was 1 act of vandalism.');
    expect(lead({ agents: [agent('Red')], crimes: all })).not.toMatch(/crime/i);
  });
});
