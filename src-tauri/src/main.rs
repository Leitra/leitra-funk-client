// Leitra Funk – Desktop-Client (Tauri v2).
//
// Aufgabenteilung:
//   - Die WebView (ui/) spricht EXAKT dasselbe Backend wie das Web-Dashboard:
//     WebSocket-Signaling unter /funk-ws + WebRTC-Mesh für die Audioübertragung.
//     Es wird keine Logik doppelt gebaut – nur dieselbe Live-Verbindung genutzt.
//   - Dieses Rust-Backend liefert den eigentlichen Mehrwert eines nativen
//     Clients: einen GLOBALEN Hotkey für Push-to-Talk, der auch wirkt, wenn das
//     Fenster NICHT im Fokus ist (z. B. während man im Spiel ist). Der Hotkey
//     wird an die WebView gemeldet, die dann sendet/aufhört.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Emitter;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_updater::UpdaterExt;

/// Infos zu einem verfügbaren Update (für die WebView).
#[derive(serde::Serialize)]
struct UpdateMeta {
    version: String,
    current: String,
    notes: String,
}

/// Prüft, ob ein Update bereitsteht. Gibt `None` zurück, wenn alles aktuell ist.
#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<Option<UpdateMeta>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await {
        Ok(Some(update)) => Ok(Some(UpdateMeta {
            version: update.version.clone(),
            current: update.current_version.clone(),
            notes: update.body.clone().unwrap_or_default(),
        })),
        Ok(None) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Lädt das Update herunter, installiert es und startet die App neu.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Kein Update verfügbar.".to_string())?;
    update
        .download_and_install(|_chunk, _total| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart();
}

/// Registriert (bzw. ersetzt) den globalen Push-to-Talk-Hotkey.
/// `accelerator` ist ein Tauri-Accelerator wie "F8", "Space" oder "CmdOrCtrl+K".
#[tauri::command]
fn set_ptt_shortcut(app: tauri::AppHandle, accelerator: String) -> Result<(), String> {
    let gs = app.global_shortcut();
    // Vorherige Belegung entfernen, dann neu setzen.
    let _ = gs.unregister_all();
    gs.register(accelerator.as_str()).map_err(|e| e.to_string())
}

/// Entfernt alle globalen Hotkeys (z. B. beim Trennen der Verbindung).
#[tauri::command]
fn clear_ptt_shortcut(app: tauri::AppHandle) -> Result<(), String> {
    app.global_shortcut()
        .unregister_all()
        .map_err(|e| e.to_string())
}

fn main() {
    // Windows/WebView2: Mikrofon-Berechtigung automatisch gewähren, damit
    // getUserMedia nicht ohne sichtbaren Dialog hängen bleibt. (WebView2 hat
    // keinen eigenen Berechtigungsdialog wie ein normaler Browser.)
    #[cfg(target_os = "windows")]
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--use-fake-ui-for-media-stream --autoplay-policy=no-user-gesture-required",
    );

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    // Nur ein Hotkey ist jeweils registriert (die Sprechtaste).
                    // Gedrückt -> senden, losgelassen -> aufhören.
                    let name = match event.state() {
                        ShortcutState::Pressed => "ptt-down",
                        ShortcutState::Released => "ptt-up",
                    };
                    let _ = app.emit(name, ());
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            set_ptt_shortcut,
            clear_ptt_shortcut,
            check_for_update,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten der Tauri-Anwendung");
}
