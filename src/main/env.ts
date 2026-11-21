/** Environment switches the main process honours (see globals: AISLAND_*). */
export interface AislandEnv {
  userData: string | null;
  e2e: boolean;
  simSpeed: number;
  /** False in e2e runs (Ruling ED): the window opens without taking focus. It is still shown, so the 3D draws. */
  takeFocus: boolean;
}

export function readEnv(env: NodeJS.ProcessEnv, isPackaged: boolean): AislandEnv {
  const e2e = env.AISLAND_E2E === '1';
  const speed = Number(env.AISLAND_SIM_SPEED);
  const allowed = e2e || !isPackaged;
  return {
    userData: env.AISLAND_USER_DATA || null,
    e2e,
    simSpeed: allowed && Number.isFinite(speed) && speed > 0 ? speed : 1,
    takeFocus: !e2e,
  };
}
