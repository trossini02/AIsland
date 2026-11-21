import { describe, expect, it } from 'vitest';
import { CLASSIC_SOUL } from '../../shared/config';
import { TOOL_CATALOGUE } from '../../shared/toolCatalogue';
import { PERSONALITIES, ownWords, personalityOf, pickPersonality } from './personalities';

// Task 4.11 (Ruling LI P13): ready-made "About you" texts the setup's select fills the personal prompt with. Renderer only:
// the run gets the prompt's words, as if the owner had typed them.

const text = (id: string): string => PERSONALITIES.find((p) => p.id === id)!.text;

describe('ready-made personalities (Task 4.11)', () => {
  it('six entries, ids unique, each text under 300 characters, none naming a tool', () => {
    expect(PERSONALITIES).toEqual([
      { id: 'curious', label: 'Curious', text: 'You are curious and restless. You like exploring, trying things out and finding out how things work.' },
      { id: 'warm', label: 'Warm', text: 'You are warm and easy to talk to. You enjoy company, and you like sharing what you have.' },
      { id: 'maker', label: 'Maker', text: 'You are practical and patient. You like making and building things, and doing them well.' },
      { id: 'dreamer', label: 'Dreamer', text: 'You are dreamy and imaginative. You notice beauty, and you like making things that are nice to look at or listen to.' },
      { id: 'trader', label: 'Trader', text: 'You are shrewd and ambitious. You like a good deal, and you like to have more than you need.' },
      { id: 'loner', label: 'Loner', text: 'You are quiet and independent. You like your own space, and you are slow to trust others.' },
    ]);
    expect(new Set(PERSONALITIES.map((p) => p.id)).size).toBe(6);
    expect(new Set(PERSONALITIES.map((p) => p.label)).size).toBe(6);
    for (const p of PERSONALITIES) expect([...p.text].length, p.id).toBeLessThan(300);
    // A tool is named by its name (Ruling GB): no tool name with an underscore anywhere, and a one-word tool name only as
    // the plain verb a sentence needs (Ruling GC), here "listen to" in the Dreamer's binding words.
    const PLAIN_VERBS = ['listen'];
    for (const p of PERSONALITIES) {
      const words = new Set(p.text.toLowerCase().match(/[a-z_]+/g));
      for (const name of Object.keys(TOOL_CATALOGUE)) {
        if (name.includes('_')) expect(p.text.toLowerCase(), `${p.id} names ${name}`).not.toContain(name);
        else if (!PLAIN_VERBS.includes(name)) expect(words.has(name), `${p.id} names ${name}`).toBe(false);
      }
    }
  });

  it('the select shows the one whose text the prompt is, else None', () => {
    expect(personalityOf(text('warm'))?.id).toBe('warm');
    expect(personalityOf(`${text('warm')} `)).toBeNull();          // the same words and more: the owner's own
    expect(personalityOf('')).toBeNull();
    expect(personalityOf(CLASSIC_SOUL)).toBeNull();
  });

  it("picking one sets the prompt to its text; words of the owner's own it replaces come back with Undo", () => {
    expect(pickPersonality('', 'warm', null)).toEqual({ prompt: text('warm'), undo: null });             // nothing to bring back
    expect(pickPersonality(CLASSIC_SOUL, 'warm', null)).toEqual({ prompt: text('warm'), undo: null });   // filled in, not written
    expect(pickPersonality('  ', 'warm', null)).toEqual({ prompt: text('warm'), undo: null });
    expect(pickPersonality(text('maker'), 'warm', null)).toEqual({ prompt: text('warm'), undo: null });  // a ready-made one: pick it again
    const own = pickPersonality('You love boats.', 'warm', null);
    expect(own).toEqual({ prompt: text('warm'), undo: { words: 'You love boats.', picked: text('warm') } });
    // Another pick while its Undo is offered: Undo still brings back the owner's words.
    expect(pickPersonality(own.prompt, 'loner', own.undo)).toEqual({ prompt: text('loner'), undo: { words: 'You love boats.', picked: text('loner') } });
    // An Undo whose pick was since typed over is gone: the typed words are the ones to bring back now.
    expect(pickPersonality('You love fish.', 'maker', own.undo)).toEqual({ prompt: text('maker'), undo: { words: 'You love fish.', picked: text('maker') } });
  });

  it('None empties a ready-made prompt, and leaves the owner\'s own words as they are', () => {
    expect(pickPersonality(text('trader'), null, null)).toEqual({ prompt: '', undo: null });
    expect(pickPersonality('You love boats.', null, null)).toEqual({ prompt: 'You love boats.', undo: null });
    expect(pickPersonality('', null, null)).toEqual({ prompt: '', undo: null });
    const own = pickPersonality('You love boats.', 'warm', null);
    expect(pickPersonality(own.prompt, null, own.undo)).toEqual({ prompt: '', undo: { words: 'You love boats.', picked: '' } });
  });

  it("the owner's own words: any prompt with words that isn't a ready-made one or the Classic soul", () => {
    expect(ownWords('You love boats.')).toBe(true);
    expect(ownWords('')).toBe(false);
    expect(ownWords(' \n')).toBe(false);
    expect(ownWords(CLASSIC_SOUL)).toBe(false);
    for (const p of PERSONALITIES) expect(ownWords(p.text), p.id).toBe(false);
  });
});

describe("the setup card's Remove asks only for the owner's own words (Task 4.11 fix 1)", () => {
  it("a ready-made text or the Classic soul is not the owner's words", () => {
    expect(ownWords(text("warm"))).toBe(false);
    expect(ownWords(CLASSIC_SOUL)).toBe(false);
    expect(ownWords("  ")).toBe(false);
    expect(ownWords("Be kind.")).toBe(true);
  });
});
