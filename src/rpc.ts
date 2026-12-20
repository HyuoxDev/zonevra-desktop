import { Client } from '@xhayper/discord-rpc';
import { DISCORD_CLIENT_ID } from './config';

/**
 * Estado de Discord ("Escuchando Zonevra"): se conecta al Discord abierto en el PC.
 * Si Discord no está abierto, lo vuelve a intentar cada 30 s sin molestar.
 */
export interface NowPlaying {
  title: string;
  artist: string;
  album?: string | null;
  cover?: string | null;
  url?: string | null;
  playing: boolean;
  liked?: boolean;
  canLike?: boolean;
  position: number;
  duration: number;
}
let client: Client | null = null;
let ready = false;
let enabled = false;
let last: NowPlaying | null = null;
let retry: NodeJS.Timeout | null = null;

async function connect() {
  if (!DISCORD_CLIENT_ID || !enabled || client) return;
  const c = new Client({ clientId: DISCORD_CLIENT_ID, transport: { type: 'ipc' } });
  client = c;
  c.on('ready', () => { ready = true; void push(); });
  c.on('disconnected', () => { ready = false; client = null; later(); });
  try { await c.login(); }
  catch { ready = false; client = null; c.destroy().catch(() => {}); later(); }
}
function later() {
  if (retry || !enabled) return;
  retry = setTimeout(() => { retry = null; void connect(); }, 30_000);
}
const cut = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.length < 2 ? `${s}  ` : s);

async function push() {
  if (!client || !ready || !client.user) return;
  const np = last;
  try {
    if (!enabled || !np || !np.playing) { await client.user.clearActivity(); return; }
    const now = Date.now();
    const start = now - np.position * 1000;
    await client.user.setActivity({
      type: 2, // "Escuchando"
      statusDisplayType: 2, // en la lista de miembros se ve el nombre de la canción
      details: cut(np.title),
      state: cut(np.artist || 'Zonevra'),
      largeImageKey: np.cover && /^https:\/\//.test(np.cover) ? np.cover : 'https://www.zonevra.com/icons/icon-512.png',
      largeImageText: cut(np.album || 'Zonevra'),
      smallImageKey: 'https://www.zonevra.com/icons/icon-192.png',
      smallImageText: 'Zonevra',
      ...(np.duration > 0 ? { startTimestamp: start, endTimestamp: start + np.duration * 1000 } : { startTimestamp: start }),
      ...(np.url && /^https:\/\//.test(np.url) ? { buttons: [{ label: 'Escuchar en Zonevra', url: np.url }] } : {}),
      instance: false,
    });
  } catch { /* Discord cerrado o sin permiso: se reintenta solo */ }
}

export function setDiscordEnabled(on: boolean) {
  enabled = on && !!DISCORD_CLIENT_ID;
  if (enabled) void connect();
  else { void client?.user?.clearActivity().catch(() => {}); }
}
export function setDiscordNowPlaying(np: NowPlaying | null) {
  last = np;
  void push();
}
export async function stopDiscord() {
  enabled = false;
  if (retry) clearTimeout(retry);
  try { await client?.user?.clearActivity(); await client?.destroy(); } catch { /* nada */ }
  client = null;
}
