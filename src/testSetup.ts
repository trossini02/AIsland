import { afterEach } from 'vitest';
import { endTestRuns } from './run/testRuns';

// After every test, a runFor its test left going (it timed out) stops at its next step (H1 fix round; src/run/testRuns.ts).
afterEach(() => endTestRuns());
