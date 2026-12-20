# Zonevra para Windows

La app de escritorio de [Zonevra](https://www.zonevra.com): tu música en su propia ventana.
Desde la 2.0 está hecha en **Rust** con [Tauri 2](https://tauri.app) y el motor de Windows (WebView2): pesa unos pocos MB y gasta mucha menos memoria que la versión de Electron.

## Descargar

Descarga **Zonevra-Setup.exe** desde la [última versión](https://github.com/HyuoxDev/zonevra-desktop/releases/latest)
o desde [zonevra.com/descargar](https://www.zonevra.com/descargar). Ábrelo y sigue el asistente: eliges la carpeta, si quieres acceso directo en el escritorio y si abrir Zonevra al terminar.

> La primera vez Windows puede mostrar **«Windows protegió su PC»** porque la app todavía no tiene firma digital.
> Toca **Más información → Ejecutar de todas formas**.

## Qué trae

- **Ventana sin marco, como Spotify**: la barra de Zonevra es la barra de la ventana (arrástrala para moverla, doble clic para maximizar).

- **Estado de Discord**: tus amigos ven qué escuchas, con portada y botón para escucharla. No necesita PreMiD.
- **Teclas multimedia** del teclado y controles de Windows (también con la ventana minimizada).
- **Bandeja del sistema**: al cerrar la ventana la música sigue; desde el ícono junto al reloj pausas, cambias de canción o sales.
- **Abrir con Windows** (opcional) y **actualizaciones automáticas**.

Siempre muestra la versión más nueva de Zonevra: la app abre la web, así que no hay que reinstalar cuando Zonevra cambia.

## Para desarrolladores

Necesitas [Rust](https://rustup.rs) y Node 22. En Windows, WebView2 ya viene con el sistema.

```
npm install
npm run dev                                          # abre la app con zonevra.com
$env:ZONEVRA_URL="http://localhost:3000"; npm run dev   # con la web en tu PC (PowerShell)
npm run build                                        # crea el instalador en src-tauri/target/release/bundle/nsis
```

- `src-tauri/src/main.rs`: ventana, bandeja, ajustes y los comandos que usa la web (`window.zonevraDesktop`).
- `src-tauri/src/bridge.js`: lo que se inyecta en la web (el puente y los botones de minimizar, maximizar y cerrar).
- `src-tauri/src/discord.rs`: estado de Discord, hablando directo con la tubería local de Discord.
- `src-tauri/src/updater.rs`: actualizaciones desde GitHub Releases (comprueba el SHA-256 antes de instalar).
- `src-tauri/capabilities/zonevra.json`: solo zonevra.com puede llamar a los comandos de la app.
- `src-tauri/windows/hooks.nsh`: el instalador quita la versión anterior (Electron) sin preguntar.
- `ui/index.html`: la pantalla de carga (y el aviso de sin conexión).
- `zonevra.config.json`: la dirección de la web y `discordClientId` (el **Application ID** de tu app en el
  [Discord Developer Portal](https://discord.com/developers/applications); es público, no es un secreto).
- **Publicar una versión**: sube el número en `package.json` y en `src-tauri/Cargo.toml` (`version`), luego
  `git add -A; git commit -m "v2.0.1"; git tag v2.0.1; git push; git push origin v2.0.1`.
  GitHub Actions compila, crea `Zonevra-Setup.exe` y lo publica en Releases; las apps instaladas se actualizan solas.
  Para probar antes: Actions → «Publicar Zonevra para Windows» → Run workflow (sale como versión de prueba).
