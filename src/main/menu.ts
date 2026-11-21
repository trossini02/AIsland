import type { MenuItemConstructorOptions } from 'electron';

/**
 * The installed app's menu (Task 8.2 review M1): none on Windows and Linux, so no Reload and no developer tools, while
 * Chromium handles copy and paste in text boxes itself. A Mac gets its copy, paste and quit keys from the app and Edit
 * menus' roles, so it keeps just those two. The Mac build is untested: it needs a Mac.
 */
export function appMenu(platform: NodeJS.Platform): MenuItemConstructorOptions[] | null {
  return platform === 'darwin' ? [{ role: 'appMenu' }, { role: 'editMenu' }] : null;
}
