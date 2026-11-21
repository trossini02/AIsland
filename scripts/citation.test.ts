import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Research audit R-I14: the software is citable. CITATION.cff (Citation File Format 1.2.0, which GitHub's "Cite this
 * repository" reads) names the author and the app's version; this keeps its version equal to package.json's, and checks
 * the public copy takes it and the methods page along.
 */
describe('CITATION.cff', () => {
  const cff = fs.readFileSync('CITATION.cff', 'utf8');
  const field = (name: string): string | undefined => new RegExp(`^${name}: *"?([^"\r\n]+)"?\s*$`, 'm').exec(cff)?.[1];
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string; license: string; author: string };

  it('is a CFF 1.2.0 file for the software, by its author', () => {
    expect(field('cff-version')).toBe('1.2.0');
    expect(field('type')).toBe('software');
    expect(field('title')).toBe('AIsland');
    expect(cff).toMatch(/^authors:\s*\r?\n\s+- name: "?trossini02"?\s*$/m);
  });

  it("has the app's version and licence", () => {
    expect(field('version')).toBe(pkg.version);
    expect(field('license')).toBe(pkg.license);
    // Review M10: a release date, so APA and BibTeX from it have a year (set again at the release).
    expect(field('date-released')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('goes into the public repository, with the methods page', () => {
    const allow = fs.readFileSync('scripts/public-allowlist.txt', 'utf8').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim());
    expect(allow).toContain('CITATION.cff');
    expect(allow).toContain('docs/methods.md');
  });
});
