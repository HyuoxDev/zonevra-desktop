//! Registro chico (zonevra.log, en la carpeta de registros de la app): arranque, páginas cargadas, errores y si la
//! ventana se queda pegada. Sirve para saber qué pasó si algo falla en el PC de alguien. No guarda datos personales.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static FILE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
const MAX: u64 = 512 * 1024;

pub fn init(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("zonevra.log");
    // Si creció mucho, se empieza de nuevo guardando el anterior
    if fs::metadata(&path).map(|m| m.len() > MAX).unwrap_or(false) {
        let _ = fs::rename(&path, dir.join("zonevra.old.log"));
    }
    let _ = FILE.set(Mutex::new(Some(path)));
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write(&format!("ERROR GRAVE: {info}"));
        prev(info);
    }));
}

pub fn write(msg: &str) {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if std::env::var_os("ZONEVRA_DEBUG").is_some() {
        eprintln!("[zonevra] {msg}");
    }
    let Some(lock) = FILE.get() else { return };
    let Ok(p) = lock.lock() else { return };
    let Some(path) = p.as_ref() else { return };
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{secs} {msg}");
    }
}
