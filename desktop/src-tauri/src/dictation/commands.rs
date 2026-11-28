use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};

use super::capture::{self, Event};
use super::catalog::{self, ModelEntry, ModelStatus, Role};
use super::diagnostics;
use super::pipeline::{self, Recognition, Transcript};
use super::legacy::{self, LegacyFile};
use super::{download, ensure_microphone_allowed, Dictation};

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Dictation worker failed: {e}"))?
}

/// The model catalog with what is installed.
/// @returns one entry per catalog model
#[tauri::command]
pub fn dictation_models() -> Result<Vec<ModelStatus>, String> {
    Ok(catalog::statuses(&catalog::models_dir()?))
}

/// Input device names for the microphone setting.
/// @returns device names, system default first
#[tauri::command]
pub async fn dictation_devices() -> Result<Vec<String>, String> {
    blocking(|| Ok(capture::input_devices())).await
}

#[tauri::command]
pub fn dictation_is_cpu(state: State<'_, Dictation>) -> bool {
    state.models.is_cpu()
}

#[tauri::command]
pub async fn dictation_start(
    app: AppHandle,
    id: String,
    device: Option<String>,
) -> Result<(), String> {
    ensure_microphone_allowed()?;
    let state = app.state::<Dictation>();
    state.reserve(&id)?;
    let emitter = app.clone();
    let event_id = id.clone();
    let recording = blocking(move || {
        capture::start(device, move |event| match event {
            Event::Level { level, elapsed } => {
                let _ = emitter.emit(
                    "dictation:level",
                    serde_json::json!({ "id": event_id, "level": level, "elapsedMs": elapsed.as_millis() as u64 }),
                );
            }
            Event::LimitReached => {
                let _ = emitter.emit("dictation:limit", &event_id);
            }
        })
    }).await;
    let result = match recording {
        Ok(recording) => match state.opened(&id, recording) {
            None => return Ok(()),
            Some(recording) => blocking(move || recording.finish().map(drop)).await,
        },
        Err(error) => Err(error),
    };
    state.release(&id);
    result
}

#[tauri::command]
pub async fn dictation_stop(
    state: State<'_, Dictation>,
    id: String,
    options: Recognition,
) -> Result<Transcript, String> {
    let (recording, cancel) = state.begin_transcription(&id)?;
    let models = state.models.clone();
    let result = blocking(move || {
        let input = recording.finish()?;
        pipeline::recognize(&models, &catalog::models_dir()?, &input, &options, &cancel)
    })
    .await;
    state.release(&id);
    result
}

#[tauri::command]
pub async fn dictation_cancel(state: State<'_, Dictation>, id: String) -> Result<(), String> {
    if let Some(recording) = state.cancel_session(&id) {
        let result = blocking(move || recording.finish().map(drop)).await;
        state.release(&id);
        result?;
    }
    Ok(())
}

/// Download a catalog model, resuming a partial download. A speech model
/// also fetches the voice activity model it needs. Emits `dictation:progress`
/// while it runs.
/// @param id catalog id
/// @returns once the model is verified and installed
#[tauri::command]
pub async fn dictation_download(app: AppHandle, id: String) -> Result<(), String> {
    let entry = catalog::find(&id).ok_or_else(|| format!("Unknown model {id}."))?;
    let dir = catalog::models_dir()?;
    if entry.role == Role::Asr {
        if let Some(vad) = catalog::helper(Role::Vad).filter(|vad| !catalog::is_installed(&dir, vad)) {
            fetch(&app, vad, dir.clone()).await?;
        }
    }
    fetch(&app, entry, dir).await
}

async fn fetch(app: &AppHandle, entry: &'static ModelEntry, dir: std::path::PathBuf) -> Result<(), String> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<Dictation>();
        let mut downloads = state.downloads.lock().unwrap_or_else(|e| e.into_inner());
        if downloads.contains_key(entry.id.as_str()) {
            return Err(format!("{} is already downloading.", entry.name));
        }
        downloads.insert(&entry.id, cancel.clone());
    }
    let emitter = app.clone();
    let result = blocking(move || {
        download::download(&dir, entry, &cancel, |progress| {
            let _ = emitter.emit("dictation:progress", progress);
        })
        .map(drop)
    })
    .await;
    app.state::<Dictation>()
        .downloads
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(entry.id.as_str());
    result
}

/// Delete a model, cancelling its download if one is running.
/// @param id catalog id
#[tauri::command]
pub fn dictation_delete_model(state: State<'_, Dictation>, id: String) -> Result<(), String> {
    let entry = catalog::find(&id).ok_or_else(|| format!("Unknown model {id}."))?;
    if let Some(cancel) = state
        .downloads
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(entry.id.as_str())
    {
        cancel.store(true, Ordering::SeqCst);
    }
    state.models.unload(&entry.id);
    download::delete(&catalog::models_dir()?, entry)
}

/// Whisper files left in the models directory by earlier releases.
/// @returns the files found, empty when there are none
#[tauri::command]
pub fn dictation_legacy_models() -> Result<Vec<LegacyFile>, String> {
    Ok(legacy::list(&catalog::models_dir()?))
}

/// Delete the Whisper files of earlier releases; catalog models stay.
#[tauri::command]
pub fn dictation_delete_legacy_models() -> Result<(), String> {
    legacy::delete(&catalog::models_dir()?)
}

#[tauri::command]
pub fn dictation_show_recording() -> Result<(), String> {
    let path = diagnostics::recording_path()?;
    if !path.is_file() {
        return Err(
            "No recording saved yet. Enable Keep the last recording and dictate first.".into(),
        );
    }
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|error| error.to_string())
}
