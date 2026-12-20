// Lo que la web de Zonevra puede usar dentro de la app de escritorio: window.zonevraDesktop
// (la web lo detecta y muestra los ajustes de la app; en un navegador normal no existe).
// También dibuja los botones de minimizar, maximizar y cerrar (la ventana no tiene el marco de Windows).
(function () {
  'use strict';
  if (window.__zvDesktopReady) return;
  if (location.origin !== __ORIGIN__ || window.top !== window) return;
  window.__zvDesktopReady = true;

  var BAR_H = 40;
  var invoke = function (cmd, args) {
    var t = window.__TAURI_INTERNALS__;
    if (!t || !t.invoke) return Promise.reject(new Error('sin puente'));
    return t.invoke(cmd, args || {});
  };
  var subs = { command: [], visible: [] };
  var on = function (kind, cb) {
    subs[kind].push(cb);
    return function () { subs[kind] = subs[kind].filter(function (f) { return f !== cb; }); };
  };
  // La app llama aquí (bandeja, ventana minimizada, maximizada)
  Object.defineProperty(window, '__zvBus', {
    value: function (kind, v) {
      if (kind === 'max') { setMax(!!v); return; }
      (subs[kind] || []).forEach(function (f) { try { f(v); } catch (e) { /* nada */ } });
    },
  });

  var symbol = '#e8ecf8';
  var api = {
    version: __VERSION__,
    platform: 'win32',
    engine: 'tauri',
    titleBar: true,
    getSettings: function () { return invoke('zv_settings_get'); },
    setSetting: function (key, value) { return invoke('zv_settings_set', { key: String(key), value: !!value }); },
    setNowPlaying: function (info) { invoke('zv_now', { info: info || null }).catch(function () {}); },
    /** Colores de los botones de minimizar/maximizar/cerrar (según el tema de la web) */
    setTitleBar: function (c) {
      var ok = function (x) { return typeof x === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d.,\s%]+\))$/i.test(x); };
      if (c && ok(c.symbol)) { symbol = c.symbol; paint(); }
    },
    checkUpdates: function () { return invoke('zv_update_check'); },
    /** Ícono de la ventana, de la barra de tareas y de la bandeja (PNG en data:). null = el de Zonevra */
    setIcon: function (png) { invoke('zv_icon', { png: typeof png === 'string' ? png : null }).catch(function () {}); },
    onVisibility: function (cb) { return on('visible', cb); },
    onCommand: function (cb) { return on('command', cb); },
  };
  Object.defineProperty(window, 'zonevraDesktop', { value: Object.freeze(api), enumerable: true });

  /* ───────── Botones de la ventana ───────── */
  var host, btnMax;
  var ICON = {
    min: '<svg viewBox="0 0 10 10"><path d="M0 5h10"/></svg>',
    max: '<svg viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9"/></svg>',
    restore: '<svg viewBox="0 0 10 10"><rect x=".5" y="2.5" width="7" height="7"/><path d="M2.5 2.5V.5h7v7h-2"/></svg>',
    close: '<svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10"/></svg>',
  };
  function paint() { if (host) host.style.setProperty('--zv-sym', symbol); }
  function setMax(m) {
    if (!btnMax) return;
    btnMax.innerHTML = m ? ICON.restore : ICON.max;
    btnMax.title = m ? 'Restaurar' : 'Maximizar';
    btnMax.setAttribute('aria-label', btnMax.title);
  }
  function mount() {
    if (host || !document.body) return;
    host = document.createElement('zv-window-controls');
    host.style.cssText = 'position:fixed;top:0;right:0;z-index:2147483646;display:block;-webkit-app-region:no-drag;app-region:no-drag';
    var root = host.attachShadow({ mode: 'closed' });
    root.innerHTML =
      '<style>' +
      ':host{--zv-sym:#e8ecf8}' +
      '.b{display:flex;height:' + BAR_H + 'px}' +
      'button{all:unset;width:46px;height:' + BAR_H + 'px;display:grid;place-items:center;color:var(--zv-sym);cursor:default;transition:background .12s}' +
      'button:hover{background:color-mix(in srgb,var(--zv-sym) 12%,transparent)}' +
      'button:active{background:color-mix(in srgb,var(--zv-sym) 20%,transparent)}' +
      'button.x:hover{background:#c42b1c;color:#fff}button.x:active{background:#b22a1b;color:#fff}' +
      'button:focus-visible{outline:2px solid var(--zv-sym);outline-offset:-3px}' +
      'svg{width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:1;shape-rendering:crispEdges}' +
      '.x svg{shape-rendering:geometricPrecision}' +
      '</style><div class="b">' +
      '<button class="m" title="Minimizar" aria-label="Minimizar">' + ICON.min + '</button>' +
      '<button class="mx" title="Maximizar" aria-label="Maximizar">' + ICON.max + '</button>' +
      '<button class="x" title="Cerrar" aria-label="Cerrar">' + ICON.close + '</button></div>';
    btnMax = root.querySelector('.mx');
    root.querySelector('.m').addEventListener('click', function () { invoke('zv_win', { action: 'min' }); });
    btnMax.addEventListener('click', function () { invoke('zv_win', { action: 'max' }); });
    root.querySelector('.x').addEventListener('click', function () { invoke('zv_win', { action: 'close' }); });
    paint();
    document.documentElement.appendChild(host);
    invoke('zv_win', { action: 'state' }).then(function (s) { setMax(!!(s && s.maximized)); }).catch(function () {});
  }
  // En pantalla completa (video o reproductor) los botones se esconden
  document.addEventListener('fullscreenchange', function () {
    if (host) host.style.display = document.fullscreenElement ? 'none' : 'block';
  });
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, { once: true });

  /* ───────── Mover la ventana desde la barra de Zonevra ─────────
     La web marca con app-region: drag las zonas que mueven la ventana. WebView2 normalmente lo resuelve solo;
     esto es por si el sistema no lo hace: arrastrar mueve y doble clic maximiza. */
  var region = function (el) {
    if (!el || el.nodeType !== 1) return '';
    var cs = getComputedStyle(el);
    return cs.getPropertyValue('app-region') || cs.getPropertyValue('-webkit-app-region') || '';
  };
  // Solo empieza a mover cuando el mouse de verdad se arrastra con el botón apretado (un clic suelto no hace nada)
  var press = null;
  document.addEventListener('mousedown', function (e) {
    press = (e.button === 0 && region(e.target).trim() === 'drag') ? { x: e.screenX, y: e.screenY } : null;
  }, true);
  document.addEventListener('mousemove', function (e) {
    if (!press || !(e.buttons & 1)) { press = null; return; }
    if (Math.abs(e.screenX - press.x) + Math.abs(e.screenY - press.y) < 4) return;
    press = null;
    invoke('zv_win', { action: 'drag' }).catch(function () {});
  }, true);
  document.addEventListener('mouseup', function () { press = null; }, true);
  document.addEventListener('dblclick', function (e) {
    if (e.button === 0 && region(e.target).trim() === 'drag') invoke('zv_win', { action: 'max' }).catch(function () {});
  }, true);

  /* Sin el menú del navegador (Atrás, Imprimir, Guardar como…) al hacer clic derecho: solo en campos de texto */
  window.addEventListener('contextmenu', function (e) {
    if (e.defaultPrevented) return;
    var t = e.target;
    var editable = t && t.closest && t.closest('input,textarea,[contenteditable=""],[contenteditable="true"]');
    var sel = String(window.getSelection ? window.getSelection() : '');
    if (!editable && !sel) e.preventDefault();
  });
})();
