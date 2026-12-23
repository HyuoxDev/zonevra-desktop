# Zonevra para Windows

La app de escritorio de [Zonevra](https://www.zonevra.com): tu música en su propia ventana.

## Descargar

Descarga **Zonevra-Setup.exe** desde la [última versión](https://github.com/HyuoxDev/zonevra-desktop/releases/latest)
o desde [zonevra.com/descargar](https://www.zonevra.com/descargar). Ábrelo y sigue el asistente: eliges la carpeta, si quieres acceso directo en el escritorio y si abrir Zonevra al terminar.

> La primera vez Windows puede mostrar **«Windows protegió su PC»** porque la app todavía no tiene firma digital.
> Toca **Más información → Ejecutar de todas formas**.

## Qué trae

- **Ventana sin marco, como Spotify**: la barra de Zonevra es la barra de la ventana (arrástrala para moverla, doble clic para maximizar).

- **Estado de Discord**: tus amigos ven qué escuchas, con portada y botón para escucharla. No necesita PreMiD.
- **Avisos de Windows** para mensajes, invitaciones y lanzamientos, mientras la app esté abierta o en la bandeja.
- **Teclas multimedia** del teclado y controles de Windows (también con la ventana minimizada).
- **Bandeja del sistema**: al cerrar la ventana la música sigue; desde el ícono junto al reloj pausas, cambias de canción o sales.
- **Abrir con Windows** (opcional) y **actualizaciones automáticas**.

Siempre muestra la versión más nueva de Zonevra: la app abre la web, así que no hay que reinstalar cuando Zonevra cambia.

## Para desarrolladores

```
npm install
npm start                                   # abre la app con zonevra.com
$env:ZONEVRA_URL="http://localhost:3000"; npm start   # con la web en tu PC (PowerShell)
npm run dist                                # crea release/Zonevra-Setup.exe sin publicarlo
```

- `zonevra.config.json`: la dirección de la web y `discordClientId` (el **Application ID** de tu app en el
  [Discord Developer Portal](https://discord.com/developers/applications); es público, no es un secreto).
  El nombre de esa aplicación es el que sale en Discord («Escuchando **Zonevra**»).
- **Publicar una versión**: sube el número en `package.json` (`"version"`), luego
  `git add -A; git commit -m "v1.0.1"; git tag v1.0.1; git push; git push origin v1.0.1`.
  GitHub Actions crea el instalador y lo publica en Releases; las apps instaladas se actualizan solas.
