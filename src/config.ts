import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** zonevra.config.json: dirección de la web y el ID de la aplicación de Discord (es público, no es un secreto) */
interface Config { site: string; discordClientId: string }
let cfg: Config = { site: 'https://www.zonevra.com', discordClientId: '' };
try { cfg = { ...cfg, ...(JSON.parse(readFileSync(join(__dirname, '..', 'zonevra.config.json'), 'utf8')) as Partial<Config>) }; } catch { /* valores por defecto */ }
// Para probar con la web en tu PC: ZONEVRA_URL=http://localhost:3000
export const SITE = (process.env.ZONEVRA_URL || cfg.site).replace(/\/$/, '');
export const SITE_ORIGIN = new URL(SITE).origin;
export const DISCORD_CLIENT_ID = process.env.ZONEVRA_DISCORD_ID || cfg.discordClientId;
