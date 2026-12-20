//! Estado de Discord ("Escuchando Zonevra"): habla directo con el Discord abierto en el PC por su tubería local
//! (discord-ipc-0..9). Si Discord no está abierto, lo vuelve a intentar cada 30 s sin molestar.
//! Todo pasa en un hilo aparte: la ventana nunca espera a Discord.

use crate::NowPlaying;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

trait Pipe: Read + Write + Send {}
impl<T: Read + Write + Send> Pipe for T {}

enum Msg {
    Enabled(bool),
    Now(Option<NowPlaying>),
    Stop,
}

#[derive(Clone)]
pub struct Discord {
    tx: Sender<Msg>,
}

impl Discord {
    pub fn start(client_id: String) -> Discord {
        let (tx, rx) = channel::<Msg>();
        std::thread::Builder::new()
            .name("discord".into())
            .spawn(move || {
                let mut enabled = false;
                let mut now: Option<NowPlaying> = None;
                let mut conn: Option<Conn> = None;
                let mut sent: Option<(String, f64, Instant)> = None; // lo último que se mandó
                let mut next_try = Instant::now();
                loop {
                    let wait = if enabled && conn.is_none() { Duration::from_secs(30) } else { Duration::from_secs(3600) };
                    match rx.recv_timeout(wait) {
                        Ok(Msg::Enabled(on)) => {
                            enabled = on && !client_id.is_empty();
                            if !enabled {
                                if let Some(c) = conn.as_mut() {
                                    let _ = c.set(None);
                                }
                                sent = None;
                            }
                            next_try = Instant::now();
                        }
                        Ok(Msg::Now(np)) => now = np,
                        Ok(Msg::Stop) => {
                            if let Some(c) = conn.as_mut() {
                                let _ = c.set(None);
                            }
                            return;
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                    // Junta los mensajes que llegaron seguidos y se queda con el último
                    while let Ok(m) = rx.try_recv() {
                        match m {
                            Msg::Enabled(on) => enabled = on && !client_id.is_empty(),
                            Msg::Now(np) => now = np,
                            Msg::Stop => return,
                        }
                    }
                    if !enabled {
                        continue;
                    }
                    if conn.is_none() {
                        if Instant::now() < next_try {
                            continue;
                        }
                        next_try = Instant::now() + Duration::from_secs(30);
                        conn = Conn::open(&client_id);
                        sent = None;
                        if conn.is_none() {
                            continue;
                        }
                    }
                    let activity = now.as_ref().filter(|n| n.playing).map(activity);
                    // Lo que ya está en Discord no se vuelve a mandar (la web avisa varias veces por segundo)
                    let key = activity.as_ref().map(|a| {
                        let mut a = a.clone();
                        a.as_object_mut().map(|o| o.remove("timestamps"));
                        a.to_string()
                    });
                    let pos = now.as_ref().map(|n| n.position).unwrap_or(0.0);
                    let same = match (&sent, &key) {
                        (Some((k, p, at)), Some(nk)) => k == nk && (p + at.elapsed().as_secs_f64() - pos).abs() < 3.0,
                        (None, None) => true,
                        _ => false,
                    };
                    if same {
                        continue;
                    }
                    let ok = conn.as_mut().map(|c| c.set(activity).is_ok()).unwrap_or(false);
                    if ok {
                        sent = key.map(|k| (k, pos, Instant::now()));
                    } else {
                        conn = None; // Discord se cerró: se reintenta en 30 s
                        sent = None;
                    }
                }
            })
            .expect("hilo de Discord");
        Discord { tx }
    }

    pub fn set_enabled(&self, on: bool) {
        let _ = self.tx.send(Msg::Enabled(on));
    }
    pub fn set_now(&self, np: Option<NowPlaying>) {
        let _ = self.tx.send(Msg::Now(np));
    }
    pub fn stop(&self) {
        let _ = self.tx.send(Msg::Stop);
    }
}

fn cut(s: &str, n: usize) -> String {
    let s = s.trim();
    let mut out: String = s.chars().take(n).collect();
    if s.chars().count() > n {
        out.pop();
        out.push('…');
    }
    // Discord pide al menos 2 letras
    while out.chars().count() < 2 {
        out.push(' ');
    }
    out
}

fn https(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|u| u.starts_with("https://") && u.len() <= 256)
}

fn activity(np: &NowPlaying) -> Value {
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let start = now_ms - (np.position * 1000.0) as i64;
    let mut timestamps = json!({ "start": start });
    if np.duration > 0.0 {
        timestamps["end"] = json!(start + (np.duration * 1000.0) as i64);
    }
    let mut a = json!({
        "type": 2,                 // "Escuchando"
        "status_display_type": 2,  // en la lista de miembros se ve el nombre de la canción
        "details": cut(&np.title, 120),
        "state": cut(if np.artist.trim().is_empty() { "Zonevra" } else { &np.artist }, 120),
        "assets": {
            "large_image": https(&np.cover).unwrap_or("https://www.zonevra.com/icons/icon-512.png"),
            "large_text": cut(np.album.as_deref().filter(|a| !a.trim().is_empty()).unwrap_or("Zonevra"), 120),
            "small_image": "https://www.zonevra.com/icons/icon-192.png",
            "small_text": "Zonevra"
        },
        "timestamps": timestamps,
        "instance": false
    });
    if let Some(url) = https(&np.url) {
        a["buttons"] = json!([{ "label": "Escuchar en Zonevra", "url": url }]);
    }
    a
}

struct Conn {
    pipe: Box<dyn Pipe>,
    nonce: u64,
}

impl Conn {
    fn open(client_id: &str) -> Option<Conn> {
        for i in 0..10 {
            if let Some(pipe) = connect(i) {
                let mut c = Conn { pipe, nonce: 0 };
                if c.handshake(client_id).is_ok() {
                    return Some(c);
                }
            }
        }
        None
    }

    fn write(&mut self, op: u32, body: &Value) -> std::io::Result<()> {
        let data = body.to_string().into_bytes();
        let mut frame = Vec::with_capacity(8 + data.len());
        frame.extend_from_slice(&op.to_le_bytes());
        frame.extend_from_slice(&(data.len() as u32).to_le_bytes());
        frame.extend_from_slice(&data);
        self.pipe.write_all(&frame)?;
        self.pipe.flush()
    }

    fn read(&mut self) -> std::io::Result<(u32, Value)> {
        loop {
            let mut head = [0u8; 8];
            self.pipe.read_exact(&mut head)?;
            let op = u32::from_le_bytes([head[0], head[1], head[2], head[3]]);
            let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
            if len > 1 << 20 {
                return Err(std::io::Error::other("respuesta muy grande"));
            }
            let mut buf = vec![0u8; len];
            self.pipe.read_exact(&mut buf)?;
            let body: Value = serde_json::from_slice(&buf).unwrap_or(Value::Null);
            match op {
                2 => return Err(std::io::Error::other("Discord cerró la conexión")),
                3 => self.write(4, &body)?, // ping → pong
                _ => return Ok((op, body)),
            }
        }
    }

    fn handshake(&mut self, client_id: &str) -> std::io::Result<()> {
        self.write(0, &json!({ "v": 1, "client_id": client_id }))?;
        let (_, body) = self.read()?;
        if body["evt"] == "READY" {
            Ok(())
        } else {
            Err(std::io::Error::other("Discord no aceptó la conexión"))
        }
    }

    fn set(&mut self, activity: Option<Value>) -> std::io::Result<()> {
        self.nonce += 1;
        let nonce = self.nonce.to_string();
        let mut args = json!({ "pid": std::process::id() });
        if let Some(a) = activity {
            args["activity"] = a;
        }
        self.write(1, &json!({ "cmd": "SET_ACTIVITY", "args": args, "nonce": nonce }))?;
        // Espera la respuesta de este pedido (Discord siempre responde)
        for _ in 0..8 {
            let (_, body) = self.read()?;
            if body["nonce"] == nonce.as_str() {
                return Ok(());
            }
        }
        Ok(())
    }
}

#[cfg(windows)]
fn connect(i: u32) -> Option<Box<dyn Pipe>> {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(format!(r"\\.\pipe\discord-ipc-{i}"))
        .ok()
        .map(|f| Box::new(f) as Box<dyn Pipe>)
}

#[cfg(unix)]
fn connect(i: u32) -> Option<Box<dyn Pipe>> {
    let dirs = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .chain(std::iter::once("/tmp".to_string()));
    for d in dirs {
        if let Ok(s) = std::os::unix::net::UnixStream::connect(format!("{d}/discord-ipc-{i}")) {
            let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
            return Some(Box::new(s));
        }
    }
    None
}
