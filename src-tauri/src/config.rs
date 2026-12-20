//! zonevra.config.json: dirección de la web y el ID de la aplicación de Discord (es público, no es un secreto).
//! Se incluye dentro del programa al compilar. Para probar con la web en tu PC: ZONEVRA_URL=http://localhost:3000

use std::sync::OnceLock;

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Raw {
    site: Option<String>,
    discord_client_id: Option<String>,
}

pub struct Config {
    /// https://www.zonevra.com (sin barra al final)
    pub site: String,
    /// https://www.zonevra.com (solo el origen)
    pub origin: String,
    pub discord_client_id: String,
}

pub fn get() -> &'static Config {
    static CFG: OnceLock<Config> = OnceLock::new();
    CFG.get_or_init(|| {
        let raw: Raw = serde_json::from_str(include_str!("../../zonevra.config.json")).unwrap_or_default();
        let site = std::env::var("ZONEVRA_URL")
            .ok()
            .filter(|s| !s.is_empty())
            .or(raw.site)
            .unwrap_or_else(|| "https://www.zonevra.com".into())
            .trim_end_matches('/')
            .to_string();
        let origin = url::Url::parse(&site)
            .map(|u| u.origin().ascii_serialization())
            .unwrap_or_else(|_| "https://www.zonevra.com".into());
        let discord_client_id = std::env::var("ZONEVRA_DISCORD_ID")
            .ok()
            .filter(|s| !s.is_empty())
            .or(raw.discord_client_id)
            .unwrap_or_default();
        Config { site, origin, discord_client_id }
    })
}
