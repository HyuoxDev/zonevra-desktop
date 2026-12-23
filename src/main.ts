import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, screen, session, shell, Tray } from 'electron';
import { autoUpdater, CancellationToken } from 'electron-updater';
import { appendFileSync, existsSync, rmSync, statSync } from 'node:fs';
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
/** Versión nueva ya descargada (se muestra el botón verde en la barra de Zonevra) */
let updateReady: string | null = null;
/** En qué va la actualización, para que la web muestre el avance o el error */
type UpdateInfo = { state: 'idle' | 'downloading' | 'ready' | 'error'; version: string | null; percent: number; speed: number };
let updateInfo: UpdateInfo = { state: 'idle', version: null, percent: 0, speed: 0 };
const THUMB = (n: string) => nativeImage.createFromPath(join(__dirname, '..', 'build', 'thumb', `${n}.png`));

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

  win.once('ready-to-show', () => { if (!hidden) win?.show(); updateThumbar(true); });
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
  win.on('show', () => { visible(!win?.isMinimized()); updateThumbar(true); });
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
const send = (cmd: 'toggle' | 'next' | 'prev' | 'like') => win?.webContents.send('zv:command', cmd);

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
    ...(updateReady ? [{ label: `Actualizar a la ${updateReady}`, click: () => installUpdate() }] : []),
    { label: 'Abrir con Windows', type: 'checkbox', checked: getSettings().startup, click: (i) => applySetting('startup', i.checked) },
    { label: 'Salir', click: () => { quitting = true; app.quit(); } },
  ]));
}

/* Botones en la miniatura de la barra de tareas (al pasar el cursor por el ícono, como Spotify):
   Me gusta, Anterior, Reproducir/Pausar y Siguiente */
let thumbKey = '';
function updateThumbar(force = false) {
  if (!win || win.isDestroyed() || process.platform !== 'win32') return;
  const key = now ? `${now.playing}|${now.liked}|${now.canLike}` : 'none';
  if (!force && key === thumbKey) return;
  thumbKey = key;
  const has = !!now;
  const buttons: Electron.ThumbarButton[] = [];
  if (now?.canLike) buttons.push({ tooltip: now.liked ? 'Quitar de Me gusta' : 'Me gusta', icon: THUMB(now.liked ? 'liked' : 'like'), click: () => send('like') });
  buttons.push(
    { tooltip: 'Anterior', icon: THUMB('prev'), click: () => send('prev'), flags: has ? [] : ['disabled'] },
    { tooltip: now?.playing ? 'Pausar' : 'Reproducir', icon: THUMB(now?.playing ? 'pause' : 'play'), click: () => send('toggle'), flags: has ? [] : ['disabled'] },
    { tooltip: 'Siguiente', icon: THUMB('next'), click: () => send('next'), flags: has ? [] : ['disabled'] },
  );
  try { win.setThumbarButtons(buttons); } catch { /* la ventana todavía no está lista: se vuelve a intentar al mostrarse */ }
}

/* ───────── Actualizar como Discord: botón verde → "Actualizando Zonevra" → se instala sola y se abre ───────── */
function updatingWindow() {
  let logo = '';
  try { logo = nativeImage.createFromPath(ICON).resize({ width: 96, height: 96, quality: 'best' }).toDataURL(); } catch { /* sin logo */ }
  const v = updateReady ?? '';
  const html = `<!doctype html><html lang="es"><meta charset="utf-8"><title>Actualizando Zonevra</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:#05070d;color:#e8ecf8;font:14px "Segoe UI Variable","Segoe UI",system-ui,sans-serif;user-select:none;-webkit-app-region:drag}
body{display:grid;place-items:center;background:radial-gradient(ellipse 70% 60% at 25% 20%,rgba(0,233,255,.18),transparent 70%),radial-gradient(ellipse 70% 70% at 80% 85%,rgba(154,43,255,.25),transparent 70%),#05070d}
.c{display:grid;justify-items:center;gap:10px;text-align:center}
img{width:84px;height:84px;filter:drop-shadow(0 10px 28px rgba(78,91,255,.55));animation:b 1.6s ease-in-out infinite}
h1{margin:6px 0 0;font-size:18px;font-weight:700}p{margin:0;opacity:.65;font-size:13px}
.bar{width:220px;height:4px;border-radius:4px;background:rgba(255,255,255,.1);overflow:hidden;margin-top:8px}
.bar i{display:block;width:35%;height:100%;border-radius:4px;background:linear-gradient(90deg,#00e9ff,#4e5bff,#9a2bff);animation:s 1.1s ease-in-out infinite}
@keyframes s{0%{transform:translateX(-110%)}100%{transform:translateX(320%)}}@keyframes b{50%{transform:scale(1.05)}}</style>
<body><div class="c">${logo ? `<img src="${logo}" alt="">` : ''}<h1>Actualizando Zonevra${v ? ' ' + v : ''}</h1><p>Se abre sola en unos segundos</p><div class="bar"><i></i></div></div></body></html>`;
  const w = new BrowserWindow({ width: 380, height: 300, frame: false, resizable: false, center: true, alwaysOnTop: true, show: false, backgroundColor: '#05070d', icon: ICON, skipTaskbar: false, title: 'Actualizando Zonevra', webPreferences: { sandbox: true, contextIsolation: true } });
  w.once('ready-to-show', () => w.show());
  void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return w;
}
function installUpdate() {
  if (!updateReady || !app.isPackaged) return;
  updatingWindow();
  win?.hide();
  void stopDiscord();
  // Un momento para que se vea la ventana de "Actualizando"; luego se instala sin ventanas y se vuelve a abrir sola
  setTimeout(() => { quitting = true; autoUpdater.quitAndInstall(true, true); }, 1200);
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
ipcMain.handle('zv:update:state', () => updateReady);
ipcMain.on('zv:update:install', (e) => { if (e.sender === win?.webContents) installUpdate(); });
ipcMain.handle('zv:update:info', () => updateInfo);
ipcMain.handle('zv:update:check', async () => {
  if (!app.isPackaged) return { ok: false, reason: 'dev' };
  try { return { ok: true, version: await checkUpdate() }; }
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
    liked: !!info.liked, canLike: !!info.canLike,
  } : null;
  updateTray();
  updateThumbar();
  // Con la ventana oculta, Chromium frena los temporizadores para ahorrar batería. Mientras suena música no se
  // frena (para que pase a la siguiente canción a tiempo); en pausa sí, y la app casi no gasta nada.
  const keepAwake = !!now?.playing;
  if (win && keepAwake !== awake) { awake = keepAwake; win.webContents.setBackgroundThrottling(!keepAwake); }
  if (process.env.ZONEVRA_DEBUG) console.log('[zonevra] suena:', now ? `${now.title} · ${now.artist} (${now.playing ? 'sonando' : 'pausa'}, ${Math.round(now.position)}/${Math.round(now.duration)} s)` : 'nada');
  if (getSettings().discord) setDiscordNowPlaying(now);
});

/* Avisos de Zonevra (mensajes, invitaciones, lanzamientos): la web decide cuáles; aquí solo se muestran */
const notices = new Map<string, Notification>();
ipcMain.on('zv:notify', (e, n: { title?: unknown; body?: unknown; url?: unknown; tag?: unknown }) => {
  if (e.sender !== win?.webContents || !Notification.isSupported()) return;
  const txt = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
  const title = txt(n?.title, 120), tag = txt(n?.tag, 80) || 'zonevra';
  // Solo páginas de Zonevra
  const url = typeof n?.url === 'string' && /^\/(?![/\\])/.test(n.url) ? n.url.slice(0, 500) : '/';
  if (!title) return;
  // Otro aviso de lo mismo (por ejemplo, la misma conversación) reemplaza al anterior
  notices.get(tag)?.close();
  const box = new Notification({ title, body: txt(n?.body, 300), icon: ICON });
  notices.set(tag, box); // guardado: si no, el sistema lo recoge y el clic deja de funcionar
  if (notices.size > 30) notices.delete(notices.keys().next().value as string);
  box.on('click', () => { notices.delete(tag); show(); win?.webContents.send('zv:open', url); });
  box.on('close', () => { if (notices.get(tag) === box) notices.delete(tag); });
  box.show();
});

/* ───────── Actualizaciones ───────── */
const setInfo = (x: Partial<UpdateInfo>) => {
  updateInfo = { ...updateInfo, ...x };
  if (win && !win.isDestroyed()) win.webContents.send('zv:update:info', updateInfo);
};
/** Queda en %APPDATA%/Zonevra/actualizacion.log, por si hay que saber qué falló */
function updateLog(...x: unknown[]) {
  try {
    const f = join(app.getPath('userData'), 'actualizacion.log');
    if (existsSync(f) && statSync(f).size > 200_000) rmSync(f);
    appendFileSync(f, `${new Date().toISOString()} ${x.map((v) => (v instanceof Error ? v.stack ?? v.message : String(v))).join(' ')}\n`);
  } catch { /* el registro nunca estorba */ }
}

let downloading: Promise<void> | null = null;
/** Busca una versión nueva y, si la hay, la empieza a bajar. Devuelve la última versión que existe. */
async function checkUpdate(): Promise<string> {
  if (updateReady) { setInfo({ state: 'ready', version: updateReady, percent: 100 }); return updateReady; }
  if (downloading && updateInfo.version) return updateInfo.version;
  const r = await autoUpdater.checkForUpdates(), v = r?.updateInfo.version ?? app.getVersion();
  if (r?.isUpdateAvailable) downloading ??= download(v).finally(() => { downloading = null; });
  return v;
}
/** Baja la versión. Si falla o se queda pegada un minuto, vuelve a intentar bajando el archivo completo. */
async function download(version: string) {
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, i * 4000));
    const token = new CancellationToken();
    let last = Date.now();
    const alive = () => { last = Date.now(); };
    const watch = setInterval(() => { if (Date.now() - last > 60_000) { updateLog('Sin avance en un minuto: se intenta otra vez'); token.cancel(); } }, 5000);
    autoUpdater.disableDifferentialDownload = i > 0;
    autoUpdater.on('download-progress', alive);
    setInfo({ state: 'downloading', version, percent: 0, speed: 0 });
    try { await autoUpdater.downloadUpdate(token); return; }
    catch (e) { updateLog(`Intento ${i + 1} fallido:`, e); }
    finally { clearInterval(watch); autoUpdater.removeListener('download-progress', alive); }
  }
  setInfo({ state: 'error', version, percent: 0, speed: 0 });
}

function setupUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = false; // la descarga la maneja download(): con avance y reintentos
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = { info: (m) => updateLog(m), warn: (m) => updateLog('AVISO', m), error: (m) => updateLog('ERROR', m) };
  let sent = 0;
  autoUpdater.on('download-progress', (p) => {
    if (Date.now() - sent < 300 && p.percent < 100) return;
    sent = Date.now();
    setInfo({ percent: Math.round(p.percent), speed: Math.round(p.bytesPerSecond) });
  });
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = info.version;
    setInfo({ state: 'ready', version: info.version, percent: 100 });
    if (win && !win.isDestroyed()) win.webContents.send('zv:update', info.version);
    updateTray();
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: `Zonevra ${info.version} lista`, body: 'Toca el botón verde de arriba (o aquí) para actualizar. Se instala sola y se vuelve a abrir.', icon: ICON });
    n.on('click', () => installUpdate());
    n.show();
  });
  const check = () => { checkUpdate().catch((e) => updateLog('No se pudo buscar:', e)); };
  check();
  // Cada hora: si una descarga falló, no hay que esperar medio día para volver a intentar
  setInterval(check, 3_600_000).unref();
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
  // Después de actualizar: un aviso corto con la versión nueva
  if (s.lastVersion && s.lastVersion !== app.getVersion() && Notification.isSupported()) {
    new Notification({ title: `Zonevra se actualizó a la ${app.getVersion()}`, body: 'Ya tienes lo más nuevo. Sigue escuchando.', icon: ICON, silent: true }).show();
  }
  if (s.lastVersion !== app.getVersion()) saveSettings({ lastVersion: app.getVersion() });
});
app.on('before-quit', () => { quitting = true; rememberBounds(); void stopDiscord(); });
app.on('window-all-closed', () => { if (quitting || !getSettings().closeToTray) app.quit(); });
