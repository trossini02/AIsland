import { describe, expect, it } from 'vitest';
import { TOOL_CATALOGUE } from '../../shared/toolCatalogue';
import { TOOL_WORDS, actionWords, plainHighlight, toolWords } from './toolWords';

describe('plain words for the tools (audit P1-4)', () => {
  it('has words for every tool in the catalogue, in both forms', () => {
    for (const name of Object.keys(TOOL_CATALOGUE)) {
      const w = TOOL_WORDS[name];
      expect(w, name).toBeDefined();
      expect(w.now, name).toMatch(/^[a-z]/);
      expect(w.past, name).toMatch(/^[a-z]/);
      expect(`${w.now} ${w.past}`, name).not.toMatch(/_/);
    }
  });

  it('knows nothing of a name a model made up, nor of an object key like constructor', () => {
    expect(toolWords('fly')).toBeNull();
    expect(toolWords('constructor')).toBeNull();
    expect(toolWords('toString')).toBeNull();
    expect(toolWords('look_around')).toEqual(TOOL_WORDS.look_around);
  });

  it("reads an action line's tool and words: 'look_around: You see…' becomes 'looks around' and the rest", () => {
    expect(actionWords('look_around: You are standing on grass.')).toEqual({ tool: 'look_around', verb: 'looks around', rest: 'You are standing on grass.' });
    expect(actionWords('go_to: You arrived at the pond.')).toMatchObject({ verb: 'walks to', rest: 'You arrived at the pond.' });
  });

  it('leaves a line it cannot read, or a made-up tool, as it is (null)', () => {
    expect(actionWords('fly: There is no tool called fly.')).toBeNull();
    expect(actionWords('You arrived.')).toBeNull();
    expect(actionWords('Look_Around: x')).toBeNull();
  });

  it('turns a "First use of" highlight into plain words with the name, and drops the repeated detail', () => {
    const h = { title: 'First use of pick_up', detail: 'Green used pick_up for the first time.' };
    expect(plainHighlight(h)).toEqual({ title: 'First time Green picked something up', detail: '' });
    const spaced = { title: 'First use of offer_trade', detail: 'Mary Ann used offer_trade for the first time.' };
    expect(plainHighlight(spaced).title).toBe('First time Mary Ann offered a trade');
  });

  it('leaves every other highlight, and a made-up tool, exactly as it was', () => {
    const other = { title: "Red's first build", detail: 'Red placed a planks block.' };
    expect(plainHighlight(other)).toBe(other);
    const odd = { title: 'First use of fly', detail: 'Red used fly for the first time.' };
    expect(plainHighlight(odd)).toBe(odd);
  });
});
