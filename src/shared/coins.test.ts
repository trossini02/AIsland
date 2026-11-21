import { describe, expect, it } from 'vitest';
import { coinsText } from './coins';

describe('coinsText', () => {
  it('says "1 coin" and "N coins"', () => {
    expect([coinsText(1), coinsText(0), coinsText(15)]).toEqual(['1 coin', '0 coins', '15 coins']);
  });
});
