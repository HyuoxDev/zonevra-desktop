fn main() {
    // Comandos que la web de Zonevra puede llamar (solo desde zonevra.com: ver capabilities/zonevra.json)
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "zv_settings_get",
            "zv_settings_set",
            "zv_now",
            "zv_icon",
            "zv_update_check",
            "zv_win",
        ]),
    ))
    .expect("no se pudo preparar la app");
}
