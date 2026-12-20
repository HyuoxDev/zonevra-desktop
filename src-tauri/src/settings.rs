//! Ajustes de la app (se guardan en la carpeta de datos de Zonevra del usuario).
//! La primera vez se copian los de la versión anterior (Electron), así nadie pierde lo que tenía elegido.

use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};

#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq)]
pub struct Bounds {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Abrir Zonevra al iniciar Windows (minimizada en la bandeja)
    pub startup: bool,
    /// Al cerrar la ventana, Zonevra sigue sonando en la bandeja
    pub close_to_tray: bool,
    /// Mostrar en Discord lo que estás escuchando
    pub discord: bool,
    pub bounds: Option<Bounds>,
    pub tray_hint_shown: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { startup: false, close_to_tray: true, discord: true, bounds: None, tray_hint_shown: false }
    }
}

/// Lo que ve la web (solo las tres opciones de Ajustes)
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Public {
    pub startup: bool,
    pub close_to_tray: bool,
    pub discord: bool,
}

pub struct Store {
    file: PathBuf,
    data: Mutex<Settings>,
}

impl Store {
    /// `dir`: carpeta de ajustes de esta app. `old_dir`: la de la versión de Electron (%APPDATA%\Zonevra).
    pub fn load(dir: PathBuf, old_dir: Option<PathBuf>) -> Store {
        let file = dir.join("settings.json");
        let read = |p: &PathBuf| fs::read_to_string(p).ok().and_then(|s| serde_json::from_str::<Settings>(&s).ok());
        let data = read(&file)
            .or_else(|| old_dir.map(|d| d.join("settings.json")).as_ref().and_then(read))
            .unwrap_or_default();
        let store = Store { file, data: Mutex::new(data) };
        store.save();
        store
    }

    pub fn get(&self) -> Settings {
        self.data.lock().map(|d| d.clone()).unwrap_or_default()
    }

    pub fn public(&self) -> Public {
        let s = self.get();
        Public { startup: s.startup, close_to_tray: s.close_to_tray, discord: s.discord }
    }

    pub fn update(&self, f: impl FnOnce(&mut Settings)) -> Settings {
        let out = match self.data.lock() {
            Ok(mut d) => {
                f(&mut d);
                d.clone()
            }
            Err(_) => return Settings::default(),
        };
        self.save();
        out
    }

    fn save(&self) {
        let Ok(d) = self.data.lock() else { return };
        if let Some(parent) = self.file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        // Se escribe en un archivo aparte y luego se cambia el nombre: si se va la luz no queda a medias
        let tmp = self.file.with_extension("json.tmp");
        if let Ok(json) = serde_json::to_string_pretty(&*d) {
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, &self.file);
            }
        }
    }
}
