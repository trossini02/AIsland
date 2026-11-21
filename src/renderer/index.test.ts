import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('English everywhere (spec 12.8)', () => {
  it('the page is declared English (a regression pin: already true before Task 7.8)', () => {
    expect(readFileSync(new URL('./index.html', import.meta.url), 'utf8')).toMatch(/<html lang="en">/);
  });
  it('the personal prompt box asks for English', () => {
    expect(readFileSync(new URL('./src/components/AgentSetupCard.tsx', import.meta.url), 'utf8')).toContain('Write it in English.');
  });
});
