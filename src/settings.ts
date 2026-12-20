import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Ajustes de la app de escritorio (se guardan en la carpeta de datos de Zonevra del usuario) */
export interface Settings {
  /** Abrir Zonevra al iniciar Windows (minimizada en la bandeja) */
  startup: boolean;
  /** Al cerrar la ventana, Zonevra sigue sonando en la bandeja */
  closeToTray: boolean;
  /** Mostrar en Discord lo que estás escuchando */
  discord: boolean;
  bounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean };
  trayHintShown?: boolean;
  /** Última versión abierta (para avisar "Zonevra se actualizó") */
  lastVersion?: string;
}
const DEFAULTS: Settings = { startup: false, closeToTray: true, discord: true };
let cache: Settings | null = null;
const file = () => join(app.getPath('userData'), 'settings.json');

export function getSettings(): Settings {
  if (cache) return cache;
  try { cache = { ...DEFAULTS, ...(JSON.parse(readFileSync(file(), 'utf8')) as Partial<Settings>) }; }
  catch { cache = { ...DEFAULTS }; }
  return cache;
}
export function saveSettings(patch: Partial<Settings>): Settings {
  cache = { ...getSettings(), ...patch };
  try {
    if (!existsSync(dirname(file()))) mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), JSON.stringify(cache, null, 2));
  } catch { /* sin disco: se queda en memoria */ }
  return cache;
}
