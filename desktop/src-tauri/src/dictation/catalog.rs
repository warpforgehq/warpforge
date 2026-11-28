use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

/// What a catalog model is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Asr,
    Langid,
    Vad,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub streaming: bool,
    pub translate: bool,
    pub language_detection: bool,
}

/// One quantization of a model, pinned by size and checksum.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModelFile {
    pub filename: String,
    pub size: u64,
    pub sha256: String,
}

/// A downloadable GGUF model.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub repository: String,
    pub revision: String,
    pub license: String,
    pub languages: Vec<String>,
    pub capabilities: Capabilities,
    pub quant: String,
    pub role: Role,
    pub files: BTreeMap<String, ModelFile>,
}

impl ModelEntry {
    /// The file of the default quantization.
    /// @returns the pinned file entry
    pub fn file(&self) -> &ModelFile {
        &self.files[&self.quant]
    }

    /// Immutable download URL of the default quantization.
    /// @returns `https://huggingface.co/<repo>/resolve/<revision>/<filename>`
    pub fn url(&self) -> String {
        format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            self.repository,
            self.revision,
            self.file().filename
        )
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LanguageError {
    pub error: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Performance {
    pub accelerated: f64,
    pub cpu: f64,
}

/// Benchmark results of one model: word error rate per language and speed.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Results {
    pub accuracy: BTreeMap<String, LanguageError>,
    pub performance: Performance,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub schema: u32,
    pub default_model: String,
    pub models: Vec<ModelEntry>,
    #[serde(default)]
    pub results: HashMap<String, Results>,
}

fn parse(json: &str) -> Result<Catalog, String> {
    let catalog: Catalog = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if catalog.schema != 2 {
        return Err(format!("unsupported catalog schema {}", catalog.schema));
    }
    for entry in &catalog.models {
        if !entry.files.contains_key(&entry.quant) {
            return Err(format!("{} has no {} file", entry.id, entry.quant));
        }
    }
    Ok(catalog)
}

/// The bundled model catalog.
/// @returns the parsed catalog; it is validated by unit tests
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| parse(include_str!("catalog.json")).expect("bundled catalog is valid"))
}

/// Look a model up by id.
/// @param id catalog id, e.g. `parakeet-ultra`
/// @returns the entry, or `None` for an unknown id
pub fn find(id: &str) -> Option<&'static ModelEntry> {
    catalog().models.iter().find(|entry| entry.id == id)
}

/// The helper model that fills `role`.
/// @param role `Langid` or `Vad`
/// @returns the first catalog entry with that role
pub fn helper(role: Role) -> Option<&'static ModelEntry> {
    catalog().models.iter().find(|entry| entry.role == role)
}

/// `~/.warpforge/models`, where downloaded models live.
/// @returns the directory path; it may not exist yet
pub fn models_dir() -> Result<PathBuf, String> {
    dirs::home_dir()
        .map(|home| home.join(".warpforge").join("models"))
        .ok_or_else(|| "Could not find the home directory.".to_string())
}

/// What the UI shows for one catalog model.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub role: Role,
    pub languages: &'static [String],
    pub size_bytes: u64,
    pub installed: bool,
    pub is_default: bool,
    pub results: Option<&'static Results>,
}

/// Whether a model's final file is present at its pinned size. The checksum
/// is verified once, at download time.
/// @param dir models directory
/// @param entry catalog entry to check
/// @returns true when the file exists with the expected size
pub fn is_installed(dir: &Path, entry: &ModelEntry) -> bool {
    let file = entry.file();
    std::fs::metadata(dir.join(&file.filename)).is_ok_and(|meta| meta.len() == file.size)
}

/// Path of a helper model when it is downloaded.
/// @param dir models directory
/// @param role `Langid` or `Vad`
/// @returns the model path, or `None` when it is missing
pub fn installed_helper(dir: &Path, role: Role) -> Option<PathBuf> {
    helper(role)
        .filter(|entry| is_installed(dir, entry))
        .map(|entry| dir.join(&entry.file().filename))
}

/// Status of every catalog model in `dir`.
/// @param dir models directory
/// @returns one status per catalog entry, in catalog order
pub fn statuses(dir: &Path) -> Vec<ModelStatus> {
    let catalog = catalog();
    catalog
        .models
        .iter()
        .map(|entry| ModelStatus {
            id: &entry.id,
            label: &entry.name,
            description: &entry.description,
            role: entry.role,
            languages: &entry.languages,
            size_bytes: entry.file().size,
            installed: is_installed(dir, entry),
            is_default: entry.id == catalog.default_model,
            results: catalog.results.get(&entry.id),
        })
        .collect()
}

#[cfg(test)]
pub fn test_entry(size: u64, sha256: &str) -> ModelEntry {
    let mut entry = find("silero-vad-v6.2").unwrap().clone();
    entry.id = "test".into();
    entry.files = BTreeMap::from([(
        entry.quant.clone(),
        ModelFile {
            filename: "test.gguf".into(),
            size,
            sha256: sha256.into(),
        },
    )]);
    entry
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_catalog_parses_with_a_default_asr_model_and_helpers() {
        let catalog = catalog();
        assert_eq!(catalog.schema, 2);
        assert_eq!(catalog.default_model, "parakeet-ultra");
        assert_eq!(find("parakeet-ultra").unwrap().role, Role::Asr);
        assert_eq!(helper(Role::Langid).unwrap().id, "lang-id-voxlingua107-ecapa");
        assert_eq!(helper(Role::Vad).unwrap().id, "silero-vad-v6.2");
        assert!(find("large-v3-turbo-q5_0").is_none());
        assert!(catalog.results["parakeet-ultra"].accuracy["uk"].error > 0.0);
    }

    #[test]
    fn entries_are_pinned_to_immutable_revisions() {
        let mut ids = std::collections::HashSet::new();
        for entry in &catalog().models {
            assert!(ids.insert(&entry.id), "duplicate id {}", entry.id);
            assert_eq!(entry.revision.len(), 40, "{}", entry.id);
            for file in entry.files.values() {
                assert_eq!(file.sha256.len(), 64);
                assert!(file.sha256.chars().all(|c| c.is_ascii_hexdigit()));
                assert!(file.filename.ends_with(".gguf"));
                assert!(file.size > 0);
            }
        }
    }

    #[test]
    fn url_uses_repository_revision_and_default_quant_file() {
        let entry = find("parakeet-ultra").unwrap();
        assert_eq!(entry.file().filename, "parakeet-ultra-Q8_0.gguf");
        assert_eq!(entry.file().size, 740_363_168);
        assert_eq!(
            entry.url(),
            "https://huggingface.co/handy-computer/parakeet-ultra-gguf/resolve/\
             39eeb55181f0d354fd934f06e92fd8d5037fed8e/parakeet-ultra-Q8_0.gguf"
        );
    }

    #[test]
    fn rejects_a_default_quant_without_a_file() {
        let json = r#"{"schema":2,"defaultModel":"a","models":[{"id":"a","name":"A",
            "description":"","repository":"r","revision":"v","license":"mit","languages":[],
            "capabilities":{"streaming":false,"translate":false,"languageDetection":false},
            "quant":"Q8_0","role":"asr","files":{}}]}"#;
        assert!(parse(json).unwrap_err().contains("Q8_0"));
    }

    #[test]
    fn installed_requires_exact_size() {
        let dir = crate::dictation::test_dir();
        let entry = test_entry(4, "");
        assert!(!is_installed(&dir, &entry));
        std::fs::write(dir.join("test.gguf"), b"abc").unwrap();
        assert!(!is_installed(&dir, &entry));
        std::fs::write(dir.join("test.gguf"), b"abcd").unwrap();
        assert!(is_installed(&dir, &entry));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
