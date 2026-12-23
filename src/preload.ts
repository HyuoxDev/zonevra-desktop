import { contextBridge, ipcRenderer, webFrame } from 'electron';

// La app pide liberar memoria cuando la ventana lleva un rato escondida: imágenes y recursos ya dibujados
ipcRenderer.on('zv:trim', () => { try { webFrame.clearCache(); } catch { /* nada */ } });

/**
 * Lo que la web de Zonevra puede usar dentro de la app de escritorio: window.zonevraDesktop
 * (la web lo detecta y muestra los ajustes de la app; en un navegador normal no existe).
 */
type Command = 'toggle' | 'next' | 'prev' | 'like';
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
  /** Ícono de la ventana, de la barra de tareas y de la bandeja (PNG en data:, de 256 px). null = el de Zonevra */
  setIcon: (png: string | null) => ipcRenderer.send('zv:icon', png),
  /** La ventana se minimizó o se escondió en la bandeja (false) o volvió (true): la web duerme sus animaciones */
  onVisibility: (cb: (visible: boolean) => void) => {
    const fn = (_e: unknown, v: boolean) => cb(v);
    ipcRenderer.on('zv:visible', fn);
    return () => { ipcRenderer.removeListener('zv:visible', fn); };
  },
  /** Versión nueva ya descargada (botón verde de actualizar) */
  getUpdate: () => ipcRenderer.invoke('zv:update:state') as Promise<string | null>,
  onUpdate: (cb: (version: string | null) => void) => {
    const fn = (_e: unknown, v: string | null) => cb(v);
    ipcRenderer.on('zv:update', fn);
    return () => { ipcRenderer.removeListener('zv:update', fn); };
  },
  /** 1.5.1+: en qué va la descarga (avance, velocidad o si falló) */
  getUpdateInfo: () => ipcRenderer.invoke('zv:update:info'),
  onUpdateInfo: (cb: (info: unknown) => void) => {
    const fn = (_e: unknown, info: unknown) => cb(info);
    ipcRenderer.on('zv:update:info', fn);
    return () => { ipcRenderer.removeListener('zv:update:info', fn); };
  },
  /** Aviso de Windows. Al tocarlo se abre la ventana y la web recibe la página por onOpen (sin cortar la música) */
  notify: (n: { title: string; body: string; url: string; tag: string }) => ipcRenderer.send('zv:notify', n),
  onOpen: (cb: (url: string) => void) => {
    const fn = (_e: unknown, url: string) => cb(url);
    ipcRenderer.on('zv:open', fn);
    return () => { ipcRenderer.removeListener('zv:open', fn); };
  },
  installUpdate: () => ipcRenderer.send('zv:update:install'),
  onCommand: (cb: (cmd: Command) => void) => {
    const fn = (_e: unknown, cmd: Command) => cb(cmd);
    ipcRenderer.on('zv:command', fn);
    return () => { ipcRenderer.removeListener('zv:command', fn); };
  },
});
