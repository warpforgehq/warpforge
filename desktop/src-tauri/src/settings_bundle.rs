use std::path::Path;

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

/// Ask where to save a settings export and write it there. The path comes from
/// the native dialog, never from the web view.
///
/// @param file_name the name the dialog suggests
/// @param contents the bundle's JSON text
/// @returns the saved path, or `None` when the user cancelled
#[tauri::command]
pub async fn save_settings_bundle(
    app: AppHandle,
    file_name: String,
    contents: String,
) -> Result<Option<String>, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .add_filter("Warpforge settings", &["json"])
        .set_file_name(&file_name)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|err| err.to_string())?;
    std::fs::write(&path, contents).map_err(|err| format!("{}: {err}", path.display()))?;
    Ok(Some(path.display().to_string()))
}

/// Which of the given paths are existing directories on this machine.
///
/// @param paths absolute paths from a settings export
/// @returns one flag per path, in order
#[tauri::command]
pub fn directories_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|path| Path::new(path).is_dir()).collect()
}
