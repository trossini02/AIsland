import { describe, expect, it } from 'vitest';
import { findLeaks, scrubText } from './scrub';

describe('viewer pack scrub', () => {
  it('replaces home folders as JSON text writes them, keys and e-mail addresses', () => {
    const raw = JSON.stringify({
      a: 'C:\\Users\\somebody\\AppData\\Roaming\\aisland\\runs\\x',
      b: '/Users/somebody/Library/x', c: '/home/somebody/.config/x',
      d: 'mail me at some.body@example.org', e: 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz', f: 'sk-or-v1-0123456789abcdef0123',
    });
    const out = scrubText(raw);
    expect(out).not.toMatch(/somebody|example.org|sk-ant|sk-or/);
    expect(JSON.parse(out).a).toBe('C:\\Users\\you\\AppData\\Roaming\\aisland\\runs\\x');
    expect(JSON.parse(out).b).toBe('/home/you/Library/x');
    expect(findLeaks(out)).toEqual([]);
  });

  it('finds what is left', () => {
    expect(findLeaks(JSON.stringify({ p: 'D:\\Users\\other\\x' }))).toContain('a local path');
    expect(findLeaks('write to a@b.org')).toContain('an e-mail address');
    expect(findLeaks('sk-proj-ABCDEFGHIJKLMNOPQRSTUV')).toContain('an API key');
    expect(findLeaks(JSON.stringify({ text: 'Red walked to the market and sold 3 fish.' }))).toEqual([]);
  });
});
