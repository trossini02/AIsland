/**
 * Test helper state (H1 fix round): ended after each test by the test setup file, so a runFor that its test left going (a
 * timeout) stops at its next step instead of ticking on in that file's process and slowing the tests after it.
 */
let epoch = 0;

/** Which test's runs are going now: runFor notes it when it starts and stops once it changes. */
export const testRunsEpoch = (): number => epoch;

/** The test is over: every runFor still going stops at its next step. */
export function endTestRuns(): void {
  epoch++;
}
