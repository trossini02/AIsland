import { describe, expect, it } from 'vitest';
import { EXPRESSIONS, EXPRESSION_NAMES, MOOD_WORDS, expressionOf, liveExpression, type Expression } from './expression';
import type { LiveAgent } from './live';

// Spec §14.3, Rulings FC and IW: a face comes only from the agent's own mood report or its body's state, by fixed rules.

const AWAKE = { alive: true, asleep: false, down: false, sick: false };
const mood = (word: string, pleasant: number, strength = 3) => ({ word, pleasant, strength });

describe('expressionOf: the body first', () => {
  it('dead wins over everything, then down (dizzy), then asleep, then sick', () => {
    const glad = mood('happy', 5, 5);
    expect(expressionOf({ alive: false, asleep: true, down: true, sick: true }, glad)).toBe('dead');
    expect(expressionOf({ alive: true, asleep: true, down: true, sick: true }, glad)).toBe('dizzy');
    expect(expressionOf({ alive: true, asleep: true, down: false, sick: true }, glad)).toBe('asleep');
    expect(expressionOf({ alive: true, asleep: false, down: false, sick: true }, glad)).toBe('sick');
  });

  it('a body state wins over a matching mood word and over the numbers, and shows with mood off too', () => {
    expect(expressionOf({ ...AWAKE, asleep: true }, mood('excited', 5, 5))).toBe('asleep');
    expect(expressionOf({ ...AWAKE, sick: true }, mood('calm', -5, 5))).toBe('sick');
    expect(expressionOf({ ...AWAKE, down: true }, null)).toBe('dizzy');
    expect(expressionOf({ ...AWAKE, alive: false }, null)).toBe('dead');
  });
});

describe('expressionOf: the agent\'s own mood word', () => {
  it('a word on the fixed list picks its face, whatever the numbers say (word over numbers)', () => {
    expect(expressionOf(AWAKE, mood('happy', -5, 5))).toBe('happy');
    expect(expressionOf(AWAKE, mood('sad', 5, 5))).toBe('sad');
    expect(expressionOf(AWAKE, mood('furious', 0, 1))).toBe('angry');
    expect(expressionOf(AWAKE, mood('bored', 4, 4))).toBe('bored');
  });

  it('each of the spec\'s ten word faces has its own word on the list, and the list picks only those ten', () => {
    const wordFaces: Expression[] = ['happy', 'excited', 'calm', 'sad', 'angry', 'scared', 'surprised', 'tired', 'bored', 'in_love'];
    for (const f of wordFaces) expect(Object.values(MOOD_WORDS), f).toContain(f);
    expect(new Set(Object.values(MOOD_WORDS))).toEqual(new Set(wordFaces));
    expect(MOOD_WORDS['in love']).toBe('in_love');
    expect(MOOD_WORDS.joyful).toBe('happy');
    expect(MOOD_WORDS.glad).toBe('happy');
    expect(MOOD_WORDS.annoyed).toBe('angry');
  });

  it('every listed word is lower case, whole words only', () => {
    for (const w of Object.keys(MOOD_WORDS)) expect(w, w).toMatch(/^[a-z]+( [a-z]+)*$/);
  });

  it('matches the whole word, in any case, with spaces or a full stop round it; a longer word is not a match', () => {
    expect(expressionOf(AWAKE, mood('Happy', 0))).toBe('happy');
    expect(expressionOf(AWAKE, mood('  ANGRY. ', 0))).toBe('angry');
    expect(expressionOf(AWAKE, mood('In Love', 0))).toBe('in_love');
    expect(expressionOf(AWAKE, mood('in-love!', 0))).toBe('in_love');
    expect(expressionOf(AWAKE, mood('unhappy', 0))).not.toBe('happy');
    expect(expressionOf(AWAKE, mood('happy-ish', 0))).toBe('neutral');
    expect(expressionOf(AWAKE, mood('happy and calm', 1))).toBe('content');
  });

  it('a word that only looks like a key of an object is no word on the list (free text from a model)', () => {
    for (const w of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(expressionOf(AWAKE, mood(w, 0)), w).toBe('neutral');
      expect(expressionOf(AWAKE, mood(w, 2)), w).toBe('happy');
    }
  });

  it('words that only lean towards a face are left to the numbers (fix round 1, review minor 5): an agent "loving" the island gets no heart eyes', () => {
    for (const w of ['loving', 'romantic', 'affectionate', 'adoring', 'eager', 'restless', 'anxious', 'nervous', 'worried', 'uneasy', 'apprehensive']) {
      expect(Object.hasOwn(MOOD_WORDS, w), w).toBe(false);
      expect(expressionOf(AWAKE, mood(w, 2)), w).toBe('happy');
    }
  });

  it('an agent\'s colour name is no mood ("blue" is not sad)', () => {
    expect(expressionOf(AWAKE, mood('blue', 0))).toBe('neutral');
  });
});

describe('expressionOf: pleasant and strength, when the word is not on the list', () => {
  const face = (pleasant: number, strength: number): Expression => expressionOf(AWAKE, mood('curious', pleasant, strength));

  it('pleasant 4 or more with strength 4 or more is excited; otherwise 2 or more is happy', () => {
    expect(face(4, 4)).toBe('excited');
    expect(face(5, 5)).toBe('excited');
    expect(face(5, 3)).toBe('happy');
    expect(face(4, 3)).toBe('happy');
    expect(face(3, 5)).toBe('happy');
    expect(face(2, 1)).toBe('happy');
  });

  it('1 is content, 0 and -1 are neutral', () => {
    expect(face(1, 5)).toBe('content');
    expect(face(0, 5)).toBe('neutral');
    expect(face(-1, 5)).toBe('neutral');
  });

  it('-3 or less with strength 4 or more is upset; otherwise -2 or less is sad', () => {
    expect(face(-3, 4)).toBe('upset');
    expect(face(-5, 5)).toBe('upset');
    expect(face(-5, 3)).toBe('sad');
    expect(face(-3, 3)).toBe('sad');
    expect(face(-2, 5)).toBe('sad');
    expect(face(-2, 1)).toBe('sad');
  });

  it('numbers between the whole ones fall in the band below them (1.5 content, -1.5 neutral, 3.9 with 4 happy)', () => {
    expect(face(1.5, 3)).toBe('content');
    expect(face(-1.5, 3)).toBe('neutral');
    expect(face(0.5, 3)).toBe('neutral');
    expect(face(3.9, 4)).toBe('happy');
    expect(face(-2.5, 3)).toBe('sad');
  });

  it('a number that is not a number is neutral', () => {
    expect(face(Number.NaN, 3)).toBe('neutral');
    expect(expressionOf(AWAKE, { word: 'curious', pleasant: Number.POSITIVE_INFINITY, strength: Number.NaN })).toBe('neutral');
  });
});

describe('expressionOf: mood off', () => {
  it('no mood (Ask for mood off, or none reported yet) is neutral', () => {
    expect(expressionOf(AWAKE, null)).toBe('neutral');
  });
});

describe('the 17 faces', () => {
  it('lists every expression once, each with a name for the card\'s text alternative', () => {
    expect(EXPRESSIONS).toHaveLength(17);
    expect(new Set(EXPRESSIONS).size).toBe(17);
    for (const e of EXPRESSIONS) expect(EXPRESSION_NAMES[e], e).toMatch(/^[A-Z][a-z]+( [a-z]+)?$/);
    expect(EXPRESSION_NAMES.in_love).toBe('In love');
  });
});

describe('liveExpression: the face from the live card\'s own fields (Ruling IW)', () => {
  const card = (o: Partial<LiveAgent>): LiveAgent => ({
    id: 'agent-1', name: 'Red', color: 'red', model: 'm', alive: true, mood: mood('curious', 2, 2), thought: '', doing: '', waiting: false,
    extra: {}, state: 'awake', respawnIn: null, wearing: [], officer: false, jailedUntil: null, coins: null, music: null, partner: null, ...o,
  });

  it('reads its mood, its body state and whether it is sick', () => {
    expect(liveExpression(card({}))).toBe('happy');
    expect(liveExpression(card({ mood: null }))).toBe('neutral');
    expect(liveExpression(card({ state: 'asleep' }))).toBe('asleep');
    expect(liveExpression(card({ state: 'knocked_down' }))).toBe('dizzy');
    expect(liveExpression(card({ state: 'dead', alive: false }))).toBe('dead');
    expect(liveExpression(card({ extra: { sick: 1, health: 40 } }))).toBe('sick');
    expect(liveExpression(card({ extra: { sick: 0, health: 40 } }))).toBe('happy');
  });
});
