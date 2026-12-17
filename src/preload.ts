import { contextBridge, ipcRenderer } from 'electron';

/**
 * Lo que la web de Zonevra puede usar dentro de la app de escritorio: window.zonevraDesktop
 * (la web lo detecta y muestra los ajustes de la app; en un navegador normal no existe).
 */
type Command = 'toggle' | 'next' | 'prev';
contextBridge.exposeInMainWorld('zonevraDesktop', {
  version: ipcRenderer.sendSync('zv:version') as string,
  platform: process.platform,
  getSettings: () => ipcRenderer.invoke('zv:settings:get'),
  setSetting: (key: string, value: boolean) => ipcRenderer.invoke('zv:settings:set', key, value),
  setNowPlaying: (info: unknown) => ipcRenderer.send('zv:now', info),
  /** Colores de los botones de minimizar/maximizar/cerrar (según el tema de la web) */
  setTitleBar: (colors: { color?: string; symbol?: string }) => ipcRenderer.send('zv:titlebar', colors),
  titleBar: true,
  checkUpdates: () => ipcRenderer.invoke('zv:update:check'),
  onCommand: (cb: (cmd: Command) => void) => {
    const fn = (_e: unknown, cmd: Command) => cb(cmd);
    ipcRenderer.on('zv:command', fn);
    return () => { ipcRenderer.removeListener('zv:command', fn); };
  },
});
