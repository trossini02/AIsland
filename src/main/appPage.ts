/**
 * The app's own page and who may speak for it (final review I1). The window may show only the app's page: the dev
 * server in development, the packaged index.html otherwise. A dropped file or any other address never replaces it, and
 * the main process answers only that page.
 */

const parse = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

/** A file address's path as Windows reads it: decoded, and in one case when `ignoreCase`. */
function filePath(u: URL, ignoreCase: boolean): string {
  let p: string;
  try {
    p = decodeURIComponent(u.pathname);
  } catch {
    p = u.pathname;
  }
  return ignoreCase ? p.toLowerCase() : p;
}

/**
 * Whether `url` is the app's own page `appUrl`. A file page is the same file whatever its query or hash (the world demo
 * opens with `?view=world-demo`); `ignoreCase` reads paths as Windows does. The dev server's page is any page it serves.
 */
export function isAppPage(url: string, appUrl: string, ignoreCase: boolean = process.platform === 'win32'): boolean {
  const u = parse(url);
  const app = parse(appUrl);
  if (!u || !app || u.protocol !== app.protocol) return false;
  if (app.protocol === 'file:') return u.host === app.host && filePath(u, ignoreCase) === filePath(app, ignoreCase);
  if (app.protocol === 'http:' || app.protocol === 'https:') return u.origin === app.origin;
  return false;
}

/** The part of an IPC event this check reads. */
interface SenderLike { sender?: unknown; senderFrame?: { url: string; parent?: unknown } | null }

/**
 * A call to the main process counts only from the app's window, from its top frame (one with no parent: never a frame
 * inside the page, re-review N4), while that frame still shows the app's own page.
 */
export function isTrustedSender(event: unknown, contents: unknown, appUrl: string): boolean {
  if (!event || !contents) return false;
  const e = event as SenderLike;
  const frame = e.senderFrame;
  return e.sender === contents && !!frame && frame.parent === null && typeof frame.url === 'string' && isAppPage(frame.url, appUrl);
}

/** The part of a window's webContents the guards use (Electron's own in the app, a stand-in in tests). */
export interface GuardedContents {
  on(event: 'will-attach-webview' | 'will-navigate' | 'will-redirect', listener: (e: { preventDefault(): void }, url: string) => void): unknown;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
}

/**
 * The window shows only the app's own page (final review I1): no new windows, no webviews, and no navigation or redirect
 * elsewhere, so a file dropped on the window or any other address never replaces the app. `appUrl` is read each time.
 */
export function guardWindow(contents: GuardedContents, appUrl: () => string): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', (e) => e.preventDefault());
  const stayHome = (e: { preventDefault(): void }, url: string): void => { if (!isAppPage(url, appUrl())) e.preventDefault(); };
  contents.on('will-navigate', stayHome);
  contents.on('will-redirect', stayHome);
}
