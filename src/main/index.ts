import { app, BrowserWindow, Menu, Notification, powerSaveBlocker, safeStorage, shell, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXAMPLE_RUN_ID } from '../shared/example';
import type { LiveState } from '../shared/live';
import { guardWindow, isTrustedSender, type GuardedContents } from './appPage';
import { appMenu } from './menu';
import { readEnv } from './env';
import { gracefulQuit } from './quit';
import { createDispatch, createPushThrottle, registerIpc, SettingsStore, type Push } from './ipc';
import { KeyStore } from './keys';
import { prayerNotifier } from './notify';
import { loadOpenAIPrices, saveOpenAIPrices } from './prices';
import { RunManager } from './runs';
import { createTray, type AislandTray, type RunPhase } from './tray';

// Some networks take about 1 s to connect; Node gives up on each address after 0.25 s, so model calls failed at random.
setDefaultAutoSelectFamilyAttemptTimeout(3000);

const env = readEnv(process.env, app.isPackaged);
if (env.userData) app.setPath('userData', env.userData);
const devAllowed = env.e2e || !app.isPackaged;

let win: BrowserWindow | null = null;
let tray: AislandTray | null = null;
let runs: RunManager | null = null;
let blockerId: number | null = null;
let quitting = false;
let toldAboutTray = false;

const iconPath = (): string => join(app.getAppPath(), 'resources', 'icon.png');
/**
 * The example run (U-C2): installed as a real folder beside the app's archive (electron-builder's extraResources), and in
 * development and e2e builds read from resources/ in the project (this file is out/main/index.js there; the app's path is
 * not the project's when e2e launches that file directly).
 */
const exampleDir = (): string => (app.isPackaged ? join(process.resourcesPath, EXAMPLE_RUN_ID) : join(__dirname, '../../resources', EXAMPLE_RUN_ID));
const devServer = (): string | null => (process.env.ELECTRON_RENDERER_URL && !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : null);
const pageFile = (): string => join(__dirname, '../renderer/index.html');
/** The app's own page (final review I1): the dev server in development, the packaged index.html otherwise. */
const appPage = (): string => devServer() ?? pathToFileURL(pageFile()).href;

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    icon: iconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // e2e windows open behind whatever the owner is doing (Ruling ED); never hidden, so the island still draws.
  w.once('ready-to-show', () => (env.takeFocus ? w.show() : w.showInactive()));
  // With a run going, closing the window hides it to the tray; otherwise closing quits.
  w.on('close', (e) => {
    if (quitting || !runs?.active()) return;
    e.preventDefault();
    w.hide();
    if (!toldAboutTray) {
      toldAboutTray = true;
      new Notification({ title: 'AIsland', body: 'AIsland keeps running in the tray.' }).show();
    }
  });
  guardWindow(w.webContents as unknown as GuardedContents, appPage);   // only the app's own page (final review I1)
  w.on('closed', () => { if (win === w) win = null; });

  const dev = devServer();
  if (dev) void w.loadURL(dev);
  else void w.loadFile(pageFile());
  return w;
}

function showWindow(): void {
  if (!win || win.isDestroyed()) win = createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Keeps the computer awake while a run is running (not while it is paused, stopped or finished). */
function keepAwake(on: boolean): void {
  if (on && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && blockerId !== null) {
    if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
}

function onLive(s: LiveState): void {
  keepAwake(s.status === 'running');
  const phase: RunPhase = s.status === 'running' ? 'running' : s.status === 'paused' ? 'paused' : 'none';
  tray?.setPhase(phase);
}

function boot(): void {
  const userData = app.getPath('userData');
  const keys = new KeyStore(join(userData, 'keys.json'), safeStorage);
  const settings = new SettingsStore(join(userData, 'settings.json'));

  const send: Push = (channel, payload, runId) => {
    if (win && !win.isDestroyed()) win.webContents.send('aisland:push', channel, payload, runId);
  };
  const throttled = createPushThrottle(send);
  const push: Push = (channel, payload, runId) => {
    if (channel === 'live') onLive(payload as LiveState);
    throttled(channel, payload, runId);
  };

  const manager = new RunManager({
    root: join(userData, 'runs'), keys, settings: () => settings.get(), push,
    openaiPrices: () => loadOpenAIPrices(userData),
    simSpeed: env.simSpeed, allowFake: devAllowed, openPath: (p) => shell.openPath(p),
    trashItem: (p) => shell.trashItem(p),
    exampleDir: exampleDir(),
    onPrayer: prayerNotifier(() => win, Notification),       // a prayer while hidden in the tray: a gentle notification
  });
  runs = manager;

  registerIpc(
    ipcMain,
    createDispatch({
      keys, settings, runs: manager,
      openaiPrices: { get: () => loadOpenAIPrices(userData), set: (t) => saveOpenAIPrices(userData, t) },
      devProviders: () => (devAllowed ? ['fake'] : []),
      openExternal: (url) => shell.openExternal(url),
    }),
    // Only the app's window, and only while its frame shows the app's own page (final review I1).
    (e) => win !== null && !win.isDestroyed() && isTrustedSender(e as IpcMainInvokeEvent, win.webContents, appPage()),
  );

  const showIfReady = (): void => { if (app.isReady()) showWindow(); };
  app.on('second-instance', showIfReady);
  app.on('activate', showIfReady);
  const quitGracefully = gracefulQuit(() => manager.stopAll(), () => app.quit(), 5000);
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    if (!manager.isRunning()) return;
    // Quitting stops the run first, so a snapshot is on disk.
    e.preventDefault();
    void quitGracefully();
  });
  app.on('will-quit', () => { keepAwake(false); tray?.destroy(); tray = null; });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  void app.whenReady().then(() => {
    // The installed app has no menu bar on Windows, so no Reload and no DevTools; a Mac keeps its app and Edit menus for
    // its copy and paste keys (appMenu). Development builds keep Electron's default menu for its developer tools.
    if (app.isPackaged) {
      const menu = appMenu(process.platform);
      Menu.setApplicationMenu(menu ? Menu.buildFromTemplate(menu) : null);
    }
    try {
      manager.markCrashedRunsPaused();
    } catch (error) {
      console.error('Checking for interrupted runs failed:', error);   // the app still opens (review M3)
    }
    tray = createTray(iconPath(), {
      open: showWindow,
      togglePause: () => {
        const id = manager.active();
        if (!id) return;
        try {
          if (manager.isRunning()) manager.pause(id);
          else manager.resume(id);
        } catch (error) {
          console.error('Tray pause/resume failed:', error);
        }
      },
      quit: () => app.quit(),
    });
    win = createWindow();
  });
}

if (app.requestSingleInstanceLock()) boot();
else app.quit();
