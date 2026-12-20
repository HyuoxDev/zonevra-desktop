//! Actualizaciones: mira la última versión publicada en GitHub (HyuoxDev/zonevra-desktop), descarga el
//! instalador en segundo plano, comprueba que llegó completo (SHA-256 que publica GitHub) y lo instala al salir
//! (sin ventanas, y Zonevra se vuelve a abrir sola).

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
};

const REPO: &str = "HyuoxDev/zonevra-desktop";
const ASSET: &str = "Zonevra-Setup.exe";
const MAX_SIZE: u64 = 300 * 1024 * 1024;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

pub struct Found {
    pub version: String,
    url: String,
    size: u64,
    sha256: Option<String>,
}

fn parse(v: &str) -> Vec<u64> {
    v.trim_start_matches('v')
        .split(['.', '-', '+'])
        .take(3)
        .map(|p| p.parse::<u64>().unwrap_or(0))
        .collect()
}

pub fn newer(remote: &str, current: &str) -> bool {
    parse(remote) > parse(current)
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(600)))
        .user_agent(concat!("ZonevraDesktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

/// La última versión publicada (no cuenta borradores ni versiones de prueba)
pub fn latest() -> Result<Found, String> {
    let mut res = agent()
        .get(&format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())?;
    let r: Release = res.body_mut().read_json().map_err(|e| e.to_string())?;
    if r.draft || r.prerelease {
        return Err("sin versión publicada".into());
    }
    let a = r.assets.into_iter().find(|a| a.name == ASSET).ok_or("la versión no tiene instalador")?;
    Ok(Found {
        version: r.tag_name.trim_start_matches('v').to_string(),
        url: a.browser_download_url,
        size: a.size,
        sha256: a.digest.and_then(|d| d.strip_prefix("sha256:").map(|s| s.to_lowercase())),
    })
}

/// Descarga el instalador a la carpeta temporal y devuelve su ruta (ya comprobado)
pub fn download(f: &Found) -> Result<PathBuf, String> {
    if !f.url.starts_with("https://github.com/") && !f.url.starts_with("https://objects.githubusercontent.com/") {
        return Err("dirección de descarga inesperada".into());
    }
    if f.size > MAX_SIZE {
        return Err("instalador demasiado grande".into());
    }
    let dir = std::env::temp_dir().join("zonevra-update");
    let _ = fs::create_dir_all(&dir);
    let path = dir.join(format!("Zonevra-Setup-{}.exe", f.version));
    let part = path.with_extension("part");
    let mut res = agent().get(&f.url).call().map_err(|e| e.to_string())?;
    let mut reader = res.body_mut().as_reader();
    let mut out = fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > MAX_SIZE {
            return Err("instalador demasiado grande".into());
        }
        hash.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);
    if f.size > 0 && total != f.size {
        let _ = fs::remove_file(&part);
        return Err("la descarga llegó incompleta".into());
    }
    if let Some(want) = &f.sha256 {
        let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if &got != want {
            let _ = fs::remove_file(&part);
            return Err("la descarga llegó dañada".into());
        }
    }
    fs::rename(&part, &path).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Lanza el instalador sin ventanas: actualiza y vuelve a abrir Zonevra (/R)
pub fn install(path: &PathBuf) {
    let _ = std::process::Command::new(path).args(["/S", "/UPDATE", "/R"]).spawn();
}
