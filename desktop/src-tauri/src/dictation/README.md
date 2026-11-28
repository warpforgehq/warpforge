# Local dictation tests

Run from the repository root on macOS. Download Parakeet Ultra (it brings the voice activity model) and the language detector in Settings → Voice, and enable the Lesya, Milena and Samantha system voices for `say`.

```sh
cargo test --locked --manifest-path desktop/src-tauri/Cargo.toml dictation
cargo test --locked --manifest-path desktop/src-tauri/Cargo.toml dictation::model_tests \
  -- --ignored --test-threads=1
```

The ignored tests synthesize Ukrainian, Russian and English, check silence returns nothing, and check the final word survives without trailing silence. They look for key words in the transcript.

- `WARPFORGE_TEST_MODEL` picks another catalog speech model (default `parakeet-ultra`).
- `WARPFORGE_TEST_MODELS_DIR` points at another models directory (default `~/.warpforge/models`).
- `transcribes_the_last_kept_recording` decodes `~/.warpforge/dictation/last.wav` (enable *Keep the last recording*), or `WARPFORGE_TEST_WAV`. With `WARPFORGE_TEST_EXPECT` set to space-separated words it asserts them; otherwise it prints the transcript.
