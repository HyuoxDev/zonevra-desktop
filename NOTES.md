## Zonevra 2.0.2: sin cuelgues

- **Arreglado: la ventana podía quedarse en «No responde».** Algunas acciones (mover la ventana, la bandeja, el ícono) esperaban al mismo tiempo por el mismo lugar y se trababan entre sí. Ahora cada una va por su lado.
- **Sin trucos forzados de tarjeta gráfica**: Windows elige lo que funciona en cada equipo (en algunas gráficas Intel daban trabas).
- **Registro de problemas**: si la ventana se traba, queda anotado en `%LOCALAPPDATA%\com.zonevra.desktop\logs\zonevra.log` para encontrar la causa.

## Zonevra 2.0.1: más liviana todavía

- **Gasta mucho menos en segundo plano.** Con la ventana en la bandeja o minimizada, Zonevra le pide a Windows que suelte la memoria que no necesita. La música sigue sonando igual.
- **Menos procesador mientras escuchas.** Las animaciones (ecualizadores, el logo de fuego, el color de fondo) ya no obligan a redibujar toda la ventana en cada cuadro, y la letra solo trabaja cuando cambia algo.

### De la 2.0 (ahora hecha en Rust)
- El instalador pasa de 117 MB a 3 MB y abre más rápido.
- Sigue todo lo de antes: estado de Discord, bandeja junto al reloj, abrir con Windows, teclas multimedia, tu ícono personalizado y actualizaciones automáticas.
- Si tenías la versión 1.x, el instalador la reemplaza y conserva tus ajustes. La primera vez tendrás que **iniciar sesión otra vez**.
