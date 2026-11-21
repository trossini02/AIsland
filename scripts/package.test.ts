import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Task 8.2 review M3: the installer packs the app's runtime dependencies. React, React DOM and three are already inside the
 * built window's code (Vite bundles them), so as runtime dependencies they only added about 30 MB to the download. Only
 * what the main process loads at run time belongs there.
 */
describe('package.json', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };

  it('ships as runtime dependencies only what the main process loads', () => {
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@anthropic-ai/sdk', 'openai']);
  });

  it('still builds the window with React, React DOM and three', () => {
    for (const name of ['react', 'react-dom', 'three']) expect(pkg.devDependencies[name], name).toBeDefined();
  });
});
