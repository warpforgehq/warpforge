use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use super::capture::{self, Event};
use super::catalog::{self, ModelStatus};
use super::diagnostics::{self, Diagnostics};
use super::vocabulary::Vocabulary;
use super::{download, ensure_microphone_allowed, transcribe, vad, Dictation};

const NO_AUDIO: &str = "The microphone sent no sound. Allow Warpforge in System Settings → \
                        Privacy & Security → Microphone, then try again.";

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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recognition {
    model: String,
    language: String,
    languages: Vec<String>,
    custom_words: String,
    project_words: String,
    hints: Vec<String>,
    #[serde(default)]
    keep_recording: bool,
}

#[derive(Default, Serialize)]
pub struct Transcript {
    text: String,
    warning: Option<String>,
}

#[tauri::command]
pub async fn dictation_stop(
    state: State<'_, Dictation>,
    id: String,
    options: Recognition,
) -> Result<Transcript, String> {
    let (recording, cancel) = state.begin_transcription(&id)?;
    let models = state.models.clone();
    let recording_id = id.clone();
    let result = blocking(move || {
        let input = recording.finish()?;
        if input.is_empty() || cancel.load(Ordering::Relaxed) {
            return Ok(Transcript::default());
        }
        if input.iter().all(|s| *s == 0.0) {
            return Err(NO_AUDIO.into());
        }
        let ranges = vad::speech_ranges(&input);
        eprintln!(
            "warpforge: dictation id={recording_id} model={} duration_ms={} windows={} tail_trimmed_samples={}",
            options.model,
            input.len() * 1000 / super::audio::WHISPER_RATE as usize,
            vad::windows(&ranges).len(),
            input.len().saturating_sub(ranges.last().map_or(0, |range| range.end))
        );
        if ranges.is_empty() {
            return Ok(Transcript::default());
        }
        let entry = catalog::find(&options.model)
            .ok_or_else(|| format!("Unknown model {}.", options.model))?;
        let dir = catalog::models_dir()?;
        if !catalog::is_installed(&dir, entry) {
            return Err(format!("The {} model is not downloaded.", entry.label));
        }
        let vocabulary = Vocabulary::new(
            &options.custom_words,
            &options.project_words,
            &options.hints,
        );
        models.run(entry.id, &dir.join(entry.file), &cancel, |context| {
            let mut diagnostics = Diagnostics::new(&cancel, options.keep_recording);
            let result = transcribe::transcribe(
                context,
                &input,
                &ranges,
                &options.language,
                &options.languages,
                &vocabulary.prompt,
                &mut diagnostics,
            );
            diagnostics.finish();
            result.map(|text| Transcript {
                text: vocabulary.replace(&text),
                warning: match (&vocabulary.warning, &diagnostics.warning) {
                    (Some(first), Some(second)) => Some(format!("{first} {second}")),
                    (first, second) => first.as_ref().or(second.as_ref()).cloned(),
                },
            })
        })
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

/// Download a catalog model, resuming a partial download. Emits
/// `dictation:progress` while it runs.
/// @param id catalog id
/// @returns once the model is verified and installed
#[tauri::command]
pub async fn dictation_download(app: AppHandle, id: String) -> Result<(), String> {
    let entry = catalog::find(&id).ok_or_else(|| format!("Unknown model {id}."))?;
    let dir = catalog::models_dir()?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<Dictation>();
        let mut downloads = state.downloads.lock().unwrap_or_else(|e| e.into_inner());
        if downloads.contains_key(entry.id) {
            return Err(format!("{} is already downloading.", entry.label));
        }
        downloads.insert(entry.id, cancel.clone());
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
        .remove(entry.id);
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
        .get(entry.id)
    {
        cancel.store(true, Ordering::SeqCst);
    }
    state.models.unload(entry.id);
    download::delete(&catalog::models_dir()?, entry)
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
