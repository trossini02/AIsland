import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', 'viewer/**/*.test.ts'],
    passWithNoTests: true,
    // Longer timeouts than Vitest's defaults (5 s per test, 10 s per hook), the same here and in CI: a few tests build
    // whole islands or long runs, and a busy machine or a hosted runner is slower than an idle desktop. Assertions about
    // speed live inside the tests and are unaffected. Files that set their own timeout (vi.setConfig) keep it.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // After each test, any run the test left going stops (src/run/testRuns.ts, H1 fix round).
    setupFiles: ['src/testSetup.ts'],
  },
});
