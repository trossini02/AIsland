import { describe, expect, it } from 'vitest';
import { cleanText, oneLine } from './text';
import { cleanQuestion } from './config';
import { cleanOwnerText } from '../sim/owner';
import { oneLine as simOneLine } from '../sim/text';

describe('the one cleaning of untrusted words (review M4)', () => {
  it('puts text on one line, drops control characters without joining words, makes " into \' and cuts it to a length', () => {
    expect(oneLine('  a\n\tb   c ')).toBe('a b c');
    expect(cleanText('  Hi\nthere "you"\u0007! ', 300)).toBe("Hi there 'you'!");
    expect(cleanText('x'.repeat(10), 4)).toBe('xxxx');
    expect(cleanText('ab   ', 3)).toBe('ab');
  });

  it('is the one the owner\'s messages and the owner\'s interview questions both use', () => {
    const raw = '  Who was\r\nyour "favourite"\u0085 friend?  ';
    expect(cleanQuestion(raw)).toBe(cleanText(raw, 200));
    expect(cleanOwnerText(raw)).toBe(cleanText(raw, 300));
    expect(cleanQuestion(raw)).toBe(cleanOwnerText(raw));
    expect(simOneLine).toBe(oneLine);
  });
});
