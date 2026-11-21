import { describe, expect, it } from 'vitest';
import { currentSection } from './ReportNav';

describe('the section being read (audit U-I1)', () => {
  const tops = [{ id: 'a', top: -400 }, { id: 'b', top: 60 }, { id: 'c', top: 500 }];
  it('is the last section whose title has passed the reading line', () => {
    expect(currentSection(tops, 120)).toBe('b');
    expect(currentSection(tops, 0)).toBe('a');
  });
  it('is the first before any title reaches the line, and none with no sections', () => {
    expect(currentSection([{ id: 'a', top: 300 }, { id: 'b', top: 900 }], 120)).toBe('a');
    expect(currentSection([], 120)).toBeNull();
  });
  it('is the last section once the page is scrolled to its end', () => {
    expect(currentSection(tops, 120, true)).toBe('c');
  });
});
