# Local dictation tests

Run from the repository root on macOS. Download the multilingual Large v3 Turbo model in Settings → Voice and enable the Lesya, Milena and Samantha system voices for `say`.

```sh
cargo test --locked --manifest-path desktop/src-tauri/Cargo.toml dictation
WARPFORGE_TEST_WHISPER_MODEL="$HOME/.warpforge/models/ggml-large-v3-turbo-q5_0.bin" \
  cargo test --locked --manifest-path desktop/src-tauri/Cargo.toml dictation::model_tests \
  -- --ignored --test-threads=1
```

The ignored tests synthesize Ukrainian, Russian, English and a paused Ukrainian-to-English recording. They check for key words in the transcript. To try your own audio, set `WARPFORGE_TEST_WAV` to its WAV path and `WARPFORGE_TEST_EXPECT` to space-separated expected words, then use the test filter `transcribes_wav_fixture`.
