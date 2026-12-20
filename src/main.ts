import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, screen, session, shell, Tray } from 'electron';
import { autoUpdater } from 'electron-updater';
import { join } from 'node:path';
import { SITE, SITE_ORIGIN } from './config';
import { setDiscordEnabled, setDiscordNowPlaying, stopDiscord, type NowPlaying } from './rpc';
import { getSettings, saveSettings, type Settings } from './settings';

/**
 * Zonevra para Windows: abre la web de Zonevra en su propia ventana (siempre la versión más nueva)
 * y le suma lo que un navegador no puede: estado de Discord, bandeja del sistema, arrancar con Windows
 * y actualizaciones automáticas. Las teclas multimedia funcionan solas (la web ya usa Media Session).
 */
const ICON = join(__dirname, '..', 'build', 'icon.png');
const TRAY_ICON = join(__dirname, '..', 'build', 'tray.png');
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let now: NowPlaying | null = null;
const TITLEBAR_H = 40;
let awake = false;

app.setAppUserModelId('com.zonevra.desktop');
// Al pasar a la siguiente canción no hace falta tocar la pantalla (en el navegador sí)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Rendimiento: dibuja con la tarjeta gráfica (desplazamiento y animaciones más fluidos)
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
// Memoria: sin el proceso "de repuesto" que Chromium deja listo por si se abre otra pestaña (aquí nunca pasa)
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess');
// Una sola ventana: si se abre otra vez, se muestra la que ya está
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => show());

/* Sitios que pueden abrirse dentro de la app (inicio de sesión y pagos); el resto va al navegador */
const INSIDE = [/(^|\.)zonevra\.com$/i, /(^|\.)discord\.com$/i, /(^|\.)supabase\.co$/i, /(^|\.)paypal\.com$/i, /(^|\.)paypalobjects\.com$/i, /^accounts\.google\.com$/i, /(^|\.)twitch\.tv$/i, /(^|\.)spotify\.com$/i];
const isInside = (url: string) => {
  try {
    const u = new URL(url);
    if (u.origin === SITE_ORIGIN) return true;
    return u.protocol === 'https:' && INSIDE.some((re) => re.test(u.hostname));
  } catch { return false; }
};

function createWindow(hidden: boolean) {
  const s = getSettings();
  const area = screen.getPrimaryDisplay().workAreaSize;
  const b = s.bounds ?? { width: Math.min(1280, area.width), height: Math.min(800, area.height) };
  win = new BrowserWindow({
    width: b.width, height: b.height, x: b.x, y: b.y,
    minWidth: 380, minHeight: 560,
    show: false,
    title: 'Zonevra',
    icon: ICON,
    backgroundColor: '#05070d',
    autoHideMenuBar: true,
    // Ventana sin marco de Windows, como Spotify: la barra de arriba es la de Zonevra y los botones
    // de minimizar, maximizar y cerrar quedan encima (los colores los manda la web según el tema)
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#e8ecf8', height: TITLEBAR_H },
    paintWhenInitiallyHidden: !hidden,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // Guarda el código ya compilado de la web: abre y navega más rápido
      v8CacheOptions: 'bypassHeatCheck',
    },
  });
  if (s.bounds?.maximized) win.maximize();
  Menu.setApplicationMenu(null);

  // Se presenta como Chrome (algunos inicios de sesión no aceptan "Electron") y avisa que es la app de escritorio
  const ua = win.webContents.getUserAgent().replace(/\s(Electron|zonevra-desktop|Zonevra)\/\S+/gi, '');
  win.webContents.setUserAgent(`${ua} ZonevraDesktop/${app.getVersion()}`);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isInside(url) && !new URL(url).origin.startsWith(SITE_ORIGIN)) {
      // Ventanas de inicio de sesión o de PayPal: dentro de la app, como en el navegador
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 720, autoHideMenuBar: true, icon: ICON, parent: win ?? undefined } };
    }
    if (isInside(url)) { win?.loadURL(url); return { action: 'deny' }; }
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isInside(url)) { e.preventDefault(); void shell.openExternal(url); }
  });
  win.webContents.on('page-title-updated', (e) => { e.preventDefault(); });
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (!isMain || code === -3) return;
    // Sin internet: página simple con botón para reintentar
    void win?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(offline(url))}`);
  });

  win.once('ready-to-show', () => { if (!hidden) win?.show(); });
  // La web duerme sus animaciones mientras nadie ve la ventana (minimizada o en la bandeja)
  // Ventana minimizada o en la bandeja un rato: suelta las imágenes ya dibujadas y la memoria que la página no
  // está usando (lo mismo que hace Discord al cerrarse). Al volver se recarga lo necesario sin que se note.
  let trimT: NodeJS.Timeout | null = null;
  const visible = (v: boolean) => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('zv:visible', v);
    if (trimT) { clearTimeout(trimT); trimT = null; }
    if (!v) trimT = setTimeout(() => { if (win && !win.isDestroyed() && (!win.isVisible() || win.isMinimized())) trim(); }, 15_000);
  };
  win.on('minimize', () => visible(false));
  win.on('hide', () => visible(false));
  win.on('restore', () => visible(true));
  win.on('show', () => visible(!win?.isMinimized()));
  win.on('close', (e) => {
    rememberBounds();
    if (quitting || !getSettings().closeToTray) return;
    e.preventDefault();
    win?.hide();
    if (!getSettings().trayHintShown && Notification.isSupported()) {
      saveSettings({ trayHintShown: true });
      new Notification({ title: 'Zonevra sigue sonando', body: 'Está en la bandeja, junto al reloj. Para salir del todo, clic derecho en el ícono → Salir.', icon: ICON }).show();
    }
  });
  win.on('closed', () => { win = null; });
  void win.loadURL(SITE);
}

function trim() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('zv:trim');
  if (process.env.ZONEVRA_DEBUG) console.log('[zonevra] memoria liberada');
}

function offline(url: string) {
  return `<!doctype html><html lang="es"><meta charset="utf-8"><title>Zonevra</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#05070d;color:#e8ecf8;font:15px system-ui,sans-serif;text-align:center">
<div><h2 style="margin:0 0 8px">Sin conexión</h2><p style="opacity:.7;margin:0 0 18px">No pudimos abrir Zonevra. Revisa tu internet.</p>
<button onclick="location.href=${JSON.stringify(url && url.startsWith('http') ? url : SITE)}" style="background:#7c5cff;color:#fff;border:0;border-radius:10px;padding:10px 18px;font:inherit;cursor:pointer">Reintentar</button></div></body></html>`;
}

function rememberBounds() {
  if (!win || win.isMinimized()) return;
  const maximized = win.isMaximized();
  const b = maximized ? getSettings().bounds : win.getBounds();
  if (b) saveSettings({ bounds: { ...b, maximized } });
}

function show() {
  if (!win) { createWindow(false); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
const send = (cmd: 'toggle' | 'next' | 'prev') => win?.webContents.send('zv:command', cmd);

function updateTray() {
  if (!tray) return;
  const label = now ? `${now.title}${now.artist ? ` · ${now.artist}` : ''}` : 'Nada sonando';
  tray.setToolTip(now ? `Zonevra — ${label}`.slice(0, 127) : 'Zonevra');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: label.slice(0, 60), enabled: false },
    { type: 'separator' },
    { label: now?.playing ? 'Pausar' : 'Reproducir', click: () => send('toggle') },
    { label: 'Siguiente', click: () => send('next') },
    { label: 'Anterior', click: () => send('prev') },
    { type: 'separator' },
    { label: 'Abrir Zonevra', click: () => show() },
    { label: 'Abrir con Windows', type: 'checkbox', checked: getSettings().startup, click: (i) => applySetting('startup', i.checked) },
    { label: 'Salir', click: () => { quitting = true; app.quit(); } },
  ]));
}

function applySetting<K extends keyof Settings>(key: K, value: Settings[K]): Settings {
  const s = saveSettings({ [key]: value } as Partial<Settings>);
  if (key === 'startup') app.setLoginItemSettings({ openAtLogin: !!value, args: ['--hidden'] });
  if (key === 'discord') { setDiscordEnabled(!!value); if (value) setDiscordNowPlaying(now); }
  updateTray();
  return s;
}

/* ───────── Conexión con la web ───────── */
ipcMain.on('zv:version', (e) => { e.returnValue = app.getVersion(); });
ipcMain.handle('zv:settings:get', () => { const { startup, closeToTray, discord } = getSettings(); return { startup, closeToTray, discord }; });
ipcMain.handle('zv:settings:set', (_e, key: string, value: unknown) => {
  if (!['startup', 'closeToTray', 'discord'].includes(key) || typeof value !== 'boolean') { const { startup, closeToTray, discord } = getSettings(); return { startup, closeToTray, discord }; }
  const { startup, closeToTray, discord } = applySetting(key as 'startup' | 'closeToTray' | 'discord', value);
  return { startup, closeToTray, discord };
});
ipcMain.handle('zv:update:check', async () => {
  if (!app.isPackaged) return { ok: false, reason: 'dev' };
  try { const r = await autoUpdater.checkForUpdates(); return { ok: true, version: r?.updateInfo.version ?? app.getVersion() }; }
  catch (e) { return { ok: false, reason: (e as Error).message }; }
});
/* Ícono que eligió la persona en Ajustes (Premium). Solo PNG pequeño en data:, nada de rutas ni enlaces. */
ipcMain.on('zv:icon', (e, png: unknown) => {
  if (e.sender !== win?.webContents || !win) return;
  try {
    const okPng = typeof png === 'string' && png.length < 400_000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png);
    const img = okPng ? nativeImage.createFromDataURL(png as string) : null;
    if (img && !img.isEmpty()) {
      win.setIcon(img);
      tray?.setImage(img.resize({ width: 32, height: 32, quality: 'best' }));
    } else {
      win.setIcon(nativeImage.createFromPath(ICON));
      tray?.setImage(nativeImage.createFromPath(TRAY_ICON));
    }
  } catch { /* si el sistema no deja, se queda el de siempre */ }
});
ipcMain.on('zv:titlebar', (e, c: { color?: string; symbol?: string }) => {
  if (e.sender !== win?.webContents || !win) return;
  const ok = (x?: string) => typeof x === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d.,\s%]+\))$/i.test(x);
  try { win.setTitleBarOverlay({ color: ok(c?.color) ? c.color : '#00000000', symbolColor: ok(c?.symbol) ? c.symbol : '#e8ecf8', height: TITLEBAR_H }); } catch { /* sistema sin barra personalizada */ }
});
ipcMain.on('zv:now', (e, info: NowPlaying | null) => {
  if (e.sender !== win?.webContents) return;
  const ok = info && typeof info.title === 'string' && typeof info.playing === 'boolean';
  now = ok ? {
    title: String(info.title).slice(0, 200), artist: String(info.artist ?? '').slice(0, 200), album: info.album ? String(info.album).slice(0, 200) : null,
    cover: info.cover ? String(info.cover).slice(0, 500) : null, url: info.url ? String(info.url).slice(0, 500) : null,
    playing: info.playing, position: Number(info.position) || 0, duration: Number(info.duration) || 0,
  } : null;
  updateTray();
  // Con la ventana oculta, Chromium frena los temporizadores para ahorrar batería. Mientras suena música no se
  // frena (para que pase a la siguiente canción a tiempo); en pausa sí, y la app casi no gasta nada.
  const keepAwake = !!now?.playing;
  if (win && keepAwake !== awake) { awake = keepAwake; win.webContents.setBackgroundThrottling(!keepAwake); }
  if (process.env.ZONEVRA_DEBUG) console.log('[zonevra] suena:', now ? `${now.title} · ${now.artist} (${now.playing ? 'sonando' : 'pausa'}, ${Math.round(now.position)}/${Math.round(now.duration)} s)` : 'nada');
  if (getSettings().discord) setDiscordNowPlaying(now);
});

/* ───────── Actualizaciones ───────── */
function setupUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: `Zonevra ${info.version} lista`, body: 'Se instala al cerrar Zonevra. Toca aquí para reiniciar ahora.', icon: ICON });
    n.on('click', () => { quitting = true; autoUpdater.quitAndInstall(); });
    n.show();
  });
  const check = () => { autoUpdater.checkForUpdates().catch(() => {}); };
  check();
  setInterval(check, 6 * 3_600_000).unref();
}

app.whenReady().then(() => {
  // Permisos: notificaciones y reproducción automática sí; micrófono solo para la búsqueda por voz de Zonevra
  session.defaultSession.setPermissionRequestHandler((wc, perm, ok) => {
    const fromSite = (() => { try { return new URL(wc.getURL()).origin === SITE_ORIGIN; } catch { return false; } })();
    ok(fromSite && ['notifications', 'media', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  });
  const s = getSettings();
  app.setLoginItemSettings({ openAtLogin: s.startup, args: ['--hidden'] });
  createWindow(process.argv.includes('--hidden'));
  tray = new Tray(nativeImage.createFromPath(TRAY_ICON));
  tray.on('click', () => show());
  updateTray();
  setDiscordEnabled(s.discord);
  setupUpdates();
});
app.on('before-quit', () => { quitting = true; rememberBounds(); void stopDiscord(); });
app.on('window-all-closed', () => { if (quitting || !getSettings().closeToTray) app.quit(); });
