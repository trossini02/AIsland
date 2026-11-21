import { describe, expect, it } from 'vitest';
import { readEnv } from './env';

describe('readEnv', () => {
  it('opens the window without taking focus only in e2e runs (Ruling ED), never hidden', () => {
    expect(readEnv({ AISLAND_E2E: '1' }, true).takeFocus).toBe(false);
    expect(readEnv({}, false).takeFocus).toBe(true);
    expect(readEnv({}, true).takeFocus).toBe(true);
  });

  it('honours the sim speed only in dev and e2e builds', () => {
    expect(readEnv({ AISLAND_SIM_SPEED: '50' }, false).simSpeed).toBe(50);
    expect(readEnv({ AISLAND_SIM_SPEED: '50' }, true).simSpeed).toBe(1);
    expect(readEnv({ AISLAND_SIM_SPEED: '50', AISLAND_E2E: '1' }, true).simSpeed).toBe(50);
  });
});
