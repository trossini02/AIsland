import { describe, expect, it } from 'vitest';
import { guardWindow, isAppPage, isTrustedSender, type GuardedContents } from './appPage';

const PAGE = 'file:///C:/Program%20Files/AIsland/resources/app.asar/out/renderer/index.html';
const DEV = 'http://localhost:5173';

describe('isAppPage (final review I1)', () => {
  it('is the packaged page itself, whatever its query or hash (the world demo opens with ?view=world-demo)', () => {
    expect(isAppPage(PAGE, PAGE)).toBe(true);
    expect(isAppPage(`${PAGE}?view=world-demo&lineup=wave#top`, PAGE)).toBe(true);
  });

  it('reads a Windows path the way Windows does: drive letter and case, and percent-encoding', () => {
    expect(isAppPage('file:///c:/program files/aisland/resources/app.asar/out/renderer/INDEX.html', PAGE, true)).toBe(true);
    expect(isAppPage('file:///c:/program files/aisland/resources/app.asar/out/renderer/INDEX.html', PAGE, false)).toBe(false);
  });

  it('is never another file, a dropped picture, a web page or something that is no address', () => {
    expect(isAppPage('file:///C:/Users/me/Pictures/cat.png', PAGE)).toBe(false);
    expect(isAppPage('file:///C:/Users/me/Desktop/page.html', PAGE)).toBe(false);
    expect(isAppPage('file:///C:/Program%20Files/AIsland/resources/app.asar/out/renderer/other.html', PAGE)).toBe(false);
    expect(isAppPage('https://example.com/', PAGE)).toBe(false);
    expect(isAppPage('data:text/html,<p>hi</p>', PAGE)).toBe(false);
    expect(isAppPage('javascript:alert(1)', PAGE)).toBe(false);
    expect(isAppPage('not an address', PAGE)).toBe(false);
    expect(isAppPage('', PAGE)).toBe(false);
  });

  it('in development is any page of the dev server, and nothing else', () => {
    expect(isAppPage(`${DEV}/`, DEV)).toBe(true);
    expect(isAppPage(`${DEV}/?view=world-demo`, DEV)).toBe(true);
    expect(isAppPage('http://localhost:5174/', DEV)).toBe(false);
    expect(isAppPage('file:///C:/Users/me/Pictures/cat.png', DEV)).toBe(false);
  });
});

describe('isTrustedSender (final review I1)', () => {
  const contents = { id: 1 };
  it('trusts only the page of the window itself, from its own frame', () => {
    expect(isTrustedSender({ sender: contents, senderFrame: { url: PAGE, parent: null } }, contents, PAGE)).toBe(true);
    expect(isTrustedSender({ sender: contents, senderFrame: { url: `${PAGE}?view=world-demo`, parent: null } }, contents, PAGE)).toBe(true);
  });

  it('refuses another window, a frame that is gone, and a page that is not the app', () => {
    expect(isTrustedSender({ sender: { id: 2 }, senderFrame: { url: PAGE, parent: null } }, contents, PAGE)).toBe(false);
    expect(isTrustedSender({ sender: contents, senderFrame: null }, contents, PAGE)).toBe(false);
    expect(isTrustedSender({ sender: contents }, contents, PAGE)).toBe(false);
    expect(isTrustedSender({ sender: contents, senderFrame: { url: 'file:///C:/Users/me/Desktop/page.html', parent: null } }, contents, PAGE)).toBe(false);
    expect(isTrustedSender(null, contents, PAGE)).toBe(false);
    // A frame inside the window's page, even one showing the app's own page, is not the window's own frame (re-review N4).
    expect(isTrustedSender({ sender: contents, senderFrame: { url: PAGE, parent: { url: PAGE } } }, contents, PAGE)).toBe(false);
    expect(isTrustedSender({ sender: contents, senderFrame: { url: PAGE, parent: null } }, null, PAGE)).toBe(false);
  });
});

describe('guardWindow: what the window may open (final review I1, review N9)', () => {
  type Handler = (e: { preventDefault(): void; defaultPrevented?: boolean }, url?: string) => void;
  function fakeContents() {
    const on = new Map<string, Handler>();
    let openHandler: ((d: { url: string }) => { action: string }) | null = null;
    const contents = {
      on: (event: string, h: Handler) => { on.set(event, h); },
      setWindowOpenHandler: (h: (d: { url: string }) => { action: string }) => { openHandler = h; },
    };
    const fire = (event: string, url?: string): boolean => {
      let prevented = false;
      on.get(event)!({ preventDefault: () => { prevented = true; } }, url);
      return prevented;
    };
    return { contents, fire, open: (url: string) => openHandler!({ url }), events: () => [...on.keys()].sort() };
  }

  it('refuses a webview, any new window, and a navigation or redirect away from the app page', () => {
    const w = fakeContents();
    guardWindow(w.contents as unknown as GuardedContents, () => PAGE);
    expect(w.events()).toEqual(['will-attach-webview', 'will-navigate', 'will-redirect']);
    expect(w.fire('will-attach-webview')).toBe(true);
    expect(w.open('https://example.com/')).toEqual({ action: 'deny' });
    expect(w.open(PAGE)).toEqual({ action: 'deny' });
    expect(w.fire('will-redirect', 'https://example.com/')).toBe(true);
    expect(w.fire('will-redirect', `${PAGE}?view=world-demo`)).toBe(false);
    expect(w.fire('will-navigate', 'file:///C:/Users/me/Desktop/page.html')).toBe(true);
    expect(w.fire('will-navigate', PAGE)).toBe(false);
  });
});
