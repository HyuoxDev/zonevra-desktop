//! Zonevra para Windows, hecha en Rust (Tauri 2).
//!
//! Abre la web de Zonevra en su propia ventana (siempre la versión más nueva) con el motor de Windows (WebView2),
//! que ya viene en el sistema: el programa pesa unos pocos MB y gasta mucha menos memoria que la versión de
//! Electron. Le suma lo que un navegador no puede: estado de Discord, bandeja del sistema, abrir con Windows y
//! actualizaciones automáticas. Las teclas multimedia funcionan solas (la web usa Media Session).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod discord;
mod log;
mod settings;
mod updater;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, PermissionKind, PermissionResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl, WebviewWindow, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_notification::NotificationExt;

const MAIN: &str = "main";
const VERSION: &str = env!("CARGO_PKG_VERSION");
static TRAY_PNG: &[u8] = include_bytes!("../icons/tray.png");
static ICON_PNG: &[u8] = include_bytes!("../icons/128x128@2x.png");

/// Lo que suena (lo manda la web)
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Default)]
pub struct NowPlaying {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    pub playing: bool,
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub duration: f64,
}

struct App {
    settings: settings::Store,
    discord: discord::Discord,
    now: Mutex<Option<NowPlaying>>,
    tray: Mutex<Option<TrayIcon>>,
    tray_key: Mutex<String>,
    quitting: AtomicBool,
    shown: AtomicBool,
    in_background: AtomicBool,
    hidden_start: bool,
    update_ready: Mutex<Option<(String, PathBuf)>>,
}

/* ───────── Ayudas ───────── */

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

fn show(app: &AppHandle) {
    match main_window(app) {
        Some(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            background(app, false);
        }
        None => {
            let _ = create_window(app, false);
        }
    }
}

/// Le avisa a la web (bandeja, ventana minimizada…)
fn tell(app: &AppHandle, kind: &str, value: serde_json::Value) {
    if let Some(w) = main_window(app) {
        let _ = w.eval(format!("window.__zvBus&&window.__zvBus({},{})", serde_json::json!(kind), value));
    }
}

/// Ventana en la bandeja o minimizada: WebView2 suelta la memoria que no necesita (cachés, imágenes ya dibujadas).
/// Al volver, todo sigue igual. La música no se corta.
fn background(app: &AppHandle, hidden: bool) {
    let st = app.state::<App>();
    if st.in_background.swap(hidden, Ordering::SeqCst) == hidden {
        return;
    }
    tell(app, "visible", serde_json::json!(!hidden));
    #[cfg(windows)]
    if let Some(w) = main_window(app) {
        let _ = w.with_webview(move |wv| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
            };
            use windows::core::Interface;
            if let Ok(core) = wv.controller().CoreWebView2() {
                if let Ok(c19) = core.cast::<ICoreWebView2_19>() {
                    let level = if hidden { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
                    let _ = c19.SetMemoryUsageTargetLevel(level);
                }
            }
        });
    }
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

fn is_inside(url: &url::Url) -> bool {
    let cfg = config::get();
    if url.origin().ascii_serialization() == cfg.origin {
        return true;
    }
    if url.scheme() != "https" {
        return false;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let ends = |d: &str| host == d || host.ends_with(&format!(".{d}"));
    // Sitios que pueden abrirse dentro de la app (inicio de sesión y pagos); el resto va al navegador
    ends("zonevra.com")
        || ends("discord.com")
        || ends("supabase.co")
        || ends("paypal.com")
        || ends("paypalobjects.com")
        || host == "accounts.google.com"
        || ends("twitch.tv")
        || ends("spotify.com")
}

fn is_local(url: &url::Url) -> bool {
    matches!(url.scheme(), "tauri" | "about" | "data" | "blob")
        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
        || (url.scheme() == "https" && url.host_str() == Some("tauri.localhost"))
}

fn open_outside(url: &str) {
    let _ = tauri_plugin_opener::open_url(url, None::<&str>);
}

/* ───────── Ventana ───────── */

fn browser_args() -> String {
    [
        // Lo que Tauri pone por defecto (menú flotante de Edge y SmartScreen fuera)
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
        // Teclas multimedia del teclado
        "--enable-features=HardwareMediaKeyHandling",
        // Al pasar a la siguiente canción no hace falta tocar la pantalla
        "--autoplay-policy=no-user-gesture-required",
        // Con la ventana en la bandeja la música sigue pasando de canción a tiempo
        // (la web duerme sus animaciones sola cuando nadie la ve)
        "--disable-renderer-backgrounding",
        "--disable-background-timer-throttling",
        // Sin trucos de tarjeta gráfica: Windows y Edge eligen lo que funciona en cada equipo. Forzarlos
        // (lista negra, copia directa) daba trabas y cuelgues en algunas gráficas Intel.
    ]
    .join(" ")
}

fn create_window(app: &AppHandle, hidden: bool) -> tauri::Result<WebviewWindow> {
    let state = app.state::<App>();
    let s = state.settings.get();
    let script = include_str!("bridge.js")
        .replace("__ORIGIN__", &serde_json::json!(config::get().origin).to_string())
        .replace("__VERSION__", &serde_json::json!(VERSION).to_string());

    let nav_app = app.clone();
    let popup_app = app.clone();
    let load_app = app.clone();
    let mut b = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Zonevra")
        .inner_size(1280.0, 800.0)
        .min_inner_size(380.0, 560.0)
        .decorations(false)
        .shadow(true)
        .visible(false)
        .background_color(tauri::window::Color(5, 7, 13, 255))
        .additional_browser_args(&browser_args())
        .browser_accelerator_keys(false)
        .initialization_script(format!("window.__zvSite={};", serde_json::json!(config::get().site)))
        .initialization_script(script)
        .on_navigation(move |url| {
            if is_local(url) || is_inside(url) {
                return true;
            }
            // Enlaces a otros sitios: en el navegador de siempre
            open_outside(url.as_str());
            let _ = &nav_app;
            false
        })
        .on_new_window(move |url, _features| {
            let site = url.origin().ascii_serialization() == config::get().origin;
            if site {
                // Una página de Zonevra en ventana nueva: se abre en la misma ventana
                let app = popup_app.clone();
                let u = url.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(w) = main_window(&app) {
                        let _ = w.navigate(u);
                    }
                });
                return NewWindowResponse::Deny;
            }
            if is_inside(&url) {
                // Ventanas de inicio de sesión o de PayPal: dentro de la app, como en el navegador
                return NewWindowResponse::Allow;
            }
            open_outside(url.as_str());
            NewWindowResponse::Deny
        })
        .on_permission_request(|webview, kind| {
            // Micrófono (búsqueda por voz) y notificaciones: solo para Zonevra; lo demás no
            let site = webview.url().map(|u| u.origin().ascii_serialization() == config::get().origin).unwrap_or(false);
            match kind {
                PermissionKind::Microphone | PermissionKind::Notifications | PermissionKind::Autoplay if site => {
                    PermissionResponse::Allow
                }
                PermissionKind::ClipboardRead if site => PermissionResponse::Default,
                _ => PermissionResponse::Deny,
            }
        })
        .on_page_load(move |w, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            log::write(&format!("página cargada: {}", payload.url().host_str().unwrap_or(payload.url().scheme())));
            let st = load_app.state::<App>();
            if !st.shown.swap(true, Ordering::SeqCst) && !st.hidden_start {
                let _ = w.show();
                let _ = w.set_focus();
            }
            tell(&load_app, "max", serde_json::json!(w.is_maximized().unwrap_or(false)));
        });

    #[cfg(debug_assertions)]
    {
        b = b.devtools(true);
    }
    let _ = hidden;

    // Tamaño y lugar de la última vez (si sigue cabiendo en alguna pantalla)
    let mut maximize = false;
    if let Some(bounds) = s.bounds {
        b = b.inner_size(bounds.width.max(380) as f64, bounds.height.max(560) as f64);
        maximize = bounds.maximized;
    } else {
        b = b.center();
    }
    let w = b.build()?;
    if let Some(bounds) = s.bounds {
        let size = PhysicalSize::new(bounds.width.max(380), bounds.height.max(560));
        let _ = w.set_size(size);
        if let (Some(x), Some(y)) = (bounds.x, bounds.y) {
            let fits = w
                .available_monitors()
                .unwrap_or_default()
                .iter()
                .any(|m| {
                    let p = m.position();
                    let z = m.size();
                    x + 40 >= p.x && y >= p.y - 10 && x + 120 <= p.x + z.width as i32 && y + 40 <= p.y + z.height as i32
                });
            if fits {
                let _ = w.set_position(PhysicalPosition::new(x, y));
            } else {
                let _ = w.center();
            }
        }
    }
    if maximize {
        let _ = w.maximize();
    }
    if let Ok(img) = Image::from_bytes(ICON_PNG) {
        let _ = w.set_icon(img);
    }

    let ev_app = app.clone();
    w.on_window_event(move |e| match e {
        WindowEvent::CloseRequested { api, .. } => {
            remember_bounds(&ev_app);
            let st = ev_app.state::<App>();
            if st.quitting.load(Ordering::SeqCst) || !st.settings.get().close_to_tray {
                st.quitting.store(true, Ordering::SeqCst);
                ev_app.exit(0);
                return;
            }
            api.prevent_close();
            if let Some(w) = main_window(&ev_app) {
                let _ = w.hide();
            }
            background(&ev_app, true);
            if !st.settings.get().tray_hint_shown {
                st.settings.update(|s| s.tray_hint_shown = true);
                notify(
                    &ev_app,
                    "Zonevra sigue sonando",
                    "Está en la bandeja, junto al reloj. Para salir del todo, clic derecho en el ícono → Salir.",
                );
            }
        }
        WindowEvent::Resized(_) => {
            if let Some(w) = main_window(&ev_app) {
                let min = w.is_minimized().unwrap_or(false);
                background(&ev_app, min || !w.is_visible().unwrap_or(true));
                tell(&ev_app, "max", serde_json::json!(w.is_maximized().unwrap_or(false)));
            }
        }
        WindowEvent::Focused(true) => background(&ev_app, false),
        _ => {}
    });
    Ok(w)
}

fn remember_bounds(app: &AppHandle) {
    let Some(w) = main_window(app) else { return };
    if w.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = w.is_maximized().unwrap_or(false);
    let st = app.state::<App>();
    if maximized {
        st.settings.update(|s| {
            if let Some(b) = s.bounds.as_mut() {
                b.maximized = true;
            } else {
                s.bounds = Some(settings::Bounds { x: None, y: None, width: 1280, height: 800, maximized: true });
            }
        });
        return;
    }
    let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) else { return };
    st.settings.update(|s| {
        s.bounds = Some(settings::Bounds { x: Some(pos.x), y: Some(pos.y), width: size.width, height: size.height, maximized: false })
    });
}

/* ───────── Bandeja ───────── */

fn update_tray(app: &AppHandle) {
    let st = app.state::<App>();
    let now = st.now.lock().ok().and_then(|n| n.clone());
    let startup = st.settings.get().startup;
    let update = st.update_ready.lock().ok().and_then(|u| u.as_ref().map(|(v, _)| v.clone()));
    let label = match &now {
        Some(n) if n.artist.is_empty() => n.title.clone(),
        Some(n) => format!("{} · {}", n.title, n.artist),
        None => "Nada sonando".into(),
    };
    let playing = now.as_ref().map(|n| n.playing).unwrap_or(false);
    // Solo se rehace el menú si algo cambió (la web avisa seguido)
    let key = format!("{label}|{playing}|{startup}|{update:?}");
    if let Ok(mut k) = st.tray_key.lock() {
        if *k == key {
            return;
        }
        *k = key;
    }
    let short: String = label.chars().take(60).collect();
    let build = || -> tauri::Result<Menu<tauri::Wry>> {
        let menu = Menu::new(app)?;
        menu.append(&MenuItem::with_id(app, "now", &short, false, None::<&str>)?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&MenuItem::with_id(app, "toggle", if playing { "Pausar" } else { "Reproducir" }, true, None::<&str>)?)?;
        menu.append(&MenuItem::with_id(app, "next", "Siguiente", true, None::<&str>)?)?;
        menu.append(&MenuItem::with_id(app, "prev", "Anterior", true, None::<&str>)?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&MenuItem::with_id(app, "open", "Abrir Zonevra", true, None::<&str>)?)?;
        menu.append(&CheckMenuItem::with_id(app, "startup", "Abrir con Windows", true, startup, None::<&str>)?)?;
        if let Some(v) = &update {
            menu.append(&MenuItem::with_id(app, "update", format!("Reiniciar para actualizar a la {v}"), true, None::<&str>)?)?;
        }
        menu.append(&MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?)?;
        Ok(menu)
    };
    let Ok(menu) = build() else { return };
    // Se saca una copia del ícono y se suelta el candado antes de tocarlo: cambiar la bandeja pasa por el hilo
    // principal y, con el candado tomado, dos llamadas a la vez podían quedarse esperándose (ventana "No responde")
    let tray = st.tray.lock().ok().and_then(|t| t.clone());
    if let Some(t) = tray {
        let _ = t.set_menu(Some(menu));
        let tip: String = if now.is_some() { format!("Zonevra — {label}") } else { "Zonevra".into() };
        let _ = t.set_tooltip(Some(tip.chars().take(127).collect::<String>()));
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "toggle" | "next" | "prev" => tell(app, "command", serde_json::json!(id)),
        "open" => show(app),
        "startup" => {
            let on = !app.state::<App>().settings.get().startup;
            apply_setting(app, "startup", on);
        }
        "update" => quit(app),
        "quit" => quit(app),
        _ => {}
    }
}

fn quit(app: &AppHandle) {
    let st = app.state::<App>();
    st.quitting.store(true, Ordering::SeqCst);
    remember_bounds(app);
    app.exit(0);
}

fn apply_setting(app: &AppHandle, key: &str, value: bool) -> settings::Public {
    let st = app.state::<App>();
    match key {
        "startup" => {
            st.settings.update(|s| s.startup = value);
            let al = app.autolaunch();
            let _ = if value { al.enable() } else { al.disable() };
        }
        "closeToTray" => {
            st.settings.update(|s| s.close_to_tray = value);
        }
        "discord" => {
            st.settings.update(|s| s.discord = value);
            st.discord.set_enabled(value);
            if value {
                st.discord.set_now(st.now.lock().ok().and_then(|n| n.clone()));
            }
        }
        _ => {}
    }
    update_tray(app);
    st.settings.public()
}

/* ───────── Comandos que llama la web ───────── */

#[tauri::command]
async fn zv_settings_get(app: AppHandle) -> settings::Public {
    if std::env::var_os("ZONEVRA_DEBUG").is_some() {
        eprintln!("[zonevra] la web pidió los ajustes");
    }
    app.state::<App>().settings.public()
}

#[tauri::command]
async fn zv_settings_set(app: AppHandle, key: String, value: bool) -> settings::Public {
    if !["startup", "closeToTray", "discord"].contains(&key.as_str()) {
        return app.state::<App>().settings.public();
    }
    apply_setting(&app, &key, value)
}

#[tauri::command]
async fn zv_now(app: AppHandle, info: Option<serde_json::Value>) {
    let cut = |s: &str| s.chars().take(200).collect::<String>();
    let np = info.and_then(|v| serde_json::from_value::<NowPlaying>(v).ok()).map(|n| NowPlaying {
        title: cut(&n.title),
        artist: cut(&n.artist),
        album: n.album.map(|a| cut(&a)),
        cover: n.cover.map(|c| c.chars().take(500).collect()),
        url: n.url.map(|c| c.chars().take(500).collect()),
        playing: n.playing,
        position: if n.position.is_finite() { n.position.max(0.0) } else { 0.0 },
        duration: if n.duration.is_finite() { n.duration.max(0.0) } else { 0.0 },
    });
    if std::env::var_os("ZONEVRA_DEBUG").is_some() {
        eprintln!("[zonevra] suena: {np:?}");
    }
    let st = app.state::<App>();
    if let Ok(mut n) = st.now.lock() {
        *n = np.clone();
    }
    if st.settings.get().discord {
        st.discord.set_now(np);
    }
    update_tray(&app);
}

#[tauri::command]
async fn zv_icon(app: AppHandle, png: Option<String>) {
    // Ícono que eligió la persona en Ajustes (Premium). Solo PNG chico en data:, nada de rutas ni enlaces.
    let custom = png
        .filter(|p| p.len() < 400_000)
        .and_then(|p| p.strip_prefix("data:image/png;base64,").map(|b| b.to_string()))
        .and_then(|b| base64_decode(&b))
        .and_then(|bytes| Image::from_bytes(&bytes).ok().map(|i| i.to_owned()));
    let win_icon = custom.clone().or_else(|| Image::from_bytes(ICON_PNG).ok().map(|i| i.to_owned()));
    let tray_icon = custom.or_else(|| Image::from_bytes(TRAY_PNG).ok().map(|i| i.to_owned()));
    if let (Some(w), Some(i)) = (main_window(&app), win_icon) {
        let _ = w.set_icon(i);
    }
    let tray = app.state::<App>().tray.lock().ok().and_then(|t| t.clone());
    if let (Some(t), Some(i)) = (tray, tray_icon) {
        let _ = t.set_icon(Some(i));
    }
}

#[tauri::command]
async fn zv_update_check(app: AppHandle) -> serde_json::Value {
    if cfg!(debug_assertions) {
        return serde_json::json!({ "ok": false, "reason": "dev" });
    }
    let res = tauri::async_runtime::spawn_blocking(updater::latest).await;
    match res {
        Ok(Ok(found)) => {
            let v = found.version.clone();
            if updater::newer(&v, VERSION) {
                let app2 = app.clone();
                std::thread::spawn(move || fetch_update(&app2, found));
            }
            serde_json::json!({ "ok": true, "version": v })
        }
        Ok(Err(e)) => serde_json::json!({ "ok": false, "reason": e }),
        Err(e) => serde_json::json!({ "ok": false, "reason": e.to_string() }),
    }
}

#[tauri::command]
async fn zv_win(app: AppHandle, action: String) -> serde_json::Value {
    let Some(w) = main_window(&app) else { return serde_json::Value::Null };
    match action.as_str() {
        "min" => {
            let _ = w.minimize();
        }
        "max" => {
            let _ = if w.is_maximized().unwrap_or(false) { w.unmaximize() } else { w.maximize() };
        }
        "close" => {
            let _ = w.close();
        }
        "drag" => {
            let _ = w.start_dragging();
        }
        _ => {}
    }
    serde_json::json!({ "maximized": w.is_maximized().unwrap_or(false) })
}

/* ───────── Actualizaciones ───────── */

fn fetch_update(app: &AppHandle, found: updater::Found) {
    let st = app.state::<App>();
    if st.update_ready.lock().map(|u| u.as_ref().map(|(v, _)| v == &found.version).unwrap_or(false)).unwrap_or(false) {
        return;
    }
    if let Ok(path) = updater::download(&found) {
        if let Ok(mut u) = st.update_ready.lock() {
            *u = Some((found.version.clone(), path));
        }
        update_tray(app);
        notify(
            app,
            &format!("Zonevra {} lista", found.version),
            "Se instala al salir de Zonevra. También puedes elegir «Reiniciar para actualizar» en el ícono de la bandeja.",
        );
    }
}

fn update_loop(app: AppHandle) {
    if cfg!(debug_assertions) || !cfg!(windows) {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(20));
        loop {
            if let Ok(found) = updater::latest() {
                if updater::newer(&found.version, VERSION) {
                    fetch_update(&app, found);
                }
            }
            std::thread::sleep(Duration::from_secs(6 * 3600));
        }
    });
}

/* ───────── Vigilante ─────────
   Cada 2 s le pide un saludo al hilo principal (el que mueve la ventana). Si tarda más de 4 s, la ventana
   estaba pegada ("No responde"): queda anotado en el registro con cuánto duró, para poder encontrar la causa. */
fn watchdog(app: AppHandle) {
    use std::sync::atomic::AtomicU64;
    use std::sync::Arc;
    let beat = Arc::new(AtomicU64::new(0));
    let started = std::time::Instant::now();
    std::thread::spawn(move || {
        let mut stuck_since: Option<u64> = None;
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let now = started.elapsed().as_millis() as u64;
            let b = beat.clone();
            let _ = app.run_on_main_thread(move || b.store(started.elapsed().as_millis() as u64, Ordering::SeqCst));
            let last = beat.load(Ordering::SeqCst);
            if last > 0 && now.saturating_sub(last) > 4000 {
                if stuck_since.is_none() {
                    stuck_since = Some(last);
                    log::write("AVISO: la ventana no responde (el hilo principal está ocupado)");
                }
            } else if let Some(since) = stuck_since.take() {
                log::write(&format!("La ventana volvió a responder tras {} s", now.saturating_sub(since) / 1000));
            }
        }
    });
}

/* ───────── base64 (para el ícono personalizado) ───────── */

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let bytes: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    let body: &[u8] = {
        let mut end = bytes.len();
        while end > 0 && bytes[end - 1] == b'=' {
            end -= 1;
        }
        &bytes[..end]
    };
    let mut out = Vec::with_capacity(body.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut bits = 0;
    for &c in body {
        acc = (acc << 6) | val(c)?;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/* ───────── Arranque ───────── */

fn main() {
    let hidden_start = std::env::args().any(|a| a == "--hidden");
    let app = tauri::Builder::default()
        // Una sola ventana: si se abre otra vez, se muestra la que ya está
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![zv_settings_get, zv_settings_set, zv_now, zv_icon, zv_update_check, zv_win])
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Ok(logs) = app.path().app_log_dir() {
                log::init(logs);
            }
            log::write(&format!("Zonevra {VERSION} abriendo (oculta: {hidden_start})"));
            let dir = app.path().app_config_dir()?;
            // Ajustes de la versión anterior (Electron): %APPDATA%\Zonevra
            let old = app.path().config_dir().ok().map(|d| d.join("Zonevra"));
            let store = settings::Store::load(dir, old);
            let s = store.get();
            let discord = discord::Discord::start(config::get().discord_client_id.clone());
            discord.set_enabled(s.discord);
            app.manage(App {
                settings: store,
                discord,
                now: Mutex::new(None),
                tray: Mutex::new(None),
                tray_key: Mutex::new(String::new()),
                quitting: AtomicBool::new(false),
                shown: AtomicBool::new(false),
                in_background: AtomicBool::new(hidden_start),
                hidden_start,
                update_ready: Mutex::new(None),
            });

            // Abrir con Windows: lo que diga el ajuste
            let al = handle.autolaunch();
            if s.startup != al.is_enabled().unwrap_or(false) {
                let _ = if s.startup { al.enable() } else { al.disable() };
            }

            let tray = TrayIconBuilder::with_id("zonevra")
                .icon(Image::from_bytes(TRAY_PNG)?.to_owned())
                .tooltip("Zonevra")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| on_menu(app, e.id().as_ref()))
                .on_tray_icon_event(|t, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show(t.app_handle());
                    }
                })
                .build(app)?;
            if let Ok(mut t) = app.state::<App>().tray.lock() {
                *t = Some(tray);
            }
            update_tray(&handle);
            create_window(&handle, hidden_start)?;
            watchdog(handle.clone());
            update_loop(handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("no se pudo abrir Zonevra");

    app.run(|app, e| match e {
        RunEvent::ExitRequested { api, code, .. } => {
            let st = app.state::<App>();
            // Cerrar la última ventana no cierra Zonevra si está en la bandeja
            if code.is_none() && !st.quitting.load(Ordering::SeqCst) && st.settings.get().close_to_tray {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            let st = app.state::<App>();
            st.discord.stop();
            if let Some((_, path)) = st.update_ready.lock().ok().and_then(|u| u.clone()) {
                updater::install(&path);
            }
            // Le da a Discord un momento para borrar el estado
            std::thread::sleep(Duration::from_millis(200));
        }
        _ => {}
    });
}
