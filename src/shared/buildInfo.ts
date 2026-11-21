import { version } from '../../package.json';

/** The git commit the app was built from, baked in by electron.vite.config.ts (absent in tests and scripts). */
declare const __AISLAND_COMMIT__: string | undefined;

/** The app's version, from package.json (Line A1). */
export const APP_VERSION: string = version;

/**
 * The git commit the app was built from (Line A1), with "-dirty" when the build had uncommitted changes; "unknown" when
 * it was built outside a git checkout, or isn't a build at all (tests, scripts).
 */
export const GIT_COMMIT: string = typeof __AISLAND_COMMIT__ === 'string' && __AISLAND_COMMIT__ !== '' ? __AISLAND_COMMIT__ : 'unknown';
