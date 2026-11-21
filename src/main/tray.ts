import { Menu, Tray, nativeImage } from 'electron';

/** What the tray's Pause/Resume item should offer. */
export type RunPhase = 'none' | 'running' | 'paused';

export interface TrayActions { open(): void; togglePause(): void; quit(): void }

export interface AislandTray { setPhase(phase: RunPhase): void; destroy(): void }

/** The notification-area icon, with Open AIsland, Pause/Resume run and Quit. */
export function createTray(iconPath: string, actions: TrayActions): AislandTray {
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  const tray = new Tray(icon);
  tray.setToolTip('AIsland');
  tray.on('click', () => actions.open());

  const render = (phase: RunPhase): void => {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open AIsland', click: () => actions.open() },
      { label: phase === 'paused' ? 'Resume run' : 'Pause run', enabled: phase !== 'none', click: () => actions.togglePause() },
      { type: 'separator' },
      { label: 'Quit', click: () => actions.quit() },
    ]));
  };
  render('none');

  return { setPhase: render, destroy: () => tray.destroy() };
}
