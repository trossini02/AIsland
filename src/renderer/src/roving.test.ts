import { describe, expect, it } from 'vitest';
import { rovingIndex } from './roving';

describe('rovingIndex', () => {
  it('moves along a row of tabs with the left and right arrows, wrapping round, and to either end with Home and End', () => {
    expect(rovingIndex('ArrowRight', 0, 3, 'row')).toBe(1);
    expect(rovingIndex('ArrowRight', 2, 3, 'row')).toBe(0);
    expect(rovingIndex('ArrowLeft', 0, 3, 'row')).toBe(2);
    expect(rovingIndex('Home', 2, 3, 'row')).toBe(0);
    expect(rovingIndex('End', 0, 3, 'row')).toBe(2);
    expect(rovingIndex('ArrowDown', 0, 3, 'row')).toBe(-1);
  });

  it('moves along a column of lines with the up and down arrows, stopping at the ends, and Home and End', () => {
    expect(rovingIndex('ArrowDown', 0, 3, 'column')).toBe(1);
    expect(rovingIndex('ArrowDown', 2, 3, 'column')).toBe(2);
    expect(rovingIndex('ArrowUp', 0, 3, 'column')).toBe(0);
    expect(rovingIndex('ArrowUp', 2, 3, 'column')).toBe(1);
    expect(rovingIndex('Home', 2, 3, 'column')).toBe(0);
    expect(rovingIndex('End', 0, 3, 'column')).toBe(2);
    expect(rovingIndex('ArrowRight', 0, 3, 'column')).toBe(-1);
  });

  it('leaves every other key, and an empty list, alone', () => {
    expect(rovingIndex('Enter', 0, 3, 'row')).toBe(-1);
    expect(rovingIndex('a', 1, 3, 'column')).toBe(-1);
    expect(rovingIndex('ArrowDown', 0, 0, 'column')).toBe(-1);
  });
});
