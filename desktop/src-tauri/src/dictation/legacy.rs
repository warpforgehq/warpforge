use std::path::Path;

use serde::Serialize;

/// Whisper model files of releases before the GGUF catalog.
const LEGACY_FILES: [&str; 3] = [
    "ggml-large-v3-turbo-q5_0.bin",
    "ggml-large-v3-q5_0.bin",
    "ggml-small-q5_1.bin",
];

/// A model file left by an earlier release.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyFile {
    pub name: String,
    pub size_bytes: u64,
}

fn names() -> impl Iterator<Item = String> {
    LEGACY_FILES
        .iter()
        .flat_map(|name| [name.to_string(), format!("{name}.part")])
}

/// Legacy model files present in `dir`.
/// @param dir models directory
/// @returns the files found, in `LEGACY_FILES` order
pub fn list(dir: &Path) -> Vec<LegacyFile> {
    names()
        .filter_map(|name| {
            let meta = std::fs::metadata(dir.join(&name)).ok()?;
            meta.is_file().then_some(LegacyFile {
                name,
                size_bytes: meta.len(),
            })
        })
        .collect()
}

/// Delete every legacy model file in `dir`; other files are left alone.
/// @param dir models directory
/// @returns once all legacy files are gone
pub fn delete(dir: &Path) -> Result<(), String> {
    for file in list(dir) {
        let path = dir.join(&file.name);
        std::fs::remove_file(&path)
            .map_err(|e| format!("Could not delete {}: {e}", path.display()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::test_dir;

    #[test]
    fn lists_and_deletes_only_legacy_files() {
        let dir = test_dir();
        std::fs::write(dir.join("ggml-small-q5_1.bin"), b"abc").unwrap();
        std::fs::write(dir.join("ggml-large-v3-q5_0.bin.part"), b"a").unwrap();
        std::fs::write(dir.join("ggml-other.bin"), b"keep").unwrap();
        std::fs::write(dir.join("parakeet-ultra-Q8_0.gguf"), b"keep").unwrap();

        assert_eq!(
            list(&dir),
            vec![
                LegacyFile {
                    name: "ggml-large-v3-q5_0.bin.part".into(),
                    size_bytes: 1
                },
                LegacyFile {
                    name: "ggml-small-q5_1.bin".into(),
                    size_bytes: 3
                },
            ]
        );
        delete(&dir).unwrap();
        assert!(list(&dir).is_empty());
        assert!(dir.join("ggml-other.bin").exists());
        assert!(dir.join("parakeet-ultra-Q8_0.gguf").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_directory_lists_nothing() {
        let dir = test_dir().join("absent");
        assert!(list(&dir).is_empty());
        delete(&dir).unwrap();
    }
}
